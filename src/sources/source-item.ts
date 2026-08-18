import { createHash } from 'node:crypto';
import { decodeHTML } from 'entities';
import { z } from 'zod';
import { uuidV5 } from '../idempotency.js';

/**
 * Format interne d'une entrée de flux, une fois normalisée.
 *
 * Ce que ce format N'EST PAS : le contenu de l'article. On ne conserve que les
 * métadonnées fournies par le flux (§ garde-fou du lot : aucun scraping de la
 * page). `excerpt` est le résumé du flux, tronqué — jamais l'article complet,
 * même quand le flux nous le sert dans `content:encoded`.
 */
export const SourceItemSchema = z
  .object({
    /** UUID v5 dérivé de l'URL normalisée : stable d'une exécution à l'autre. */
    id: z.string().uuid(),
    /** Nom du flux d'origine, tel que déclaré dans `config/feeds.json`. */
    source: z.string().min(1),
    title: z.string().min(1),
    /** URL d'origine, telle que publiée par le flux. */
    url: z.string().url(),
    /** URL nettoyée (tracking, fragment, casse) — c'est elle qui porte l'identité. */
    url_normalized: z.string().url(),
    excerpt: z.string(),
    /**
     * ISO 8601 UTC, ou `null` : tous les flux ne datent pas leurs entrées, et
     * perdre l'item pour autant serait pire que stocker un `null` explicite.
     * Le filtrage par fraîcheur (CE-Lot 4) devra traiter ce cas.
     */
    published_at: z.string().datetime().nullable(),
    discovered_at: z.string().datetime(),
    /** SHA-256 de l'URL normalisée. Porte la déduplication (contrainte UNIQUE). */
    hash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

export type SourceItem = z.infer<typeof SourceItemSchema>;

/** Longueur maximale d'un extrait. Garde-fou : on stocke un résumé, pas un article. */
export const EXCERPT_MAX_LENGTH = 500;

/**
 * Paramètres de suivi marketing : deux liens vers le même article n'en sont pas
 * deux. Les retirer est ce qui rend la déduplication utile en pratique.
 */
const TRACKING_PARAMS = /^(utm_|ic[ei]d$|fbclid$|gclid$|mc_[ce]id$|_ga$|ref$|source$|at_)/i;

/**
 * Normalise une URL pour en faire l'identité de l'article.
 *
 * Retire : fragment, paramètres de suivi, slash final, casse du schéma et de
 * l'hôte. Trie les paramètres restants pour que l'ordre n'influe pas.
 * Ne touche PAS au `www.` ni au schéma : deux hôtes distincts peuvent servir
 * des contenus distincts, les fusionner perdrait des articles.
 */
export function normalizeUrl(raw: string): string {
  const url = new URL(raw.trim());
  url.protocol = url.protocol.toLowerCase();
  url.hostname = url.hostname.toLowerCase();
  url.hash = '';

  const kept = [...url.searchParams.entries()]
    .filter(([key]) => !TRACKING_PARAMS.test(key))
    .sort(([a], [b]) => a.localeCompare(b));

  url.search = '';
  for (const [key, value] of kept) url.searchParams.append(key, value);

  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.replace(/\/+$/, '');
  }
  return url.toString();
}

/**
 * Empreinte de déduplication : SHA-256 de l'URL normalisée.
 *
 * Pourquoi l'URL seule et non `title + excerpt` : un éditeur corrige un titre,
 * réécrit un chapô, republie — c'est le MÊME article. Hasher le texte en ferait
 * un nouvel item à chaque retouche, et le moteur re-générerait sur un contenu
 * déjà traité. L'URL est ce qui identifie l'article dans la durée.
 */
export function contentHash(normalizedUrl: string): string {
  return createHash('sha256').update(normalizedUrl, 'utf8').digest('hex');
}

/** Identifiant interne, dérivé de la même URL normalisée : stable et reproductible. */
export function sourceItemId(normalizedUrl: string): string {
  return uuidV5(`source:${normalizedUrl}`);
}

/**
 * Retire le balisage, décode les entités, replie les blancs, tronque.
 *
 * L'ORDRE COMPTE. Les balises partent d'abord, les entités sont décodées
 * ensuite : l'inverse transformerait un `&lt;p&gt;` littéral en vraie balise,
 * qui serait alors supprimée avec le texte qu'elle encadre.
 *
 * Le décodage passe par `entities` plutôt qu'une table maison : les flux FR
 * servent aussi bien de l'UTF-8 direct que du `&egrave;`, et une table écrite à
 * la main serait fatalement incomplète — un extrait truffé de `&agrave;` finirait
 * tel quel dans le prompt du CE-Lot 3.
 */
export function cleanExcerpt(raw: string | undefined, maxLength = EXCERPT_MAX_LENGTH): string {
  if (!raw) return '';
  const text = decodeHTML(raw.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();

  return text.length <= maxLength ? text : `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

/** Date du flux → ISO 8601 UTC, ou `null` si absente ou illisible. */
export function toIsoDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
