import type { HealthOutcome } from '../gateway-client.js';
import type { PipelineResult } from '../pipeline/run.js';
import type { Publication } from '../pipeline/publication.js';
import type { DeliveryReport } from '../delivery/deposit.js';

/**
 * UN CYCLE = le pipeline complet du CE-Lot 4c, borné par un plafond.
 *
 * Ce module n'invente rien : il enchaîne `/health` (CE-Lot 1), `runPipeline`
 * (4b) et `deliverPublications` (4c), et rend au scheduler les deux seuls
 * chiffres dont la couche temporelle a besoin — combien de posts ont été créés,
 * et si le Gateway a fermé la journée.
 *
 * Tout est injecté : les tests du lot exercent la couche temporelle sans
 * réseau, sans LLM et sans base.
 */

export type CycleSkipReason =
  /** Kill switch fermé côté Laravel : tout POST répondrait 503 (CLAUDE.md D.10). */
  | 'kill_switch'
  /** Le Gateway a déjà consommé son `daily_cap` : tout POST répondrait 429. */
  | 'gateway_cap'
  /** Le budget du moteur pour la journée est épuisé — décidé sans même appeler /health. */
  | 'engine_cap';

export interface CycleReport {
  /** Drafts assemblés par le pipeline (rejets non compris). */
  generated: number;
  /** 201 — des posts qui existent maintenant côté Laravel. Seul chiffre qui décrémente le plafond. */
  created: number;
  /**
   * Titres des articles sources RÉELLEMENT déposés (201), pour la mémoire du
   * filtre de sujet (Correctif 2).
   *
   * Même règle que `created`, et pour la même raison : seuls les 201 comptent.
   * Un `200 duplicate:true` n'a rien écrit côté Laravel — l'inscrire ferait
   * garder un sujet au nom d'un post que ce cycle n'a pas publié. Le sens de
   * l'erreur est d'ailleurs le bon : à incertitude égale, le filtre doit laisser
   * passer plutôt qu'écarter (voir `topic.ts`).
   */
  createdTitles: string[];
  /** 200 `duplicate:true` — rejeu idempotent, rien de neuf publié. */
  duplicates: number;
  /** 429 / 503 — refus délibérés du Gateway. */
  refused: number;
  errors: number;
  /** 429 rencontré : la journée est close côté Gateway. */
  rateLimited: boolean;
  /** Panne Ollama survenue en cours de cycle, drafts déjà produits mis à part. */
  failure: string | null;
}

export type CycleOutcome =
  | { kind: 'ran'; report: CycleReport }
  | { kind: 'skipped'; reason: CycleSkipReason; detail: string }
  /** Panne : Gateway injoignable, Ollama mort, anomalie. Le scheduler LOGUE et survit. */
  | { kind: 'failed'; message: string };

export interface CycleRequest {
  /** Nombre maximal de posts que cette exécution a le droit de déposer. */
  maxPosts: number;
  /**
   * Titres des articles déjà déposés PENDANT LA JOURNÉE EN COURS.
   *
   * Transmis par le scheduler, qui seul tient le registre du jour. Le cycle ne
   * les lit pas : il les passe au pipeline, qui en fait la mémoire de son filtre
   * de sujet. La frontière de jour est donc décidée en un seul endroit.
   */
  publishedTitles: string[];
}

export type CycleEvent =
  | { kind: 'health'; enabled: boolean; countToday: number; dailyCap: number; remaining: number }
  | { kind: 'cap'; requested: number; effective: number }
  | { kind: 'generated'; result: PipelineResult }
  | { kind: 'delivered'; report: DeliveryReport };

export interface CycleDeps {
  health: () => Promise<HealthOutcome>;
  /** `runPipeline` câblé sur le vrai stock et le vrai Ollama, plafonné à `cap`. */
  runPipeline: (cap: number, publishedTitles: string[]) => Promise<PipelineResult>;
  deliver: (publications: Publication[]) => Promise<DeliveryReport>;
  onEvent?: (event: CycleEvent) => void;
}

const emptyReport = (): CycleReport => ({
  generated: 0,
  created: 0,
  createdTitles: [],
  duplicates: 0,
  refused: 0,
  errors: 0,
  rateLimited: false,
  failure: null,
});

/**
 * Déroule un cycle. Ne lève pas volontairement — mais le scheduler l'enveloppe
 * quand même : une dépendance injectée reste du code étranger.
 */
export async function runEditorialCycle(request: CycleRequest, deps: CycleDeps): Promise<CycleOutcome> {
  // 1. L'état du Gateway AVANT de toucher au GPU.
  //
  // `/health` n'est soumis ni au kill switch ni au plafond (D.10) : il répond
  // quand tout le reste refuserait. L'interroger d'abord évite de dépenser une
  // minute de génération pour cinq drafts qui se feraient tous refuser — et
  // c'est la seule façon de connaître le compteur du Gateway, qui compte aussi
  // les posts programmés et les dépôts d'une autre exécution (D.3).
  const health = await deps.health();
  if (health.kind !== 'ok') {
    return { kind: 'failed', message: `/health ${health.status} ${health.code} — ${health.message}` };
  }

  const h = health.health;
  deps.onEvent?.({
    kind: 'health',
    enabled: h.automation_enabled,
    countToday: h.count_today,
    dailyCap: h.daily_cap,
    remaining: h.remaining_today,
  });

  if (!h.automation_enabled) {
    return { kind: 'skipped', reason: 'kill_switch', detail: 'automation_enabled=false — tout POST répondrait 503' };
  }
  if (h.remaining_today <= 0) {
    return {
      kind: 'skipped',
      reason: 'gateway_cap',
      detail: `${h.count_today}/${h.daily_cap} consommés côté Gateway — tout POST répondrait 429`,
    };
  }

  // 2. Le plafond effectif est le PLUS BAS des deux, et celui du Gateway prime
  //    toujours : c'est lui qui refuse. Générer au-delà ne produirait que des
  //    drafts refusés en 429, GPU dépensé compris.
  const effective = Math.min(request.maxPosts, h.remaining_today);
  deps.onEvent?.({ kind: 'cap', requested: request.maxPosts, effective });

  const result = await deps.runPipeline(effective, request.publishedTitles);
  deps.onEvent?.({ kind: 'generated', result });

  const failure = result.failure === null ? null : result.failure.message;

  if (result.publications.length === 0) {
    // Une panne Ollama sans le moindre draft n'est pas « une journée sans
    // actualité » : c'est un échec, et le journal doit les distinguer.
    return result.stopped === 'llm_failure'
      ? { kind: 'failed', message: `Ollama — ${failure ?? 'panne'}` }
      : { kind: 'ran', report: emptyReport() };
  }

  // 3. Envoi. Les drafts déjà produits partent MÊME si la génération s'est
  //    arrêtée sur une panne : ils sont valides, les jeter gaspillerait le GPU
  //    déjà dépensé.
  const delivery = await deps.deliver(result.publications);
  deps.onEvent?.({ kind: 'delivered', report: delivery });

  return {
    kind: 'ran',
    report: {
      generated: result.publications.length,
      created: delivery.created,
      createdTitles: delivery.records
        .filter((record) => record.disposition === 'created')
        .map((record) => record.publication.item.title),
      duplicates: delivery.duplicates,
      refused: delivery.refused,
      errors: delivery.errors,
      rateLimited: delivery.records.some((record) => record.code === 'rate_limited'),
      failure,
    },
  };
}
