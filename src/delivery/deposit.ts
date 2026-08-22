import type { PostInput } from '../contract.js';
import type { DepositOutcome, GatewayErrorCode } from '../gateway-client.js';
import type { Publication } from '../pipeline/publication.js';

/**
 * CE-Lot 4c — l'envoi réel.
 *
 * Ce module est le SEUL du chemin éditorial à connaître le Gateway. Il vit hors
 * de `src/pipeline/` à dessein : le 4b garantit « assembler n'est pas envoyer »
 * par l'absence d'import (un test le vérifie sur le code), et cette garantie ne
 * doit pas se dissoudre le jour où l'envoi arrive. Le dry-run n'est donc pas un
 * `if` enfoui dans le pipeline — c'est le fait de ne pas appeler ce fichier.
 *
 * Il n'invente rien : il consomme les `Publication` du 4b et appelle le
 * `depositPost()` du CE-Lot 1. Le `deposit` est injecté, ce qui permet de
 * couvrir chaque code de réponse sans réseau.
 */

/** Ce qu'il est advenu d'une publication. */
export type Disposition =
  /** 201 — le post existe côté Laravel, en `pending_review`. */
  | 'created'
  /** 200 `duplicate:true` — déjà déposé auparavant. Comportement voulu, pas une erreur. */
  | 'duplicate'
  /** 429 / 503 — le Gateway refuse volontairement. Ce n'est pas un bug. */
  | 'refused'
  /** 4xx anormal, réponse hors contrat, ou panne réseau. */
  | 'error'
  /** Jamais tentée : l'envoi s'est arrêté avant elle. */
  | 'skipped';

export interface DeliveryRecord {
  publication: Publication;
  disposition: Disposition;
  /** Slug réellement porté par le payload — celui de la persona, pas celui du `.env`. */
  agentSlug: string;
  idempotencyKey: string;
  /** 0 lorsqu'aucune réponse HTTP n'a été obtenue (réseau, ou publication sautée). */
  status: number;
  postId: number | string | null;
  /** `pending_review` en pratique — le Gateway ne publie jamais directement. */
  postStatus: string | null;
  code: GatewayErrorCode | null;
  message: string | null;
}

export interface DeliveryHalt {
  code: GatewayErrorCode;
  status: number;
  message: string;
  /** Publications jamais tentées à cause de cet arrêt. */
  skipped: number;
}

export interface DeliveryReport {
  records: DeliveryRecord[];
  created: number;
  duplicates: number;
  refused: number;
  errors: number;
  skipped: number;
  /** Renseigné quand l'envoi s'est arrêté avant la fin de la liste. */
  halt: DeliveryHalt | null;
}

export type DeliveryEvent =
  | { kind: 'sending'; index: number; total: number; publication: Publication }
  | { kind: 'result'; record: DeliveryRecord }
  | { kind: 'halted'; halt: DeliveryHalt };

export interface DeliveryDeps {
  /**
   * `GatewayClient.depositPost`, ou son mock.
   *
   * La clé d'idempotence est passée EXPLICITEMENT : c'est celle que le 4b a
   * dérivée du `rawBody`. La laisser au client la ferait recalculer — même
   * valeur en théorie, mais l'égalité est alors une coïncidence heureuse plutôt
   * qu'une propriété. Un test verrouille qu'elle est bien transmise.
   */
  deposit: (input: PostInput, idempotencyKey: string) => Promise<DepositOutcome>;
  onEvent?: (event: DeliveryEvent) => void;
}

/**
 * Refus DÉLIBÉRÉS du Gateway. Ils arrêtent l'envoi et ne comptent pas comme des
 * erreurs : insister ne ferait que collectionner des refus identiques.
 *
 * - 429 : le plafond dur (`daily_cap`) est atteint. Le Content Engine a son
 *   propre plafond (`generation_cap`), mais c'est celui du Gateway qui fait foi
 *   — les posts programmés d'hier y comptent aussi (CLAUDE.md D.3), et deux
 *   exécutions dans la journée s'additionnent. Le moteur cède.
 * - 503 : kill switch fermé. Fail-safe volontaire (D.10), pas une panne.
 */
const REFUSALS: ReadonlySet<GatewayErrorCode> = new Set(['rate_limited', 'automation_disabled']);

/**
 * Anomalies SYSTÉMIQUES : la cause est commune à tous les envois (même secret,
 * même horloge, même client), donc la publication suivante échouerait à
 * l'identique. On s'arrête pour ne pas transformer un secret erroné en cinq
 * lignes de log identiques.
 *
 * `contract_mismatch` et `unexpected` en font partie par prudence : on ne sait
 * pas si le post a été créé, et marteler un Gateway dont on ne comprend pas la
 * réponse est le meilleur moyen de fabriquer des doublons.
 */
const SYSTEMIC: ReadonlySet<GatewayErrorCode> = new Set([
  'missing_idempotency_key', // 400 — le client envoie toujours la clé : c'est structurel
  'unauthorized', // 401 — signature ou horloge
  'network_error', // le Gateway n'a pas répondu
  'contract_mismatch',
  'unexpected',
]);

// Restent traités POUR CETTE PUBLICATION SEULEMENT, l'envoi continue :
//  - 403 `unknown_agent`   : un slug n'est pas whitelisté ; les autres personas
//                            peuvent l'être. Anomalie de configuration, nommée.
//  - 422 `validation_failed` : ce draft-ci viole le contrat (corps trop long…) ;
//                            le suivant n'a aucune raison d'être atteint.

/**
 * Dépose chaque publication, dans l'ordre. Ne lève pas : tout se lit dans le
 * rapport. Un arrêt sur 429/503 est une terminaison propre, pas une exception.
 */
export async function deliverPublications(
  publications: Publication[],
  deps: DeliveryDeps,
): Promise<DeliveryReport> {
  const records: DeliveryRecord[] = [];
  let halt: DeliveryHalt | null = null;

  for (const [index, publication] of publications.entries()) {
    if (halt !== null) {
      records.push(skippedRecord(publication));
      continue;
    }

    deps.onEvent?.({ kind: 'sending', index: index + 1, total: publications.length, publication });

    const outcome = await deps.deposit(publication.input, publication.idempotencyKey);
    const record = toRecord(publication, outcome);
    records.push(record);
    deps.onEvent?.({ kind: 'result', record });

    if (record.disposition === 'refused' || (record.code !== null && SYSTEMIC.has(record.code))) {
      halt = {
        code: record.code as GatewayErrorCode,
        status: record.status,
        message: record.message ?? '',
        skipped: publications.length - index - 1,
      };
      deps.onEvent?.({ kind: 'halted', halt });
    }
  }

  return {
    records,
    created: records.filter((r) => r.disposition === 'created').length,
    duplicates: records.filter((r) => r.disposition === 'duplicate').length,
    refused: records.filter((r) => r.disposition === 'refused').length,
    errors: records.filter((r) => r.disposition === 'error').length,
    skipped: records.filter((r) => r.disposition === 'skipped').length,
    halt,
  };
}

function base(publication: Publication): Pick<DeliveryRecord, 'publication' | 'agentSlug' | 'idempotencyKey'> {
  return {
    publication,
    agentSlug: publication.payload.agent_slug,
    idempotencyKey: publication.idempotencyKey,
  };
}

function skippedRecord(publication: Publication): DeliveryRecord {
  return {
    ...base(publication),
    disposition: 'skipped',
    status: 0,
    postId: null,
    postStatus: null,
    code: null,
    message: null,
  };
}

function toRecord(publication: Publication, outcome: DepositOutcome): DeliveryRecord {
  if (outcome.kind === 'created' || outcome.kind === 'duplicate') {
    return {
      ...base(publication),
      // Un rejeu idempotent n'est PAS un nouveau post : même `post_id`, aucune
      // écriture supplémentaire côté Laravel. Le compter en succès gonflerait
      // le bilan d'une journée qui n'a rien publié de neuf.
      disposition: outcome.kind,
      status: outcome.status,
      postId: outcome.post.post_id,
      postStatus: outcome.post.status,
      code: null,
      message: null,
    };
  }

  return {
    ...base(publication),
    disposition: REFUSALS.has(outcome.code) ? 'refused' : 'error',
    status: outcome.status,
    postId: null,
    postStatus: null,
    code: outcome.code,
    message: outcome.message,
  };
}
