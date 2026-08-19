import { z } from 'zod';
import type { OllamaConfig } from '../config.js';

/**
 * Client Ollama — `fetch` natif, pas la lib `ollama`.
 *
 * Pourquoi : la surface utile tient en un `POST /api/generate`. La lib
 * officielle apporterait un arbre de dépendances de production et ses propres
 * abstractions pour un seul appel. `fetch` garde l'idiome du CE-Lot 1
 * (`AbortSignal.timeout`, statut HTTP inspecté explicitement) et zéro
 * dépendance nouvelle.
 *
 * Ce module ne connaît RIEN au contenu : il transporte un prompt et rend une
 * chaîne. Le sens de cette chaîne est l'affaire de `draft.ts`.
 */

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type OllamaErrorCode =
  | 'network_error' // Ollama n'a pas répondu : service arrêté, URL erronée, timeout
  | 'model_not_found' // 404 : le modèle n'a pas été téléchargé
  | 'http_error' // tout autre code HTTP
  | 'malformed_envelope'; // 200, mais pas l'enveloppe attendue

export class OllamaError extends Error {
  readonly code: OllamaErrorCode;
  readonly status: number;
  readonly body: unknown;

  constructor(code: OllamaErrorCode, message: string, status = 0, body: unknown = undefined) {
    super(message);
    this.name = 'OllamaError';
    this.code = code;
    this.status = status;
    this.body = body;
  }
}

/**
 * Enveloppe de `/api/generate` en mode non-streamé.
 *
 * `done_reason` est retenu parce qu'il porte un diagnostic qu'on ne retrouve
 * nulle part ailleurs : `"length"` signale une réponse TRONQUÉE par la limite de
 * contexte. Le JSON sera alors invalide, et sans ce champ on accuserait le
 * modèle au lieu d'augmenter `OLLAMA_NUM_CTX`.
 */
const GenerateResponseSchema = z
  .object({
    model: z.string().min(1),
    response: z.string(),
    done: z.boolean(),
    done_reason: z.string().optional(),
    total_duration: z.number().optional(),
    eval_count: z.number().optional(),
  })
  .passthrough();

export interface CompletionRequest {
  prompt: string;
  /** JSON Schema passé tel quel à Ollama : le décodage devient contraint. */
  format?: unknown;
}

export interface CompletionResult {
  /** Texte brut produit par le modèle. Non interprété ici. */
  response: string;
  /** Modèle réellement servi, tel qu'Ollama le rapporte. */
  model: string;
  /** `"stop"` en cas normal, `"length"` si la réponse a été tronquée. */
  doneReason: string | null;
  durationMs: number | null;
  evalCount: number | null;
}

/** Signature minimale dont dépend le générateur — c'est elle qu'on mocke en test. */
export type Completer = (request: CompletionRequest) => Promise<CompletionResult>;

export class OllamaClient {
  private readonly config: OllamaConfig;
  private readonly fetchImpl: FetchLike;

  constructor(config: OllamaConfig, options: { fetchImpl?: FetchLike } = {}) {
    this.config = config;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  /**
   * POST /api/generate, non streamé.
   *
   * `stream: false` est impératif : en streaming, Ollama répond par une suite de
   * lignes JSON et `await response.json()` échouerait sur la deuxième.
   */
  complete: Completer = async (request) => {
    const payload = {
      model: this.config.model,
      prompt: request.prompt,
      stream: false,
      ...(request.format === undefined ? {} : { format: request.format }),
      options: {
        temperature: this.config.temperature,
        num_ctx: this.config.numCtx,
      },
    };

    const parsed = await this.send('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const result = GenerateResponseSchema.safeParse(parsed.json);
    if (!result.success) {
      throw new OllamaError(
        'malformed_envelope',
        `Réponse d'Ollama hors format attendu : ${result.error.message}`,
        parsed.status,
        parsed.raw ?? parsed.json,
      );
    }

    const envelope = result.data;
    return {
      response: envelope.response,
      model: envelope.model,
      doneReason: envelope.done_reason ?? null,
      // Ollama compte en nanosecondes.
      durationMs: envelope.total_duration === undefined ? null : Math.round(envelope.total_duration / 1e6),
      evalCount: envelope.eval_count ?? null,
    };
  };

  /** GET /api/tags — sert à vérifier qu'Ollama répond ET que le modèle est présent. */
  async listModels(): Promise<string[]> {
    const parsed = await this.send('/api/tags', { method: 'GET' });
    const result = z
      .object({ models: z.array(z.object({ name: z.string() }).passthrough()) })
      .safeParse(parsed.json);

    if (!result.success) {
      throw new OllamaError(
        'malformed_envelope',
        `Liste des modèles hors format attendu : ${result.error.message}`,
        parsed.status,
        parsed.raw ?? parsed.json,
      );
    }
    return result.data.models.map((model) => model.name);
  }

  /**
   * Exécute la requête, inspecte le statut, lit le corps.
   *
   * `fetch` ne lève rien sur 4xx/5xx — même piège qu'au CE-Lot 1 : le statut est
   * inspecté explicitement, jamais présumé bon.
   */
  private async send(path: string, init: RequestInit): Promise<{ status: number; json: unknown; raw?: string }> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.config.baseUrl + path, {
        ...init,
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new OllamaError(
        'network_error',
        `Ollama injoignable sur ${this.config.baseUrl} (${message}). ` +
          "Vérifier que le service tourne : `ollama ps`.",
      );
    }

    const text = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      json = undefined;
    }

    if (!response.ok) {
      if (response.status === 404) {
        throw new OllamaError(
          'model_not_found',
          `Modèle « ${this.config.model} » inconnu d'Ollama. ` +
            `Le télécharger : \`ollama pull ${this.config.model}\`.`,
          404,
          json ?? text,
        );
      }
      throw new OllamaError('http_error', `Ollama a répondu ${response.status}.`, response.status, json ?? text);
    }

    return json === undefined ? { status: response.status, json, raw: text } : { status: response.status, json };
  }
}
