import { collectFeed } from './rss-collector.js';
import type { Feed } from './feeds.js';
import type { SourceStore } from './store.js';

export interface FeedReport {
  feed: string;
  /** Entrées présentes dans le flux. */
  read: number;
  /** Entrées écartées (titre ou URL inexploitable). */
  invalid: number;
  inserted: number;
  duplicates: number;
  /** Message d'échec du flux, `null` s'il a été traité. */
  error: string | null;
}

export interface CollectOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  discoveredAt?: string;
  /** Appelé dès qu'un flux est terminé — permet d'afficher au fil de l'eau. */
  onFeedDone?: (report: FeedReport) => void;
}

/**
 * Collecte tous les flux, un par un.
 *
 * CHAQUE FLUX EST ISOLÉ : un site hors ligne, en timeout, servant du HTML ou un
 * XML cassé produit un rapport en erreur et le tour continue. Un tour de
 * collecte ne doit jamais tomber en entier parce qu'une source est indisponible
 * — c'est la situation NORMALE d'un agrégateur, pas un cas exceptionnel.
 */
export async function runCollection(
  feeds: Feed[],
  store: SourceStore,
  options: CollectOptions = {},
): Promise<FeedReport[]> {
  const reports: FeedReport[] = [];

  for (const feed of feeds) {
    let report: FeedReport;
    try {
      const parsed = await collectFeed(feed, options);
      const { inserted, duplicates } = store.insertMany(parsed.items);
      report = {
        feed: feed.name,
        read: parsed.read,
        invalid: parsed.invalid,
        inserted,
        duplicates,
        error: null,
      };
    } catch (cause) {
      report = {
        feed: feed.name,
        read: 0,
        invalid: 0,
        inserted: 0,
        duplicates: 0,
        error: cause instanceof Error ? cause.message : String(cause),
      };
    }

    reports.push(report);
    options.onFeedDone?.(report);
  }

  return reports;
}

export function totals(reports: FeedReport[]): Omit<FeedReport, 'feed' | 'error'> & { failed: number } {
  return {
    read: sum(reports, (r) => r.read),
    invalid: sum(reports, (r) => r.invalid),
    inserted: sum(reports, (r) => r.inserted),
    duplicates: sum(reports, (r) => r.duplicates),
    failed: reports.filter((r) => r.error !== null).length,
  };
}

function sum(reports: FeedReport[], pick: (r: FeedReport) => number): number {
  return reports.reduce((total, report) => total + pick(report), 0);
}
