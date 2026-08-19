import type { Persona } from '../editorial/persona.js';
import type { ScoringConfig } from '../editorial/scoring.js';
import { sortItems, type Assignment } from '../editorial/assign.js';
import type { SourceItem } from '../sources/source-item.js';
import type { FeedReport } from '../sources/collect.js';
import type { PersonaProfile } from '../generation/persona.js';
import type { GenerationOutcome } from '../generation/generator.js';
import type { RejectionReason } from '../generation/draft.js';
import { OllamaError } from '../generation/ollama-client.js';
import { toPersonaProfile } from './profile.js';
import { assemblePublication, type Publication } from './publication.js';
import type { PipelineConfig } from './settings.js';

/**
 * L'orchestration du CE-Lot 4b : collecte → scoring → sélection → génération →
 * assemblage. AUCUN ENVOI. Le client Gateway n'est pas importé dans ce module.
 *
 * Ce fichier n'invente aucun composant : il enchaîne ceux des lots 2, 3 et 4a.
 * Toutes ses entrées/sorties sont injectées (`collect`, `loadItems`,
 * `generate`), ce qui permet de le tester sans réseau et sans LLM.
 */

export type StopReason =
  /** Le scoring n'a retenu aucun article — cas NORMAL, pas une erreur. */
  | 'no_candidate'
  /** Le plafond de génération est rempli. */
  | 'cap_reached'
  /** Tous les candidats au-dessus du seuil ont été tentés. */
  | 'candidates_exhausted'
  /** Budget de tentatives épuisé avant d'avoir rempli le plafond. */
  | 'attempt_budget_exhausted'
  /** Ollama est en panne : on s'arrête, ce n'est pas un problème de contenu. */
  | 'llm_failure';

export interface RejectionRecord {
  item: SourceItem;
  persona: Persona;
  score: number;
  reason: RejectionReason;
  message: string;
  attempts: number;
}

export type PipelineEvent =
  | { kind: 'collected'; reports: FeedReport[] }
  | { kind: 'scored'; scanned: number; eligible: number }
  | { kind: 'attempt'; index: number; total: number; item: SourceItem; persona: Persona; score: number }
  | { kind: 'draft'; publication: Publication }
  | { kind: 'rejected'; record: RejectionRecord }
  | { kind: 'stopped'; reason: StopReason };

export interface PipelineDeps {
  /**
   * Étape 1. Absente = `--no-collect` : on trie le stock déjà en base.
   * Injectée plutôt qu'appelée en dur, pour que les tests ne touchent pas au réseau.
   */
  collect?: () => Promise<FeedReport[]>;
  /** Lue APRÈS la collecte, sinon on scorerait l'état d'avant. */
  loadItems: () => SourceItem[];
  /** Le générateur du CE-Lot 3, ou son mock. */
  generate: (item: SourceItem, profile: PersonaProfile) => Promise<GenerationOutcome>;
  now?: () => Date;
  onEvent?: (event: PipelineEvent) => void;
}

export interface PipelineResult {
  collected: FeedReport[] | null;
  /** Articles présents en base après collecte. */
  scanned: number;
  /** Articles au-dessus du seuil, toutes personas confondues. */
  eligible: number;
  /** Générations réellement lancées, rejets compris. */
  attempts: number;
  publications: Publication[];
  rejections: RejectionRecord[];
  stopped: StopReason;
  /** Renseigné uniquement sur `llm_failure`. */
  failure: { message: string } | null;
}

/** Meilleur score d'abord, toutes personas confondues. */
function byScore(assignments: Assignment[]): Assignment[] {
  // `sort` est stable en V8 : à score égal, l'ordre d'entrée (le plus récemment
  // publié d'abord, cf. `store.latest()`) est conservé. Le tri est reproductible.
  return [...assignments].sort((a, b) => b.best.score - a.best.score);
}

/**
 * Ordre d'ESSAI : le meilleur de chaque persona, puis le deuxième de chacune…
 *
 * Un tri par score global nu donne une journée signée d'une seule plume dès que
 * les flux penchent d'un côté — mesuré en réel : 4 publications sur 5 pour la
 * même persona. Le lecteur n'y voit pas un classement de pertinence, il y voit
 * un compte qui monopolise le feed.
 *
 * Le tour de rôle ne TORD PAS le score : à l'intérieur d'un tour, les candidats
 * restent classés par score, et un article n'est jamais publié devant un
 * meilleur article de la même persona. Ce qui change, c'est seulement l'ordre
 * dans lequel on descend les classements — le 1er de chaque persona avant le
 * 2e de n'importe laquelle.
 */
function byRoundRobin(assignments: Assignment[], personas: Persona[]): Assignment[] {
  const piles = new Map<string, Assignment[]>(
    personas.map((persona) => [
      persona.slug,
      byScore(assignments.filter((a) => a.winner?.slug === persona.slug)),
    ]),
  );

  const ordered: Assignment[] = [];
  const deepest = Math.max(0, ...[...piles.values()].map((pile) => pile.length));
  for (let rank = 0; rank < deepest; rank += 1) {
    const round = [...piles.values()].map((pile) => pile[rank]).filter((a): a is Assignment => a !== undefined);
    ordered.push(...byScore(round));
  }
  return ordered;
}

export async function runPipeline(
  personas: Persona[],
  houseStyleRules: string[],
  scoring: ScoringConfig,
  config: PipelineConfig,
  deps: PipelineDeps,
): Promise<PipelineResult> {
  const now = deps.now ?? (() => new Date());

  // 1. Collecte — sinon on trie un stock périmé (la fraîcheur annule tout
  //    au-delà de `max_age_hours`).
  const collected = deps.collect === undefined ? null : await deps.collect();
  if (collected !== null) deps.onEvent?.({ kind: 'collected', reports: collected });

  // 2. Scoring (CE-Lot 4a).
  const items = deps.loadItems();
  const report = sortItems(items, personas, scoring, now());
  const candidates = byRoundRobin(report.assignments.filter((a) => a.winner !== null), personas);
  deps.onEvent?.({ kind: 'scored', scanned: items.length, eligible: candidates.length });

  const publications: Publication[] = [];
  const rejections: RejectionRecord[] = [];
  let attempts = 0;
  let failure: { message: string } | null = null;

  const finish = (stopped: StopReason): PipelineResult => {
    deps.onEvent?.({ kind: 'stopped', reason: stopped });
    return {
      collected,
      scanned: items.length,
      eligible: candidates.length,
      attempts,
      publications,
      rejections,
      stopped,
      failure,
    };
  };

  // Zéro candidat est un état NORMAL : rien de pertinent aujourd'hui, ou base
  // périmée. On le dit et on s'arrête proprement.
  if (candidates.length === 0) return finish('no_candidate');

  const taken = new Map<string, number>(personas.map((p) => [p.slug, 0]));

  /** Tente un candidat. `false` = il faut arrêter la boucle. */
  const attempt = async (candidate: Assignment): Promise<boolean> => {
    const persona = candidate.winner as Persona;
    const score = candidate.best.score;
    attempts += 1;
    deps.onEvent?.({
      kind: 'attempt',
      index: attempts,
      total: config.max_generation_attempts,
      item: candidate.item,
      persona,
      score,
    });

    let outcome: GenerationOutcome;
    try {
      outcome = await deps.generate(candidate.item, toPersonaProfile(persona, houseStyleRules));
    } catch (cause) {
      // Panne d'infrastructure, PAS un rejet éditorial. Les confondre ferait
      // défiler la base entière en « rejets » sans qu'un seul draft ait été
      // réellement évalué (CE-Lot 3, `generateDraft`).
      if (!(cause instanceof OllamaError)) throw cause;
      failure = { message: `${cause.code} — ${cause.message}` };
      return false;
    }

    if (outcome.kind === 'rejected') {
      const record: RejectionRecord = {
        item: candidate.item,
        persona,
        score,
        reason: outcome.reason,
        message: outcome.message,
        attempts: outcome.attempts,
      };
      rejections.push(record);
      deps.onEvent?.({ kind: 'rejected', record });
      return true; // on pioche le suivant : la place reste à prendre
    }

    const publication = assemblePublication({
      item: candidate.item,
      persona,
      score,
      draft: outcome.draft,
      config,
    });
    publications.push(publication);
    taken.set(persona.slug, (taken.get(persona.slug) ?? 0) + 1);
    deps.onEvent?.({ kind: 'draft', publication });
    return true;
  };

  // 3-5. Sélection, génération, assemblage.
  //
  // On ne « sélectionne » pas N articles d'avance : on descend l'ordre d'essai
  // tant qu'il reste une place. Un draft rejeté ne consomme pas de place — le
  // candidat SUIVANT DE LA MÊME PERSONA la reprend au tour d'après, puisque
  // l'ordre est un tour de rôle.
  //
  // ARBITRAGE TRANCHÉ — L'ÉQUITÉ PASSE AVANT LE REMPLISSAGE.
  //
  // Quand une persona n'a plus de candidat (son unique article s'est fait
  // rejeter par le garde-fou anti-copie, par exemple), sa place N'EST PAS
  // reprise par une autre : la journée compte un post de moins. `max_per_persona`
  // n'est donc pas un ordre d'essai relâchable, c'est une limite ferme.
  //
  // Raison : `generation_cap` est un MAXIMUM, pas un objectif à atteindre.
  // Publier quatre posts au lieu de cinq ne coûte qu'un post ; laisser une
  // persona déborder chaque fois qu'une autre trébuche installe une dérive de
  // voix CUMULATIVE — au bout d'une semaine, un seul compte a écrit le feed.
  // Le volume, lui, a un filet : la validation humaine sur /admin/automation.
  // La diversité éditoriale n'en a aucun.
  //
  // Trois bornes : plafond rempli, budget de tentatives épuisé, candidats
  // épuisés. Le budget empêche une cause systématique (prompt cassé, modèle
  // inadapté) de faire défiler toute la base à ~11 s la génération.
  const budgetLeft = (): boolean => attempts < config.max_generation_attempts;
  const placeLeft = (): boolean => publications.length < config.generation_cap;

  for (const candidate of candidates) {
    if (!placeLeft() || !budgetLeft()) break;
    const slug = (candidate.winner as Persona).slug;
    // Limite ferme : on passe au suivant, on ne repêchera pas ce candidat.
    if ((taken.get(slug) ?? 0) >= config.max_per_persona) continue;
    if (!(await attempt(candidate))) return finish('llm_failure');
  }

  if (!placeLeft()) return finish('cap_reached');
  if (!budgetLeft()) return finish('attempt_budget_exhausted');
  return finish(publications.length >= config.generation_cap ? 'cap_reached' : 'candidates_exhausted');
}
