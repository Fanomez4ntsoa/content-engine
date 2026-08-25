/**
 * CE-Lot 5 — démonstration du scheduler à TEMPS SIMULÉ.
 *
 *   npm run schedule:demo
 *
 * Le vrai scheduling s'étale sur une journée : impossible à montrer en direct.
 * Ici l'horloge est une dépendance injectée, comme dans les tests — on joue une
 * journée entière en quelques millisecondes, avec le VRAI `Scheduler`. Seuls
 * l'horloge, l'attente et le cycle sont simulés ; la logique temporelle
 * démontrée est exactement celle qui tournera.
 *
 * Ne contacte rien : ni Ollama, ni le Gateway, ni la base, ni le disque.
 */
import { Scheduler, type SchedulerEvent } from './scheduler/loop.js';
import type { CycleOutcome } from './scheduler/cycle.js';
import { capDay, type SchedulerState } from './scheduler/state.js';
import { HOUR_MS, type SchedulerConfig } from './scheduler/settings.js';

const CONFIG: SchedulerConfig = {
  veille_interval_hours: 3,
  startup_catchup_hours: 4,
  daily_post_cap: 5,
  // La MÊME frontière de jour que le `daily_cap` du Gateway (contrat §7).
  cap_timezone: 'Europe/Paris',
};

const MINUTE = 60_000;
/** Décalage de Madagascar. Affichage SEULEMENT — le moteur ne connaît aucun fuseau. */
const TANA = 3 * HOUR_MS;

class FakeClock {
  constructor(private ms: number) {}
  now = (): Date => new Date(this.ms);
  advance(ms: number): void {
    this.ms += ms;
  }
  sleep = (ms: number, signal: AbortSignal): Promise<void> => {
    if (!signal.aborted) this.advance(ms);
    return Promise.resolve();
  };
}

function local(date: Date): string {
  return new Date(date.getTime() + TANA).toISOString().slice(11, 16);
}

function day(date: Date): string {
  return new Date(date.getTime() + TANA).toISOString().slice(5, 10);
}

function log(at: Date, text: string): void {
  console.log(`  ${day(at)} ${local(at)}  │ ${text}`);
}

function describe(outcome: CycleOutcome): string {
  switch (outcome.kind) {
    case 'ran': {
      const r = outcome.report;
      return `✓ ${r.created} post(s) déposé(s)${r.rateLimited ? ' · 429 reçu du Gateway' : ''}`;
    }
    case 'skipped':
      return `⏭  sauté [${outcome.reason}] — ${outcome.detail}`;
    case 'failed':
      return `⚠️  ÉCHEC — ${outcome.message}`;
  }
}

function reporter(): (event: SchedulerEvent) => void {
  return (event) => {
    switch (event.kind) {
      case 'started':
        log(event.at, `démarrage · dernier cycle : ${event.lastRunAt === null ? 'jamais' : `${day(event.lastRunAt)} ${local(event.lastRunAt)}`} · journée ${event.posted}/${event.cap}`);
        break;
      case 'scheduled':
        log(
          event.at,
          event.trigger === 'catchup'
            ? '⏱  RATTRAPAGE : plus de 4 h depuis le dernier cycle → cycle immédiat'
            : `⏱  prochain cycle (veille) à ${local(event.dueAt)}`,
        );
        break;
      case 'cycle_started':
        log(event.at, `▶  cycle [${event.trigger}] · plafond restant : ${event.maxPosts} post(s)`);
        break;
      case 'cycle_finished':
        log(event.at, `   ${describe(event.outcome)} · journée ${event.posted}/${event.cap}`);
        break;
      case 'day_rolled':
        log(event.at, `📅 jour ${CONFIG.cap_timezone} ${event.from} → ${event.to} · plafond remis à zéro`);
        break;
      case 'overlap_prevented':
        log(event.at, '🔒 déclenchement REFUSÉ : un cycle est déjà en cours');
        break;
      case 'state_error':
        log(event.at, `⚠️  état non enregistré : ${event.message}`);
        break;
      case 'stopped':
        log(event.at, '■  arrêt (PC éteint / Ctrl+C)');
        break;
    }
  };
}

function title(n: number, text: string, why: string): void {
  console.log(`\n${'─'.repeat(96)}`);
  console.log(`SCÉNARIO ${n} — ${text}`);
  console.log(`${why}`);
  console.log('─'.repeat(96));
}

const YESTERDAY_EVENING = Date.UTC(2026, 7, 19, 18, 30); // 21:30 à Tana, dernier cycle avant extinction
const THIS_MORNING = Date.UTC(2026, 7, 20, 3, 47); // 06:47 à Tana, allumage du PC

function stateOf(lastRun: number | null, posted = 0): SchedulerState {
  return {
    last_run_at: lastRun === null ? null : new Date(lastRun).toISOString(),
    ledger: {
      date: capDay(new Date(lastRun ?? THIS_MORNING), CONFIG.cap_timezone),
      posted,
      gateway_closed: false,
      published_titles: [],
    },
  };
}

/** Monte un scheduler simulé. `script` = ce que rend chaque cycle, dans l'ordre. */
function build(options: {
  startAt: number;
  state: SchedulerState;
  script: Array<CycleOutcome | Error>;
  ticks: number;
  cycleMs?: number;
}): { scheduler: Scheduler; clock: FakeClock } {
  const clock = new FakeClock(options.startAt);
  const report = reporter();
  let index = 0;
  let ticks = 0;

  const scheduler = new Scheduler(CONFIG, {
    now: clock.now,
    sleep: clock.sleep,
    readState: () => options.state,
    writeState: () => undefined, // rien n'est écrit sur disque en démo
    onEvent: (event) => {
      report(event);
      if (event.kind === 'cycle_finished') {
        ticks += 1;
        if (ticks >= options.ticks) scheduler.stop();
      }
    },
    runCycle: async (request) => {
      clock.advance(options.cycleMs ?? 4 * MINUTE); // une vraie génération dure des minutes
      const step = options.script[index] ?? ran(0);
      index += 1;
      if (step instanceof Error) throw step;
      // Un vrai cycle ne peut PAS dépasser le plafond qu'on lui donne : il le
      // transmet à `runPipeline` comme `generation_cap`. Le script décrit ce que
      // le pipeline PRODUIRAIT ; c'est le plafond qui tranche.
      if (step.kind === 'ran') return Promise.resolve(ran(Math.min(step.report.created, request.maxPosts)));
      return Promise.resolve(step);
    },
  });

  return { scheduler, clock };
}

function ran(created: number, rateLimited = false): CycleOutcome {
  return {
    kind: 'ran',
    report: {
      generated: created,
      created,
      createdTitles: [],
      duplicates: 0,
      refused: rateLimited ? 1 : 0,
      errors: 0,
      rateLimited,
      failure: null,
    },
  };
}

async function scenario1(): Promise<void> {
  title(
    1,
    'RATTRAPAGE AU DÉMARRAGE — le PC s’allume à 06:47',
    'Dernier cycle hier 21:30, PC éteint la nuit → 9 h 17 d’écart, au-dessus du seuil de 4 h.\n' +
      'Le cycle part à l’instant de l’allumage : aucun créneau fixe n’aurait pu le faire (le PC dormait).',
  );
  const { scheduler } = build({
    startAt: THIS_MORNING,
    state: stateOf(YESTERDAY_EVENING),
    script: [ran(2)],
    ticks: 1,
  });
  await scheduler.start();
}

async function scenario2(): Promise<void> {
  title(
    2,
    'PAS DE RATTRAPAGE — relance du scheduler 40 minutes après un cycle',
    'Écart de 40 min, SOUS le seuil de 4 h → aucun cycle immédiat. Sans ce seuil, fermer et\n' +
      'rouvrir le terminal relancerait une génération complète à chaque fois.',
  );
  const { scheduler } = build({
    startAt: THIS_MORNING,
    state: stateOf(THIS_MORNING - 40 * MINUTE, 2),
    script: [ran(1)],
    ticks: 1,
  });
  await scheduler.start();
}

async function scenario3(): Promise<void> {
  title(
    3,
    'UNE JOURNÉE ENTIÈRE — veille toutes les 3 h, plafond tenu sur la somme des cycles',
    'Le plafond de 5 posts/jour porte sur la JOURNÉE, pas sur un cycle : 2 + 2 + 1 = 5, puis les\n' +
      'cycles suivants sont sautés sans dépenser une seconde de GPU ni un appel au Gateway.',
  );
  const { scheduler } = build({
    startAt: THIS_MORNING,
    state: stateOf(YESTERDAY_EVENING),
    script: [ran(2), ran(2), ran(2), ran(2)], // le pipeline en produirait plus, le plafond l'en empêche
    ticks: 5,
  });
  await scheduler.start();
}

async function scenario4(): Promise<void> {
  title(
    4,
    'LE 429 DU GATEWAY — la journée se ferme, le moteur cède',
    'Le Gateway a son propre plafond (contrat §7) et il fait foi. Un 429 reçu ferme la journée\n' +
      'côté moteur : les cycles restants ne génèrent plus rien. S’acharner ne collectionnerait que des refus.',
  );
  const { scheduler } = build({
    startAt: THIS_MORNING,
    state: stateOf(YESTERDAY_EVENING),
    script: [ran(1, true), ran(3), ran(3)],
    ticks: 3,
  });
  await scheduler.start();
}

async function scenario5(): Promise<void> {
  title(
    5,
    'RÉSILIENCE — Ollama plante, le scheduler survit',
    'Un cycle qui lève ne tue pas la boucle : l’échec est journalisé, le cycle suivant part à\n' +
      'l’heure prévue. Aucune place du plafond n’est consommée par un cycle raté.',
  );
  const { scheduler } = build({
    startAt: THIS_MORNING,
    state: stateOf(YESTERDAY_EVENING),
    script: [new Error('Ollama : timeout — le service ne répond plus'), { kind: 'failed', message: '/health 0 network_error — ECONNREFUSED' }, ran(2)],
    ticks: 3,
  });
  await scheduler.start();
}

async function scenario6(): Promise<void> {
  title(
    6,
    'ANTI-CHEVAUCHEMENT — un cycle long, un déclencheur qui insiste',
    'Un cycle de génération dure des minutes. Pendant ce temps, un second déclenchement est\n' +
      'REFUSÉ, pas empilé : deux pipelines simultanés, ce serait deux fois le GPU et deux collectes.',
  );

  const clock = new FakeClock(THIS_MORNING);
  const report = reporter();
  let concurrent = 0;
  let maxConcurrent = 0;
  let release: (() => void) | null = null;

  const scheduler = new Scheduler(CONFIG, {
    now: clock.now,
    sleep: clock.sleep,
    readState: () => stateOf(YESTERDAY_EVENING),
    writeState: () => undefined,
    onEvent: report,
    runCycle: async () => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      if (release === null) {
        // Cycle suspendu : on simule une génération LLM qui traîne.
        await new Promise<void>((resolve) => (release = resolve));
      }
      concurrent -= 1;
      return ran(1);
    },
  });

  const first = scheduler.runOnce();
  await Promise.resolve();
  clock.advance(7 * MINUTE);

  log(clock.now(), '   (une génération est en cours depuis 7 min…)');
  const refused = await scheduler.runOnce();
  log(clock.now(), `   résultat du second déclenchement : ${refused.kind}`);

  (release as unknown as () => void)();
  await first;

  log(clock.now(), '   verrou relâché — un nouveau cycle est de nouveau possible');
  const after = await scheduler.runOnce();
  log(clock.now(), `   résultat : ${after.kind}`);
  console.log(`\n  → cycles simultanés observés au maximum : ${maxConcurrent}`);
}

async function scenario7(): Promise<void> {
  title(
    7,
    'LA FRONTIÈRE DU JOUR — celle du Gateway (Europe/Paris), pas la nôtre',
    'Le seul créneau où un compteur en UTC et celui du Gateway seraient en désaccord : le PC reste\n' +
      'allumé tard. À 01:00 à Tana il est 22:00 UTC, donc MINUIT à Paris — le Gateway a rouvert son\n' +
      'plafond. Un jour UTC l’aurait gardé fermé deux heures de plus, et la dérive est silencieuse :\n' +
      'ni erreur, ni 429, seulement des posts qui n’ont pas été écrits.',
  );

  const lateNight = Date.UTC(2026, 7, 20, 22, 30); // 01:30 à Tana, 00:30 à Paris
  console.log(`  (instant : ${new Date(lateNight).toISOString()} — jour UTC 2026-08-20, jour Paris 2026-08-21)`);

  const { scheduler } = build({
    startAt: lateNight,
    state: {
      last_run_at: new Date(lateNight - 5 * HOUR_MS).toISOString(),
      ledger: { date: '2026-08-20', posted: 5, gateway_closed: true, published_titles: [] },
    },
    script: [ran(2)],
    ticks: 1,
  });
  await scheduler.start();
}

async function main(): Promise<void> {
  console.log('CE-Lot 5 — SCHEDULER À TEMPS SIMULÉ');
  console.log(
    `Réglages : veille ${CONFIG.veille_interval_hours} h · rattrapage au-delà de ${CONFIG.startup_catchup_hours} h · ` +
      `plafond ${CONFIG.daily_post_cap} post(s)/jour`,
  );
  console.log(
    `Horaires affichés en heure locale (Antananarivo, UTC+3). Frontière du jour du plafond : ` +
      `${CONFIG.cap_timezone} — la MÊME que celle du daily_cap du Gateway (contrat §7).`,
  );
  console.log('Aucun réseau, aucun LLM, aucune écriture : le temps et le cycle sont simulés, la LOGIQUE est la vraie.');

  await scenario1();
  await scenario2();
  await scenario3();
  await scenario4();
  await scenario5();
  await scenario6();
  await scenario7();

  console.log(`\n${'─'.repeat(96)}`);
  console.log('Fin. Journée entière rejouée en quelques millisecondes, avec le vrai `Scheduler`.');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
