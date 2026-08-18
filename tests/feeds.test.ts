import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FEEDS_PATH, enabledFeeds, loadFeeds } from '../src/sources/feeds.js';

function tempConfig(content: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'ce-feeds-')), 'feeds.json');
  writeFileSync(path, content, 'utf8');
  return path;
}

describe('loadFeeds', () => {
  it('charge la configuration réelle du dépôt', () => {
    const feeds = loadFeeds(DEFAULT_FEEDS_PATH);
    expect(feeds.length).toBeGreaterThan(0);
    for (const feed of feeds) expect(() => new URL(feed.url)).not.toThrow();
  });

  it('signale un fichier absent', () => {
    expect(() => loadFeeds('/introuvable/feeds.json')).toThrow(/introuvable/);
  });

  it('signale un JSON illisible', () => {
    expect(() => loadFeeds(tempConfig('{ pas du json'))).toThrow(/JSON invalide/);
  });

  it('refuse une URL malformée plutôt que de collecter à moitié', () => {
    expect(() => loadFeeds(tempConfig('{"feeds":[{"name":"X","url":"pas-une-url"}]}'))).toThrow(/invalide/);
  });

  it('refuse une liste vide', () => {
    expect(() => loadFeeds(tempConfig('{"feeds":[]}'))).toThrow(/invalide/);
  });

  it('active un flux par défaut', () => {
    const feeds = loadFeeds(tempConfig('{"feeds":[{"name":"X","url":"https://x.test/feed"}]}'));
    expect(feeds[0]!.enabled).toBe(true);
  });
});

describe('enabledFeeds', () => {
  it('écarte les flux désactivés sans perdre leur URL du fichier', () => {
    const feeds = loadFeeds(
      tempConfig('{"feeds":[{"name":"A","url":"https://a.test/f","enabled":true},{"name":"B","url":"https://b.test/f","enabled":false}]}'),
    );
    expect(feeds).toHaveLength(2);
    expect(enabledFeeds(feeds).map((f) => f.name)).toEqual(['A']);
  });
});
