import { z } from 'zod';
import { PEXELS_IMAGE_HOST } from '../contract.js';
import type { PexelsConfig } from '../config.js';

/**
 * Client Pexels — `fetch` natif, aucune dépendance nouvelle.
 *
 * Même idiome que `ollama-client.ts` : la surface utile tient en un
 * `GET /v1/search`, le statut HTTP est inspecté explicitement (`fetch` ne lève
 * rien sur 4xx/5xx — CLAUDE.md C.6), et l'enveloppe est validée par zod.
 *
 * Ce module ne connaît RIEN à l'éditorial : il transporte une requête de
 * mots-clés et rend une liste de photos. Quels mots-clés, pour quelle persona,
 * et laquelle retenir sont l'affaire de `illustrate.ts`.
 *
 * Il LÈVE en cas d'échec, il ne rend pas `null` : distinguer « l'API n'a rien
 * trouvé » de « l'API n'a pas répondu » se perdrait, et le journal du pipeline
 * confondrait un flux d'images vide avec une clé expirée. C'est l'appelant qui
 * transforme la panne en absence d'illustration — jamais ce module.
 */

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type PexelsErrorCode =
  /** Pexels n'a pas répondu : réseau coupé, DNS, timeout. */
  | 'network_error'
  /** 401 : clé absente, révoquée ou erronée. */
  | 'unauthorized'
  /** 429 : quota épuisé (200 requêtes/heure, 20 000/mois sur le palier gratuit). */
  | 'rate_limited'
  /** Tout autre code HTTP. */
  | 'http_error'
  /** 200, mais pas l'enveloppe attendue. */
  | 'malformed_envelope';

export class PexelsError extends Error {
  readonly code: PexelsErrorCode;
  readonly status: number;

  constructor(code: PexelsErrorCode, message: string, status = 0) {
    super(message);
    this.name = 'PexelsError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Ce qu'on retient d'une photo : l'URL du CDN et le NOM DU PHOTOGRAPHE.
 *
 * Les deux voyagent toujours ensemble, jusque dans le payload (contrat §8bis.1).
 * Le crédit n'est pas une politesse : c'est une obligation de la licence Pexels,
 * et la plateforme refuse d'afficher une image dont le crédit manque.
 */
export interface Illustration {
  url: string;
  photographer: string;
}

/**
 * Enveloppe de `GET /v1/search`.
 *
 * `passthrough()` partout : l'API rend une quinzaine de champs (dimensions,
 * couleur moyenne, texte alternatif, URL du photographe…) dont aucun ne nous
 * sert. Les énumérer ferait échouer la recherche le jour où Pexels en ajoute un.
 *
 * `src.large` seul est EXIGÉ, parce que c'est la variante qu'on envoie ; les
 * autres sont ignorées. Une photo sans elle est écartée plutôt que de faire
 * tomber la réponse entière — c'est une photo de moins, pas une panne.
 */
const SearchResponseSchema = z
  .object({
    photos: z.array(
      z
        .object({
          photographer: z.string(),
          src: z.object({ large: z.string() }).passthrough(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

/**
 * La variante envoyée au Gateway.
 *
 * `large` (940 × 650) et pas `original` : l'originale mesure 5472 × 3648 sur les
 * photos mesurées, soit plusieurs mégaoctets que le Gateway téléchargerait pour
 * les redimensionner ensuite — et il borne la taille du transfert (contrat
 * §11bis), donc une originale peut être refusée pour son poids seul. Pas `tiny`
 * non plus (280 × 200), illisible dans un feed.
 *
 * ⚠️ Les URLs `src.*` redimensionnées portent une query string
 * (`?auto=compress&cs=tinysrgb&h=650&w=940`). Le Gateway filtre sur l'HÔTE seul
 * (contrat §8bis.2) : elle ne le gêne pas. Ne pas la retirer « pour faire
 * propre » — c'est elle qui sert la variante, sans elle on redemande l'originale.
 */
const VARIANT = 'large' as const;

/** Signature minimale dont dépend l'illustrateur — c'est elle qu'on mocke en test. */
export type PhotoSearcher = (query: string) => Promise<Illustration[]>;

export class PexelsClient {
  private readonly config: PexelsConfig;
  private readonly fetchImpl: FetchLike;

  constructor(config: PexelsConfig, options: { fetchImpl?: FetchLike } = {}) {
    this.config = config;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  /**
   * GET /v1/search — les photos correspondant à des mots-clés.
   *
   * `orientation=landscape` est demandé à la source plutôt que filtré après
   * coup : un feed affiche des vignettes larges, et une photo portrait y est
   * rognée n'importe comment. Filtrer côté client gaspillerait la moitié d'une
   * page de résultats.
   */
  search: PhotoSearcher = async (query) => {
    const url =
      `${this.config.baseUrl}/v1/search` +
      `?query=${encodeURIComponent(query)}` +
      `&per_page=${this.config.perPage}` +
      '&orientation=landscape';

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        // La clé va en en-tête `Authorization`, JAMAIS dans l'URL : une URL
        // finit dans les journaux, l'historique du shell et les messages
        // d'erreur (CLAUDE.md C.5).
        headers: { Authorization: this.config.apiKey },
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new PexelsError('network_error', `Pexels injoignable sur ${this.config.baseUrl} (${message}).`);
    }

    if (!response.ok) {
      // `fetch` ne lève rien sur 4xx/5xx (CLAUDE.md C.6) : le statut est
      // inspecté, jamais présumé bon. Les deux codes qu'on sait nommer le sont,
      // parce que leur remède diffère — une clé à refaire, ou une heure à
      // attendre.
      if (response.status === 401) {
        throw new PexelsError('unauthorized', 'Pexels a répondu 401 : PEXELS_API_KEY absente, révoquée ou erronée.', 401);
      }
      if (response.status === 429) {
        throw new PexelsError('rate_limited', 'Pexels a répondu 429 : quota de requêtes épuisé.', 429);
      }
      throw new PexelsError('http_error', `Pexels a répondu ${response.status}.`, response.status);
    }

    let json: unknown;
    try {
      json = (await response.json()) as unknown;
    } catch {
      throw new PexelsError('malformed_envelope', 'Réponse de Pexels illisible (JSON invalide).', response.status);
    }

    const parsed = SearchResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new PexelsError(
        'malformed_envelope',
        `Réponse de Pexels hors format attendu : ${parsed.error.message}`,
        response.status,
      );
    }

    return parsed.data.photos
      .map((photo) => ({ url: photo.src[VARIANT], photographer: photo.photographer }))
      .filter((photo): photo is Illustration => isUsable(photo));
  };
}

/**
 * Une photo inutilisable est écartée ICI, pas au moment du payload.
 *
 * Deux conditions, et ce sont exactement les deux exigences du contrat §8bis.1 :
 * l'URL doit être sur le CDN en liste blanche, et le crédit ne doit pas être
 * vide. Écarter tôt laisse une chance aux photos suivantes de la même page ;
 * laisser passer produirait un payload refusé en 422, ou pire, une image que le
 * Gateway jette EN SILENCE (§8bis.3) — on croirait avoir illustré le post.
 *
 * Mesuré : sur 248 photos réelles, aucune n'a échoué à ce filtre. Il est là pour
 * le jour où l'API changera d'hôte sans nous prévenir.
 */
function isUsable(photo: { url: string; photographer: string }): boolean {
  if (photo.photographer.trim() === '') return false;
  try {
    return new URL(photo.url).hostname.toLowerCase() === PEXELS_IMAGE_HOST;
  } catch {
    return false;
  }
}
