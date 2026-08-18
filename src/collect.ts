/**
 * Collecte réelle des flux configurés.
 *
 *   npm run collect
 *
 * Lit `config/feeds.json`, récupère chaque flux, normalise les entrées en
 * SourceItem et les dépose dans `storage/sources.db`. Les items déjà connus
 * sont rejetés par la contrainte UNIQUE : relancer la commande ne duplique rien.
 *
 * Ce script n'envoie RIEN au Gateway et n'appelle aucun LLM (CE-Lot 2).
 */
import { enabledFeeds, loadFeeds } from './sources/feeds.js';
import { runCollection, totals, type FeedReport } from './sources/collect.js';
import { DEFAULT_DB_PATH, SourceStore } from './sources/store.js';

function pad(value: string | number, width: number): string {
  return String(value).padEnd(width);
}

function padStart(value: string | number, width: number): string {
  return String(value).padStart(width);
}

function printRow(report: FeedReport): void {
  const status = report.error === null ? 'ok' : 'ÉCHEC';
  console.log(
    `  ${pad(report.feed, 18)} ${padStart(report.read, 5)} ${padStart(report.inserted, 8)} ` +
      `${padStart(report.duplicates, 8)} ${padStart(report.invalid, 8)}   ${status}`,
  );
  if (report.error !== null) console.log(`      └─ ${report.error}`);
}

async function main(): Promise<number> {
  const feeds = enabledFeeds(loadFeeds());
  const store = new SourceStore();

  const before = store.count();
  console.log(`Flux actifs : ${feeds.length}  ·  base : ${DEFAULT_DB_PATH}`);
  console.log(`Items en base avant collecte : ${before}`);
  console.log('─'.repeat(72));
  console.log(`  ${pad('Flux', 18)} ${padStart('lus', 5)} ${padStart('nouveaux', 8)} ${padStart('doublons', 8)} ${padStart('écartés', 8)}   état`);

  const reports = await runCollection(feeds, store, { onFeedDone: printRow });

  const t = totals(reports);
  console.log('─'.repeat(72));
  console.log(
    `  ${pad('TOTAL', 18)} ${padStart(t.read, 5)} ${padStart(t.inserted, 8)} ${padStart(t.duplicates, 8)} ${padStart(t.invalid, 8)}` +
      `   ${t.failed} flux en échec`,
  );

  const after = store.count();
  console.log(`\nItems en base après collecte : ${after}  (+${after - before})`);
  for (const row of store.countBySource()) {
    console.log(`  ${pad(row.source, 18)} ${padStart(row.n, 5)}`);
  }

  const latest = store.latest(3);
  if (latest.length > 0) {
    console.log('\nDerniers items collectés :');
    for (const item of latest) {
      console.log(`  · [${item.source}] ${item.title.slice(0, 70)}`);
      console.log(`    ${item.published_at ?? 'date inconnue'} · ${item.url_normalized.slice(0, 80)}`);
    }
  }

  store.close();

  // Un flux en échec n'est pas un échec de la collecte : les autres ont produit.
  // Seule une collecte dont TOUS les flux échouent vaut un code de sortie non nul.
  return t.failed === reports.length && reports.length > 0 ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
