import type { Persona } from '../editorial/persona.js';
import { PexelsError, type Illustration, type PhotoSearcher } from './pexels.js';

/**
 * Choisir une illustration pour une publication.
 *
 * Deux recherches au plus, et c'est tout :
 *   1. un mot-clé de la persona gagnante (`image_keywords`) ;
 *   2. si elle ne rend aucune photo, un mot-clé générique commun.
 * Rien après. Une troisième tentative n'ajouterait que du temps d'attente pour
 * un ornement — le post part très bien sans image.
 *
 * CE MODULE NE LÈVE JAMAIS. Panne de Pexels, quota épuisé, clé morte : tout
 * devient « pas d'illustration ». C'est la règle du contrat §8bis.3 tenue de
 * notre côté aussi — perdre une publication éditoriale parce qu'une banque
 * d'images a hoqueté serait un mauvais échange.
 */

export type IllustrationOutcome =
  | {
      kind: 'found';
      image: Illustration;
      /** Les mots-clés réellement envoyés — c'est ce qui se relit dans le journal. */
      query: string;
      /** `true` si c'est le générique qui a répondu, pas la persona. */
      fallback: boolean;
    }
  | {
      kind: 'none';
      /** `no_result` : Pexels a répondu, sans photo utilisable. `unavailable` : il n'a pas répondu. */
      reason: 'no_result' | 'unavailable';
      detail: string;
    };

export interface IllustrationRequest {
  persona: Persona;
  /**
   * Mots-clés génériques communs, du fichier des personas.
   *
   * Passés en paramètre plutôt que lus ici : ce module ne lit aucun fichier,
   * exactement comme `scoring.ts` et `topic.ts` reçoivent leur configuration.
   */
  fallbackKeywords: string[];
  /**
   * De quoi VARIER le choix d'un article à l'autre — en pratique, l'`id` du
   * SourceItem.
   *
   * Le choix est DÉRIVÉ de cette graine, jamais tiré au sort. Deux raisons :
   *
   *  - sans variation du tout, les cinq posts d'une journée porteraient la même
   *    photo par persona : on aurait cassé la monotonie du texte pour installer
   *    celle de l'image ;
   *  - avec un tirage aléatoire, rejouer une exécution sur le même article
   *    changerait de photo pour rien. Ce n'est PAS ce qui fait tenir la clé
   *    d'idempotence — le draft varie déjà (température 0,4, CLAUDE.md F) et
   *    suffit à la changer — mais ajouter une seconde source de variation
   *    gratuite n'apporterait rien à personne.
   */
  seed: string;
}

export interface IllustrationDeps {
  search: PhotoSearcher;
}

export async function findIllustration(
  request: IllustrationRequest,
  deps: IllustrationDeps,
): Promise<IllustrationOutcome> {
  const { persona, fallbackKeywords, seed } = request;

  // Un mot-clé de la persona, choisi d'après l'article. Une persona peut
  // déclarer une liste VIDE : c'est un choix explicite (« générique seulement »),
  // et on passe directement à la seconde recherche.
  const personaQuery = pick(persona.image_keywords, seed);
  const genericQuery = pick(fallbackKeywords, seed);

  if (personaQuery !== null) {
    const first = await attempt(personaQuery, seed, deps);
    if (first.kind === 'found') return first;
    // Pexels n'a pas répondu : réessayer avec d'autres mots-clés ne changerait
    // rien — la panne n'est pas dans la requête. Le repli sert à un flux de
    // résultats VIDE, pas à un CDN muet.
    if (first.kind === 'failed') return { kind: 'none', reason: 'unavailable', detail: first.detail };
  }

  // Le générique n'est tenté que s'il DIFFÈRE : réémettre la même requête
  // dépenserait un appel pour obtenir la même réponse vide.
  if (genericQuery !== null && genericQuery !== personaQuery) {
    const second = await attempt(genericQuery, seed, deps);
    if (second.kind === 'found') return { ...second, fallback: true };
    if (second.kind === 'failed') return { kind: 'none', reason: 'unavailable', detail: second.detail };
  }

  return {
    kind: 'none',
    reason: 'no_result',
    detail:
      personaQuery === null && genericQuery === null
        ? 'aucun mot-clé de recherche configuré'
        : `aucune photo utilisable pour « ${[personaQuery, genericQuery].filter((q) => q !== null).join(' » ni « ')} »`,
  };
}

type Attempt =
  | { kind: 'found'; image: Illustration; query: string; fallback: false }
  /** Pexels a répondu, mais aucune photo utilisable. */
  | { kind: 'empty' }
  /** Pexels n'a pas répondu, ou a répondu autre chose qu'un 200 exploitable. */
  | { kind: 'failed'; detail: string };

/** Une recherche, et rien d'autre. */
async function attempt(query: string, seed: string, deps: IllustrationDeps): Promise<Attempt> {
  let photos: Illustration[];
  try {
    photos = await deps.search(query);
  } catch (cause) {
    // C'est ICI que la panne devient une absence d'image. Le client, lui, lève :
    // il n'a pas à savoir que l'illustration est facultative.
    const detail =
      cause instanceof PexelsError
        ? `${cause.code} — ${cause.message}`
        : cause instanceof Error
          ? cause.message
          : String(cause);
    return { kind: 'failed', detail: `« ${query} » : ${detail}` };
  }

  const chosen = pick(photos, seed);
  return chosen === null ? { kind: 'empty' } : { kind: 'found', image: chosen, query, fallback: false };
}

/**
 * Choisit un élément d'après une graine. Rend `null` sur une liste vide.
 *
 * FNV-1a 32 bits : quatre lignes, aucune dépendance, et une dispersion bien
 * suffisante pour répartir des UUID sur quinze photos. Ce n'est pas une fonction
 * de hachage cryptographique et elle n'a rien à protéger — `idempotency.ts`
 * garde ce rôle-là, et son namespace figé avec (CLAUDE.md D.2).
 */
export function pick<T>(items: readonly T[], seed: string): T | null {
  if (items.length === 0) return null;
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return items[hash % items.length] as T;
}
