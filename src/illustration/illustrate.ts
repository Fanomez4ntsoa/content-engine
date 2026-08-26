import type { Persona } from '../editorial/persona.js';
import { articleBrands, filterByBrand, type BrandTable } from './brand.js';
import { PexelsError, type Illustration, type Photo, type PhotoSearcher } from './pexels.js';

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
      /**
       * Les marques lues dans le TITRE de l'article, et le nombre de photos que
       * le filtre de cohérence a écartées pour la requête retenue.
       *
       * C'est ce qui se relit dans le journal du pipeline : sans cela, un filtre
       * qui ne filtrerait plus rien (métadonnées changées côté Pexels) serait
       * indiscernable d'un flux de résultats déjà propre.
       */
      brands: readonly string[];
      rejected: number;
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
   * Le TITRE de l'article, d'où se lit la marque dont il parle (Correctif 4).
   *
   * Le titre seul, jamais l'extrait — voir `articleBrands()` pour la mesure qui
   * tranche. Un titre sans aucune marque est le cas ordinaire : le filtre ne
   * gardera alors que des photos anonymes.
   */
  articleTitle: string;
  /**
   * La table des marques, passée en paramètre comme les mots-clés génériques :
   * ce module ne lit toujours aucun fichier.
   *
   * C'est la MÊME table qui sert à lire la marque du titre et celle des
   * métadonnées d'une photo — la symétrie est structurelle, pas une convention
   * à tenir (CLAUDE.md D.11).
   */
  brands: BrandTable;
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
  const { persona, fallbackKeywords, seed, articleTitle, brands } = request;

  // La marque de l'article se lit UNE fois, avant toute recherche : elle ne
  // dépend d'aucun résultat, et les deux tentatives la partagent.
  const wanted = articleBrands(articleTitle, brands);
  const filter = { wanted, table: brands };

  // Un mot-clé de la persona, choisi d'après l'article. Une persona peut
  // déclarer une liste VIDE : c'est un choix explicite (« générique seulement »),
  // et on passe directement à la seconde recherche.
  const personaQuery = pick(persona.image_keywords, seed);
  const genericQuery = pick(fallbackKeywords, seed);

  let rejected = 0;

  if (personaQuery !== null) {
    const first = await attempt(personaQuery, seed, deps, filter);
    if (first.kind === 'found') return { ...first, brands: wanted, rejected: first.rejected };
    if (first.kind === 'empty') rejected += first.rejected;
    // Pexels n'a pas répondu : réessayer avec d'autres mots-clés ne changerait
    // rien — la panne n'est pas dans la requête. Le repli sert à un flux de
    // résultats VIDE, pas à un CDN muet.
    if (first.kind === 'failed') return { kind: 'none', reason: 'unavailable', detail: first.detail };
  }

  // Le générique n'est tenté que s'il DIFFÈRE : réémettre la même requête
  // dépenserait un appel pour obtenir la même réponse vide.
  if (genericQuery !== null && genericQuery !== personaQuery) {
    const second = await attempt(genericQuery, seed, deps, filter);
    if (second.kind === 'found') {
      return { ...second, fallback: true, brands: wanted, rejected: rejected + second.rejected };
    }
    if (second.kind === 'empty') rejected += second.rejected;
    if (second.kind === 'failed') return { kind: 'none', reason: 'unavailable', detail: second.detail };
  }

  // AUCUNE PHOTO N'A SURVÉCU — et c'est ici que se joue le repli du Correctif 4.
  //
  // Deux issues étaient possibles : élargir la recherche, ou renoncer à
  // l'image. Le code fait LES DEUX, et dans cet ordre, sans qu'une seule ligne
  // ait été ajoutée pour cela : l'élargissement, c'est la seconde requête —
  // celle du repli générique — qui existait déjà. Un flux vidé par le filtre est
  // traité exactement comme un flux vide, puisque c'est la même situation vue de
  // l'appelant : cette requête-là n'a rien d'utilisable à offrir.
  //
  // Et si le générique ne donne rien non plus, on renonce. JAMAIS une photo de
  // marque concurrente faute de mieux : ce serait publier précisément le défaut
  // que ce correctif retire. Un post sans photo est explicitement valide
  // (contrat §8bis.3) — le texte est le contenu, l'image un ornement.
  //
  // Une troisième requête n'a pas été ajoutée : le stock anonyme mesuré est tel
  // (jamais moins de 10 survivantes sur les 15 d'une page) qu'atteindre ce point
  // signifie une panne ou un vocabulaire mal réglé, pas un manque de chance.
  const attempted = [personaQuery, genericQuery].filter((q) => q !== null);
  return {
    kind: 'none',
    reason: 'no_result',
    detail:
      attempted.length === 0
        ? 'aucun mot-clé de recherche configuré'
        : `aucune photo utilisable pour « ${attempted.join(' » ni « ')} »` +
          (rejected > 0
            ? ` (${rejected} écartée(s) par cohérence de marque${wanted.length > 0 ? ` — l'article parle de ${wanted.join(', ')}` : ' — le titre ne nomme aucune marque'})`
            : ''),
  };
}

type Attempt =
  | { kind: 'found'; image: Illustration; query: string; fallback: false; rejected: number }
  /** Pexels a répondu, mais aucune photo utilisable — vide, ou vidée par le filtre. */
  | { kind: 'empty'; rejected: number }
  /** Pexels n'a pas répondu, ou a répondu autre chose qu'un 200 exploitable. */
  | { kind: 'failed'; detail: string };

/** Une recherche, son filtre de marque, et rien d'autre. */
async function attempt(
  query: string,
  seed: string,
  deps: IllustrationDeps,
  filter: { wanted: readonly string[]; table: BrandTable },
): Promise<Attempt> {
  let photos: Photo[];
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

  // LE FILTRE S'APPLIQUE AVANT LE TIRAGE, jamais après.
  //
  // Choisir puis vérifier reviendrait à tirer une photo au sort et à renoncer si
  // elle tombe mal : on perdrait les onze photos correctes de la page parce que
  // la douzième était un iPhone. On retire d'abord, on choisit ensuite parmi ce
  // qui reste.
  const survivors = filterByBrand(photos, filter.wanted, filter.table);
  const rejected = photos.length - survivors.length;

  // `pick()` travaille sur les SURVIVANTES, et le déterminisme tient toujours :
  // même article, mêmes résultats, même liste de survivantes, même graine, donc
  // même photo. Ce qui change, c'est le rang tiré — et c'était déjà le cas dès
  // que Pexels réordonnait ses résultats.
  const chosen = pick(survivors, seed);
  return chosen === null
    ? { kind: 'empty', rejected }
    : {
        kind: 'found',
        // Le payload ne reçoit QUE les deux champs du contrat : les métadonnées
        // de marque ont servi à décider, elles ne sont pas publiées.
        image: { url: chosen.url, photographer: chosen.photographer },
        query,
        fallback: false,
        rejected,
      };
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
