import { currentTimestamp, signatureHeader } from './signature.js';
import { idempotencyKeyForBody } from './idempotency.js';
import {
  buildPostPayload,
  HealthResponseSchema,
  PostResponseSchema,
  type HealthResponse,
  type PostInput,
  type PostPayload,
  type PostResponse,
} from './contract.js';
import type { EngineConfig } from './config.js';

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type GatewayErrorCode =
  | 'missing_idempotency_key' // 400
  | 'unauthorized' // 401 — signature ou horodatage
  | 'unknown_agent' // 403
  | 'validation_failed' // 422
  | 'rate_limited' // 429 — plafond quotidien
  | 'automation_disabled' // 503 — kill switch fermé
  | 'contract_mismatch' // réponse hors contrat (corps illisible ou champs absents)
  | 'network_error' // le Gateway n'a pas répondu
  | 'unexpected'; // tout autre code HTTP

export interface GatewayFailure {
  kind: 'error';
  code: GatewayErrorCode;
  /** 0 lorsqu'aucune réponse HTTP n'a été obtenue. */
  status: number;
  message: string;
  /** Corps tel que reçu (objet JSON, ou texte brut si le JSON était illisible). */
  body: unknown;
}

export type DepositOutcome =
  | { kind: 'created'; status: 201; idempotencyKey: string; post: PostResponse }
  | { kind: 'duplicate'; status: 200; idempotencyKey: string; post: PostResponse }
  | (GatewayFailure & { idempotencyKey: string });

export type HealthOutcome =
  | { kind: 'ok'; status: 200; health: HealthResponse }
  | GatewayFailure;

const ERROR_CODES: Record<number, GatewayErrorCode> = {
  400: 'missing_idempotency_key',
  401: 'unauthorized',
  403: 'unknown_agent',
  422: 'validation_failed',
  429: 'rate_limited',
  503: 'automation_disabled',
};

const ERROR_MESSAGES: Record<GatewayErrorCode, string> = {
  missing_idempotency_key: "En-tête Idempotency-Key absent ou invalide.",
  unauthorized: 'Signature HMAC ou horodatage refusé (secret différent, ou timestamp hors fenêtre de 300 s).',
  unknown_agent: "Agent inconnu du Gateway : vérifier AUTOMATION_AGENT_SLUG et sa whitelist côté Laravel.",
  validation_failed: 'Payload refusé par la validation du Gateway.',
  rate_limited: 'Plafond quotidien atteint pour cet agent.',
  automation_disabled: "Kill switch fermé côté Laravel : l'automatisation est désactivée.",
  contract_mismatch: "Réponse hors contrat : le Gateway n'a pas renvoyé la forme attendue.",
  network_error: "Aucune réponse du Gateway (serveur arrêté, URL erronée, timeout).",
  unexpected: 'Code HTTP inattendu.',
};

interface ParsedResponse {
  status: number;
  json: unknown;
  /** Renseigné lorsque le corps n'était pas du JSON exploitable. */
  raw?: string;
}

export class GatewayClient {
  private readonly config: EngineConfig;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;

  constructor(
    config: EngineConfig,
    options: { fetchImpl?: FetchLike; now?: () => number } = {},
  ) {
    this.config = config;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.now = options.now ?? currentTimestamp;
  }

  /**
   * POST /posts — dépose un contenu texte.
   *
   * Point critique du contrat : le payload est sérialisé UNE SEULE FOIS.
   * Cette même chaîne `rawBody` sert à (1) dériver la clé d'idempotence,
   * (2) calculer la signature, (3) constituer le corps HTTP. Toute
   * re-sérialisation ferait diverger d'un octet et vaudrait un 401.
   */
  async depositPost(input: PostInput, idempotencyKey?: string): Promise<DepositOutcome> {
    const payload: PostPayload = buildPostPayload(input, this.config.agentSlug);
    const rawBody = JSON.stringify(payload);
    const key = idempotencyKey ?? idempotencyKeyForBody(rawBody);
    const timestamp = this.now();

    const parsed = await this.send('/posts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Automation-Timestamp': String(timestamp),
        'X-Automation-Signature': signatureHeader(timestamp, rawBody, this.config.secret),
        'Idempotency-Key': key,
      },
      body: rawBody, // la chaîne signée, pas l'objet
    });

    if (parsed instanceof Error) {
      return { ...networkFailure(parsed), idempotencyKey: key };
    }

    if (parsed.status === 201 || parsed.status === 200) {
      const result = PostResponseSchema.safeParse(parsed.json);
      if (!result.success) {
        return { ...contractMismatch(parsed, result.error.message), idempotencyKey: key };
      }
      return parsed.status === 201
        ? { kind: 'created', status: 201, idempotencyKey: key, post: result.data }
        : { kind: 'duplicate', status: 200, idempotencyKey: key, post: result.data };
    }

    return { ...httpFailure(parsed), idempotencyKey: key };
  }

  /** GET /health — signé comme le reste, mais sans Idempotency-Key ni corps. */
  async health(): Promise<HealthOutcome> {
    const timestamp = this.now();
    const rawBody = ''; // requête sans corps : le message signé est `timestamp + "."`

    const parsed = await this.send('/health', {
      method: 'GET',
      headers: {
        'X-Automation-Timestamp': String(timestamp),
        'X-Automation-Signature': signatureHeader(timestamp, rawBody, this.config.secret),
      },
    });

    if (parsed instanceof Error) return networkFailure(parsed);

    if (parsed.status === 200) {
      const result = HealthResponseSchema.safeParse(parsed.json);
      if (!result.success) return contractMismatch(parsed, result.error.message);
      return { kind: 'ok', status: 200, health: result.data };
    }

    return httpFailure(parsed);
  }

  /** Exécute la requête et lit le corps. Renvoie une Error pour une panne réseau. */
  private async send(path: string, init: RequestInit): Promise<ParsedResponse | Error> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.config.gatewayUrl + path, {
        ...init,
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (cause) {
      return cause instanceof Error ? cause : new Error(String(cause));
    }

    // fetch ne lève rien sur 4xx/5xx : le statut est inspecté explicitement plus haut.
    const text = await response.text();
    try {
      return { status: response.status, json: JSON.parse(text) as unknown };
    } catch {
      return { status: response.status, json: undefined, raw: text };
    }
  }
}

function networkFailure(cause: Error): GatewayFailure {
  return {
    kind: 'error',
    code: 'network_error',
    status: 0,
    message: `${ERROR_MESSAGES.network_error} (${cause.message})`,
    body: undefined,
  };
}

function contractMismatch(parsed: ParsedResponse, detail: string): GatewayFailure {
  return {
    kind: 'error',
    code: 'contract_mismatch',
    status: parsed.status,
    message: `${ERROR_MESSAGES.contract_mismatch} ${detail}`,
    body: parsed.raw ?? parsed.json,
  };
}

function httpFailure(parsed: ParsedResponse): GatewayFailure {
  const code = ERROR_CODES[parsed.status] ?? 'unexpected';
  return {
    kind: 'error',
    code,
    status: parsed.status,
    message: ERROR_MESSAGES[code],
    body: parsed.raw ?? parsed.json,
  };
}
