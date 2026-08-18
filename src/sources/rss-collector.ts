import Parser from 'rss-parser';
import {
  cleanExcerpt,
  contentHash,
  normalizeUrl,
  SourceItemSchema,
  sourceItemId,
  toIsoDate,
  type SourceItem,
} from './source-item.js';
import type { Feed } from './feeds.js';

export const DEFAULT_TIMEOUT_MS = 10_000;
const USER_AGENT = 'ContentEngine/0.1 (+https://laplateformeduportable.fr)';

/**
 * `description` est récupérée SÉPARÉMENT de `content` : rss-parser fait de
 * `item.content` un alias de `content:encoded` quand ce champ existe — c'est
 * l'article ENTIER chez Frandroid comme chez Numerama. Le lot interdit de
 * stocker le contenu complet ; on veut le chapô, donc la description brute.
 */
const parser: Parser<Record<string, unknown>, Record<string, unknown>> = new Parser({
  customFields: { item: [['description', 'rawDescription']] },
});

export interface ParsedFeed {
  items: SourceItem[];
  /** Entrées présentes dans le flux. */
  read: number;
  /** Entrées écartées faute de titre ou d'URL exploitable. */
  invalid: number;
}

/**
 * Récupère le XML d'un flux. Sépare volontairement le réseau du parsing : les
 * tests exercent `parseFeedXml` sur des fixtures figées, sans toucher au réseau.
 */
export async function fetchFeedXml(
  url: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<string> {
  const doFetch = options.fetchImpl ?? fetch;
  const response = await doFetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/xml, text/xml, */*' },
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
                                 redirect: 'follow',
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }
  return response.text();
}

/**
 * XML d'un flux → SourceItem validés.
 *
 * Une entrée inexploitable (titre ou lien absent, URL illisible) est ÉCARTÉE et
 * comptée, jamais insérée à moitié : le lot exige qu'un flux malformé ne puisse
 * pas injecter un SourceItem invalide. Le reste du flux est conservé — un
 * mauvais item ne fait pas perdre les quarante autres.
 */
export async function parseFeedXml(
  xml: string,
  sourceName: string,
  discoveredAt: string = new Date().toISOString(),
): Promise<ParsedFeed> {
  const head = xml.slice(0, 500).trimStart().toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html')) {
    // Cas courant : page d'erreur, mur anti-bot ou redirection vers l'accueil.
    throw new Error('HTML reçu au lieu de XML (flux déplacé, ou réponse anti-bot ?)');
  }

  const feed = await parser.parseString(xml);
  const entries = (feed.items ?? []) as Array<Record<string, unknown>>;

  const items: SourceItem[] = [];
  let invalid = 0;

  for (const entry of entries) {
    const item = toSourceItem(entry, sourceName, discoveredAt);
    if (item === null) invalid += 1;
    else items.push(item);
  }

  return { items, read: entries.length, invalid };
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** Une entrée de flux → SourceItem, ou `null` si elle est inexploitable. */
function toSourceItem(
  entry: Record<string, unknown>,
  sourceName: string,
  discoveredAt: string,
): SourceItem | null {
  const title = str(entry['title']);
  const link = str(entry['link']) ?? str(entry['guid']) ?? str(entry['id']);
  if (title === undefined || link === undefined) return null;

  let normalized: string;
  try {
    normalized = normalizeUrl(link);
  } catch {
    return null; // lien relatif ou illisible : rien à en tirer
  }

  // Ordre délibéré : le résumé du flux d'abord, l'article complet jamais.
  const excerpt = cleanExcerpt(
    str(entry['summary']) ?? str(entry['rawDescription']) ?? str(entry['contentSnippet']),
  );

  const candidate = {
    id: sourceItemId(normalized),
    source: sourceName,
    title,
    url: link,
    url_normalized: normalized,
    excerpt,
    published_at: toIsoDate(str(entry['isoDate']) ?? str(entry['pubDate']) ?? str(entry['updated'])),
    discovered_at: discoveredAt,
    hash: contentHash(normalized),
  };

  const result = SourceItemSchema.safeParse(candidate);
  return result.success ? result.data : null;
}

/** Récupère puis normalise un flux. Les erreurs remontent à l'appelant, qui les isole. */
export async function collectFeed(
  feed: Feed,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch; discoveredAt?: string } = {},
): Promise<ParsedFeed> {
  const xml = await fetchFeedXml(feed.url, options);
  return parseFeedXml(xml, feed.name, options.discoveredAt ?? new Date().toISOString());
}
