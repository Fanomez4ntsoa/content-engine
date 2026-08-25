import { HOUR_MS, type SchedulerConfig } from './settings.js';
import { capDay, freshLedger, type SchedulerState } from './state.js';
import type { CycleOutcome, CycleRequest, CycleSkipReason } from './cycle.js';

/**
 * LA COUCHE TEMPORELLE DU CE-LOT 5.
 *
 * Elle n'orchestre pas le contenu : elle décide QUAND le pipeline du 4c tourne,
 * et combien de posts la journée lui laisse. Le cycle lui-même est injecté —
 * cette classe ne connaît ni Ollama, ni le Gateway, ni la base.
 *
 * ── Le modèle, et pourquoi celui-là ────────────────────────────────────────
 *
 * La machine n'est PAS un serveur : PC de bureau allumé vers 6h30-7h, éteint
 * vers 21h. Un créneau fixe nocturne (le cron à 2 h du modèle serveur) ne se
 * déclencherait jamais. Deux mécanismes le remplacent :
 *
 *  1. RATTRAPAGE AU DÉMARRAGE — au lancement, si plus de N heures se sont
 *     écoulées depuis le dernier cycle, on rattrape immédiatement. L'écart
 *     mesuré vaut la durée de l'extinction : le déclenchement s'aligne donc sur
 *     l'heure RÉELLE d'allumage, qu'elle soit 6h30 ou 9h.
 *  2. VEILLE PÉRIODIQUE — tant que le process tourne, un cycle toutes les M
 *     heures, pour rattraper l'actualité française de la journée.
 *
 * L'arrêt est naturel : le PC s'éteint, le process meurt avec lui. Aucun daemon,
 * aucun process fantôme. Le lendemain, le rattrapage reprend le fil grâce au
 * `last_run_at` persisté.
 *
 * ── L'anti-chevauchement ───────────────────────────────────────────────────
 *
 * La boucle est SÉQUENTIELLE : elle attend, exécute, `await`, puis seulement
 * recalcule l'échéance suivante depuis la FIN du cycle. Il n'existe donc aucun
 * instant où deux cycles pourraient coexister — ce n'est pas un verrou qui
 * l'empêche, c'est la forme de la boucle. Un `setInterval` aurait eu le défaut
 * inverse : il arme le tir suivant sans savoir si le précédent est retombé.
 *
 * Le verrou `busy` est la ceinture par-dessus les bretelles : `runOnce()` est
 * public (le journal, un signal, un déclencheur manuel un jour), et rien ne
 * garantit que le prochain appelant sera la boucle. Il refuse l'entrée au lieu
 * de lancer un second pipeline — deux pipelines simultanés, ce serait deux fois
 * le GPU, deux fois la collecte, et des doublons que seule l'idempotence
 * rattraperait.
 */

export type Trigger =
  /** Le dernier cycle date de plus de N heures : on rattrape maintenant. */
  | 'catchup'
  /** Cadence normale : M heures après la fin du cycle précédent. */
  | 'veille';

export type TickResult = CycleOutcome | { kind: 'busy' };

export type SchedulerEvent =
  | { kind: 'started'; at: Date; lastRunAt: Date | null; posted: number; cap: number }
  | { kind: 'scheduled'; at: Date; dueAt: Date; trigger: Trigger }
  | { kind: 'cycle_started'; at: Date; trigger: Trigger; maxPosts: number }
  | { kind: 'cycle_finished'; at: Date; outcome: CycleOutcome; posted: number; cap: number }
  | { kind: 'day_rolled'; at: Date; from: string; to: string }
  | { kind: 'overlap_prevented'; at: Date }
  | { kind: 'state_error'; at: Date; message: string }
  | { kind: 'stopped'; at: Date };

export interface SchedulerDeps {
  /** Un cycle complet — `runEditorialCycle` câblé, ou son mock. */
  runCycle: (request: CycleRequest) => Promise<CycleOutcome>;
  now: () => Date;
  /** Attente interruptible. Doit résoudre tôt si le signal est déclenché. */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readState: () => SchedulerState;
  writeState: (state: SchedulerState) => void;
  onEvent?: (event: SchedulerEvent) => void;
}

export class Scheduler {
  private readonly controller = new AbortController();
  private busy = false;
  private state: SchedulerState;
  /** Renseignée par la boucle pour que le journal sache POURQUOI un cycle part. */
  private trigger: Trigger = 'catchup';

  constructor(
    private readonly config: SchedulerConfig,
    private readonly deps: SchedulerDeps,
  ) {
    this.state = deps.readState();
  }

  /** Arrête proprement : la boucle sort après le cycle en cours, jamais au milieu. */
  stop(): void {
    this.controller.abort();
  }

  get stopped(): boolean {
    return this.controller.signal.aborted;
  }

  /** Posts que la journée autorise encore côté moteur. */
  remainingToday(now = this.deps.now()): number {
    this.rollDay(now);
    if (this.state.ledger.gateway_closed) return 0;
    return Math.max(0, this.config.daily_post_cap - this.state.ledger.posted);
  }

  /**
   * Échéance du PREMIER cycle, calculée au démarrage.
   *
   * Le « sinon » du rattrapage compte depuis MAINTENANT, pas depuis le dernier
   * cycle. C'est ce qui donne son sens à N : sous le seuil, on considère que
   * l'actualité n'a pas assez bougé pour justifier un cycle immédiat, et on
   * repart sur la cadence de veille depuis l'instant du lancement. Compter
   * depuis `last_run_at` ferait de N un synonyme de M.
   */
  firstDueAt(now = this.deps.now()): { dueAt: Date; trigger: Trigger } {
    const last = this.lastRunAt();
    if (last === null) return { dueAt: now, trigger: 'catchup' };

    const elapsed = now.getTime() - last.getTime();
    if (elapsed >= this.config.startup_catchup_hours * HOUR_MS) {
      return { dueAt: now, trigger: 'catchup' };
    }
    // Un `last_run_at` dans le futur (horloge décalée, état recopié) tombe ici :
    // on attend un intervalle de veille plutôt que de crier à l'erreur.
    return { dueAt: new Date(now.getTime() + this.config.veille_interval_hours * HOUR_MS), trigger: 'veille' };
  }

  lastRunAt(): Date | null {
    if (this.state.last_run_at === null) return null;
    const parsed = new Date(this.state.last_run_at);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  snapshot(): SchedulerState {
    return structuredClone(this.state);
  }

  /**
   * Boucle principale. Rend la main quand `stop()` a été appelé — c'est-à-dire
   * en pratique jamais : le PC s'éteint d'abord.
   */
  async start(): Promise<void> {
    const startedAt = this.deps.now();
    // L'état tel qu'il a été trouvé sur disque d'abord, la remise à zéro
    // ensuite : le journal doit montrer ce qu'on a lu avant ce qu'on en a fait.
    this.emit({
      kind: 'started',
      at: startedAt,
      lastRunAt: this.lastRunAt(),
      posted: this.state.ledger.posted,
      cap: this.config.daily_post_cap,
    });
    this.rollDay(startedAt);

    let { dueAt, trigger } = this.firstDueAt(startedAt);
    this.emit({ kind: 'scheduled', at: startedAt, dueAt, trigger });

    while (!this.stopped) {
      const wait = dueAt.getTime() - this.deps.now().getTime();
      if (wait > 0) {
        // Borné à ~24 jours (limite de `setTimeout`) : la boucle recalcule
        // l'attente à chaque tour, un plafonnement ne fait donc que découper une
        // longue attente en tranches, il n'avance jamais l'échéance.
        await this.deps.sleep(Math.min(wait, 2_147_483_647), this.controller.signal);
        continue;
      }

      this.trigger = trigger;
      await this.runOnce();
      if (this.stopped) break;

      // Depuis la FIN du cycle : deux cycles ne peuvent pas se toucher.
      trigger = 'veille';
      dueAt = new Date(this.deps.now().getTime() + this.config.veille_interval_hours * HOUR_MS);
      this.emit({ kind: 'scheduled', at: this.deps.now(), dueAt, trigger });
    }

    this.emit({ kind: 'stopped', at: this.deps.now() });
  }

  /**
   * Un cycle, verrou compris. Ne lève jamais : c'est la promesse de résilience
   * du lot. Une panne d'Ollama, un Gateway injoignable ou une exception nue du
   * pipeline se soldent par un `failed` journalisé, et la boucle replanifie.
   */
  async runOnce(): Promise<TickResult> {
    if (this.busy) {
      this.emit({ kind: 'overlap_prevented', at: this.deps.now() });
      return { kind: 'busy' };
    }
    this.busy = true;

    try {
      return await this.cycle();
    } finally {
      this.busy = false;
      // `last_run_at` est estampillé à la FIN, et sur TOUTE issue — succès,
      // saut ou panne. Un cycle qui échoue en deux secondes a quand même eu
      // lieu : ne pas l'estamper ferait rattraper au prochain démarrage comme
      // si le moteur n'avait pas tourné, et surtout laisserait la boucle
      // repartir sur une échéance déjà passée.
      this.persist({ ...this.state, last_run_at: this.deps.now().toISOString() });
    }
  }

  private async cycle(): Promise<CycleOutcome> {
    const at = this.deps.now();
    this.rollDay(at);

    const allowed = this.remainingToday(at);
    if (allowed <= 0) {
      // Décidé SANS appeler /health et SANS toucher au GPU : le budget du jour
      // est tenu côté moteur, précisément pour ne rien dépenser ici.
      const reason: CycleSkipReason = this.state.ledger.gateway_closed ? 'gateway_cap' : 'engine_cap';
      const outcome: CycleOutcome = {
        kind: 'skipped',
        reason,
        detail:
          reason === 'gateway_cap'
            ? 'le Gateway a répondu 429 aujourd’hui — sa journée est pleine'
            : `${this.state.ledger.posted}/${this.config.daily_post_cap} posts déjà déposés aujourd’hui`,
      };
      this.finish(at, outcome);
      return outcome;
    }

    this.emit({ kind: 'cycle_started', at, trigger: this.trigger, maxPosts: allowed });

    let outcome: CycleOutcome;
    try {
      // Le registre du jour porte AUSSI les sujets déjà publiés (Correctif 2) :
      // le cycle les passe au pipeline, qui écarte les candidats qui feraient
      // redite. Le scheduler est le seul à connaître la journée en cours, c'est
      // donc lui qui les fournit — le pipeline ne calcule aucune frontière.
      outcome = await this.deps.runCycle({
        maxPosts: allowed,
        publishedTitles: this.state.ledger.published_titles,
      });
    } catch (cause) {
      // Le cycle est du code injecté : il PEUT lever, et le scheduler doit y
      // survivre. C'est la différence entre « la nuit s'est mal passée » et
      // « le moteur était mort depuis 7 h du matin ».
      outcome = { kind: 'failed', message: cause instanceof Error ? cause.message : String(cause) };
    }

    if (outcome.kind === 'ran') {
      // Seuls les 201 décrémentent : un doublon idempotent (200) n'a rien écrit
      // côté Laravel, le compter fermerait la journée sur un post fantôme.
      this.state = {
        ...this.state,
        ledger: {
          ...this.state.ledger,
          posted: this.state.ledger.posted + outcome.report.created,
          // Mêmes titres que `created` : seuls les 201 ont réellement mis
          // quelque chose dans le feed, et c'est le feed que le filtre protège.
          published_titles: [...this.state.ledger.published_titles, ...outcome.report.createdTitles],
          gateway_closed: this.state.ledger.gateway_closed || outcome.report.rateLimited,
        },
      };
    }

    this.finish(this.deps.now(), outcome);
    return outcome;
  }

  private finish(at: Date, outcome: CycleOutcome): void {
    this.emit({
      kind: 'cycle_finished',
      at,
      outcome,
      posted: this.state.ledger.posted,
      cap: this.config.daily_post_cap,
    });
  }

  /**
   * Remet le compteur à zéro au changement de jour civil.
   *
   * La frontière est celle du Gateway (`cap_timezone`), jamais celle de la
   * machine ni UTC — sinon les deux plafonds se désynchronisent chaque nuit.
   * Voir `state.ts`.
   */
  private rollDay(now: Date): void {
    const today = capDay(now, this.config.cap_timezone);
    if (this.state.ledger.date === today) return;
    this.emit({ kind: 'day_rolled', at: now, from: this.state.ledger.date, to: today });
    this.state = { ...this.state, ledger: freshLedger(now, this.config.cap_timezone) };
  }

  private persist(state: SchedulerState): void {
    this.state = state;
    try {
      this.deps.writeState(state);
    } catch (cause) {
      // Disque plein, droits, montage disparu : on le dit et on continue. Perdre
      // l'état coûte un rattrapage de trop demain matin ; s'arrêter coûterait la
      // journée entière.
      this.emit({
        kind: 'state_error',
        at: this.deps.now(),
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  private emit(event: SchedulerEvent): void {
    this.deps.onEvent?.(event);
  }
}

/** Attente réelle, interrompue par `stop()`. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}
