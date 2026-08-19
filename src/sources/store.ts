import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import type { SourceItem } from './source-item.js';

export const DEFAULT_DB_PATH = resolve(process.cwd(), 'storage/sources.db');

/**
 * Persistance des SourceItem.
 *
 * LA DÉDUPLICATION EST DÉLÉGUÉE À LA BASE — contrainte `UNIQUE` sur `hash`,
 * jamais un `SELECT` préalable suivi d'un `INSERT`. C'est le même raisonnement
 * que `automation_source_id` côté Gateway : sous exécutions concurrentes, un
 * contrôle applicatif laisse passer deux insertions qui ne se voient pas encore.
 * Seule la contrainte arbitre.
 */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS source_items (
    id             TEXT PRIMARY KEY,
    source         TEXT NOT NULL,
    title          TEXT NOT NULL,
    url            TEXT NOT NULL,
    url_normalized TEXT NOT NULL,
    excerpt        TEXT NOT NULL,
    published_at   TEXT,
    discovered_at  TEXT NOT NULL,
    hash           TEXT NOT NULL UNIQUE
  );
  CREATE INDEX IF NOT EXISTS idx_source_items_published_at ON source_items(published_at);
  CREATE INDEX IF NOT EXISTS idx_source_items_source       ON source_items(source);
`;

export interface InsertResult {
  inserted: number;
  duplicates: number;
}

export class SourceStore {
  private readonly db: Database.Database;

  constructor(path: string = DEFAULT_DB_PATH) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    // WAL : la collecte pourra écrire pendant qu'un autre lot lit la base.
    this.db.pragma('journal_mode = WAL');
    this.db.exec(SCHEMA);
  }

  /**
   * Insère un item. `false` = doublon déjà connu.
   *
   * Le code d'erreur est VÉRIFIÉ avant d'être traité comme un doublon : un
   * `catch` nu maquillerait une vraie panne (disque plein, schéma absent) en
   * « déjà vu », et la source serait silencieusement perdue. Même garde-fou que
   * le `$e->getCode() !== '23000'` du contrôleur Laravel.
   */
  insert(item: SourceItem): boolean {
    try {
      this.db
        .prepare(
          `INSERT INTO source_items
             (id, source, title, url, url_normalized, excerpt, published_at, discovered_at, hash)
           VALUES (@id, @source, @title, @url, @url_normalized, @excerpt, @published_at, @discovered_at, @hash)`,
        )
        .run(item);
      return true;
    } catch (cause) {
      if (isUniqueViolation(cause)) return false; // doublon attendu, pas une erreur
      throw cause;
    }
  }

  /** Insère un lot dans UNE transaction : un tour de collecte est tout ou rien. */
  insertMany(items: SourceItem[]): InsertResult {
    const run = this.db.transaction((batch: SourceItem[]): InsertResult => {
      let inserted = 0;
      for (const item of batch) if (this.insert(item)) inserted += 1;
      return { inserted, duplicates: batch.length - inserted };
    });
    return run(items);
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM source_items').get() as { n: number }).n;
  }

  countBySource(): Array<{ source: string; n: number }> {
    return this.db
      .prepare('SELECT source, COUNT(*) AS n FROM source_items GROUP BY source ORDER BY n DESC')
      .all() as Array<{ source: string; n: number }>;
  }

  findById(id: string): SourceItem | undefined {
    return this.db.prepare('SELECT * FROM source_items WHERE id = ?').get(id) as SourceItem | undefined;
  }

  findByHash(hash: string): SourceItem | undefined {
    return this.db.prepare('SELECT * FROM source_items WHERE hash = ?').get(hash) as SourceItem | undefined;
  }

  latest(limit = 5): SourceItem[] {
    return this.db
      .prepare('SELECT * FROM source_items ORDER BY COALESCE(published_at, discovered_at) DESC LIMIT ?')
      .all(limit) as SourceItem[];
  }

  close(): void {
    this.db.close();
  }
}

function isUniqueViolation(cause: unknown): boolean {
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'code' in cause &&
    (cause as { code: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE'
  );
}
