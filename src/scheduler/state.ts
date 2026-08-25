import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';

/**
 * L'état persistant du scheduler — ce qui doit survivre à l'extinction du PC.
 *
 * Deux faits seulement, et ils ne se déduisent de rien d'autre :
 *
 *  - `last_run_at`, sans quoi le rattrapage du matin ne saurait pas s'il a
 *    quelque chose à rattraper ;
 *  - le `ledger` du jour, sans quoi le plafond quotidien se remettrait à zéro à
 *    chaque relance et trois relances feraient trois fois cinq posts.
 *
 * Un fichier JSON plutôt qu'une table dans `storage/sources.db` : le scheduler
 * ne touche à la base des sources par aucun autre biais, lui y ajouter une table
 * le rendrait dépendant d'un schéma qu'il ne possède pas. Et un état de six
 * lignes se relit à l'œil nu quand une journée s'est mal passée.
 */

/** Compteur de la journée. `date` est un jour civil de `cap_timezone` (`YYYY-MM-DD`). */
export const DailyLedgerSchema = z.object({
  date: z.string(),
  /** Posts réellement CRÉÉS (201). Un doublon idempotent (200) n'écrit rien côté Laravel. */
  posted: z.number().int().min(0),
  /**
   * Le Gateway a répondu 429 aujourd'hui : sa journée est pleine, la nôtre est
   * close. Mémorisé pour que les cycles suivants ne dépensent pas de GPU avant
   * de se le faire redire.
   */
  gateway_closed: z.boolean(),
  /**
   * Titres des ARTICLES SOURCES effectivement déposés aujourd'hui — la mémoire
   * du filtre de sujet (Correctif 2).
   *
   * POURQUOI ICI. C'est la seule source fiable de « ce que nous avons publié
   * aujourd'hui ». La base des sources ne sait pas ce qui a été publié : elle
   * stocke ce qui a été COLLECTÉ, et rien ne l'estampille au dépôt. Le Gateway,
   * lui, ne rend qu'un compte (`/health` : `count_today`), jamais la liste des
   * posts — et le contrat étant figé en v1, ce n'est pas négociable. Reste ce
   * registre, qui porte déjà `posted` pour exactement la même journée.
   *
   * Il hérite donc de la bonne frontière SANS UNE LIGNE DE PLUS : `rollDay()`
   * remet le registre à neuf au changement de jour civil de `cap_timezone`, si
   * bien qu'un sujet publié avant-hier ne peut pas bloquer un candidat
   * aujourd'hui — la fenêtre du filtre EST celle du plafond, par construction et
   * non par une seconde règle qu'il faudrait tenir d'accord avec la première.
   *
   * Ce sont des TITRES et non des mots-clés déjà calculés : le fichier reste
   * relisible à l'œil nu, et surtout un réglage de `config/topics.json`
   * (un mot vide ajouté, le seuil déplacé) s'applique immédiatement au passé du
   * jour. Des mots-clés figés au dépôt, eux, vieilliraient en silence.
   *
   * `default([])` n'est pas de la complaisance : un état écrit avant ce
   * correctif est parfaitement valide, et le refuser ferait repartir le registre
   * à zéro — donc rouvrirait le plafond du jour sur des places déjà prises.
   */
  published_titles: z.array(z.string()).default([]),
});

export type DailyLedger = z.infer<typeof DailyLedgerSchema>;

export const SchedulerStateSchema = z
  .object({
    /** Fin du dernier cycle, ISO 8601 UTC. `null` = jamais exécuté. */
    last_run_at: z.string().nullable(),
    ledger: DailyLedgerSchema,
  })
  .strict();

export type SchedulerState = z.infer<typeof SchedulerStateSchema>;

export const DEFAULT_STATE_PATH = resolve(process.cwd(), 'storage/scheduler-state.json');

/**
 * LE JOUR DU PLAFOND EST CELUI DU GATEWAY, PAS LE NÔTRE.
 *
 * Le Gateway borne son `daily_cap` sur le jour civil de
 * `config('automation.cap_timezone')` — `Europe/Paris` par défaut, le fuseau de
 * l'AUDIENCE. Vérifié dans son code, pas seulement dans sa doc
 * (`AutomationQuota::dayWindow()` : `startOfDay()` rendu dans ce fuseau, puis
 * reconverti en UTC). En été, minuit à Paris vaut 22:00 UTC la veille.
 *
 * Le moteur DOIT compter sur la même frontière. Un jour UTC ferait basculer
 * notre compteur 2 h après le sien (1 h en hiver) : pendant cette fenêtre, le
 * Gateway accorderait des places que le moteur refuserait de remplir. La dérive
 * est silencieuse — elle ne produit ni erreur ni 429, seulement des posts qui
 * n'ont pas été écrits.
 *
 * `Intl` est utilisé plutôt qu'un décalage calculé : il connaît les changements
 * d'heure, et un jour de bascule dure 23 ou 25 h. C'est exactement pour cela que
 * le Laravel écrit `addDay()` et non `addHours(24)`.
 *
 * Ce n'est donc PAS de la logique de fuseau ajoutée au moteur : c'est un réglage
 * copié de l'autre côté du contrat, au même titre que le secret HMAC.
 */
export function capDay(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function freshState(now: Date, timeZone: string): SchedulerState {
  return { last_run_at: null, ledger: freshLedger(now, timeZone) };
}

export function freshLedger(now: Date, timeZone: string): DailyLedger {
  return { date: capDay(now, timeZone), posted: 0, gateway_closed: false, published_titles: [] };
}

export interface StateLoad {
  state: SchedulerState;
  /**
   * Renseigné quand l'état sur disque était illisible et qu'on est reparti à
   * neuf. Ce n'est pas silencieux : repartir à zéro remet le plafond du jour à
   * zéro aussi, l'utilisateur doit le savoir.
   */
  recovered: string | null;
}

/**
 * Lit l'état. Ne lève JAMAIS : un état corrompu ne doit pas empêcher le moteur
 * de tourner. Le PC est coupé à l'interrupteur tous les soirs — un fichier
 * tronqué est un incident attendu, pas une exception.
 */
export function loadSchedulerState(now: Date, timeZone: string, path = DEFAULT_STATE_PATH): StateLoad {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    // Premier lancement : aucun état, aucun message d'alarme.
    return { state: freshState(now, timeZone), recovered: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (cause) {
    return { state: freshState(now, timeZone), recovered: `JSON illisible (${(cause as Error).message})` };
  }

  const result = SchedulerStateSchema.safeParse(parsed);
  if (!result.success) {
    return {
      state: freshState(now, timeZone),
      recovered: `forme inattendue (${result.error.message.slice(0, 120)})`,
    };
  }
  return { state: result.data, recovered: null };
}

/**
 * Écrit l'état de façon atomique : fichier temporaire puis `rename`.
 *
 * Un `rename` sur le même système de fichiers est atomique — le lecteur voit
 * l'ancien état ou le nouveau, jamais un fichier à moitié écrit. Sans cela, une
 * coupure pendant l'écriture (le PC s'éteint, c'est le mode d'arrêt NORMAL ici)
 * laisserait un JSON tronqué, et le rattrapage du lendemain partirait d'un état
 * perdu.
 */
export function saveSchedulerState(state: SchedulerState, path = DEFAULT_STATE_PATH): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(temp, path);
}
