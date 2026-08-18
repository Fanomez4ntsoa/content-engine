import { describe, expect, it } from 'vitest';
import { SourceStore } from '../src/sources/store.js';
import { contentHash, normalizeUrl, sourceItemId, type SourceItem } from '../src/sources/source-item.js';

function item(url: string, overrides: Partial<SourceItem> = {}): SourceItem {
  const normalized = normalizeUrl(url);
  return {
    id: sourceItemId(normalized),
    source: 'Exemple',
    title: `Titre de ${normalized}`,
    url,
    url_normalized: normalized,
    excerpt: 'Résumé.',
    published_at: '2026-08-18T13:52:58.000Z',
    discovered_at: '2026-08-18T14:00:00.000Z',
    hash: contentHash(normalized),
    ...overrides,
  };
}

const store = (): SourceStore => new SourceStore(':memory:');

describe('SourceStore — déduplication déléguée à la base', () => {
  it('insère un item neuf', () => {
    const s = store();
    expect(s.insert(item('https://exemple.test/a'))).toBe(true);
    expect(s.count()).toBe(1);
  });

  it('deux fois le même item -> un seul en base', () => {
    const s = store();
    const a = item('https://exemple.test/a');
    expect(s.insert(a)).toBe(true);
    expect(s.insert(a)).toBe(false); // rejeté par la contrainte UNIQUE
    expect(s.count()).toBe(1);
  });

  it('deux items différents -> deux en base', () => {
    const s = store();
    s.insert(item('https://exemple.test/a'));
    s.insert(item('https://exemple.test/b'));
    expect(s.count()).toBe(2);
  });

  it('deux URL de suivi vers le même article -> un seul en base', () => {
    const s = store();
    expect(s.insert(item('https://exemple.test/a?utm_source=rss'))).toBe(true);
    expect(s.insert(item('https://exemple.test/a#commentaires'))).toBe(false);
    expect(s.count()).toBe(1);
  });

  it('un titre réécrit ne recrée pas l’item (le hash porte sur l’URL)', () => {
    const s = store();
    s.insert(item('https://exemple.test/a', { title: 'Titre initial' }));
    expect(s.insert(item('https://exemple.test/a', { title: 'Titre corrigé' }))).toBe(false);
    expect(s.count()).toBe(1);
    expect(s.findByHash(contentHash('https://exemple.test/a'))?.title).toBe('Titre initial');
  });

  it('ne masque PAS une erreur qui n’est pas une violation d’unicité', () => {
    const s = store();
    // `title` NOT NULL : ce n'est pas un doublon, ça doit lever.
    expect(() => s.insert({ ...item('https://exemple.test/a'), title: null as unknown as string })).toThrow();
  });
});

describe('SourceStore — insertMany', () => {
  it('compte nouveaux et doublons', () => {
    const s = store();
    const batch = [item('https://exemple.test/a'), item('https://exemple.test/b')];

    expect(s.insertMany(batch)).toEqual({ inserted: 2, duplicates: 0 });
    expect(s.insertMany(batch)).toEqual({ inserted: 0, duplicates: 2 });
    expect(s.count()).toBe(2);
  });

  it('dédoublonne aussi à l’intérieur d’un même lot', () => {
    const s = store();
    const a = item('https://exemple.test/a');
    expect(s.insertMany([a, a, item('https://exemple.test/b')])).toEqual({ inserted: 2, duplicates: 1 });
  });

  it('accepte un lot vide', () => {
    expect(store().insertMany([])).toEqual({ inserted: 0, duplicates: 0 });
  });
});

describe('SourceStore — lectures', () => {
  it('compte par source', () => {
    const s = store();
    s.insert(item('https://exemple.test/a', { source: 'Frandroid' }));
    s.insert(item('https://exemple.test/b', { source: 'Frandroid' }));
    s.insert(item('https://exemple.test/c', { source: 'Numerama' }));
    expect(s.countBySource()).toEqual([
      { source: 'Frandroid', n: 2 },
      { source: 'Numerama', n: 1 },
    ]);
  });

  it('classe les derniers items par date, en retombant sur discovered_at', () => {
    const s = store();
    s.insert(item('https://exemple.test/vieux', { published_at: '2026-08-01T00:00:00.000Z' }));
    s.insert(item('https://exemple.test/recent', { published_at: '2026-08-18T00:00:00.000Z' }));
    s.insert(item('https://exemple.test/sansdate', { published_at: null, discovered_at: '2026-08-10T00:00:00.000Z' }));

    expect(s.latest(3).map((i) => i.url_normalized)).toEqual([
      'https://exemple.test/recent',
      'https://exemple.test/sansdate',
      'https://exemple.test/vieux',
    ]);
  });
});
