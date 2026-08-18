import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCollection, totals } from '../src/sources/collect.js';
import { SourceStore } from '../src/sources/store.js';
import type { Feed } from '../src/sources/feeds.js';

const fixture = (name: string): string =>
  readFileSync(resolve(import.meta.dirname, 'fixtures', name), 'utf8');

/** fetch mocké : chaque URL rend une fixture, une erreur, ou un statut HTTP. */
function fakeFetch(routes: Record<string, string | Error | number>): typeof fetch {
  return (async (url: string | URL | Request) => {
    const route = routes[String(url)];
    if (route === undefined) throw new Error(`URL non routée : ${String(url)}`);
    if (route instanceof Error) throw route;
    if (typeof route === 'number') return new Response('', { status: route });
    return new Response(route, { status: 200 });
  }) as unknown as typeof fetch;
}

const feed = (name: string, url: string): Feed => ({ name, url, enabled: true });

describe('runCollection — isolation des flux', () => {
  it('un flux en panne n’empêche pas les autres de produire', async () => {
    const store = new SourceStore(':memory:');
    const feeds = [
      feed('OK-RSS', 'https://a.test/feed'),
      feed('Hors ligne', 'https://b.test/feed'),
      feed('OK-Atom', 'https://c.test/feed'),
    ];
    const fetchImpl = fakeFetch({
      'https://a.test/feed': fixture('rss2.xml'),
      'https://b.test/feed': new Error('ENOTFOUND b.test'),
      'https://c.test/feed': fixture('atom.xml'),
    });

    const reports = await runCollection(feeds, store, { fetchImpl });

    expect(reports.map((r) => r.feed)).toEqual(['OK-RSS', 'Hors ligne', 'OK-Atom']);
    expect(reports[0]!.inserted).toBe(2);
    expect(reports[1]!.error).toMatch(/ENOTFOUND/);
    expect(reports[1]!.inserted).toBe(0);
    expect(reports[2]!.inserted).toBe(2);
    expect(store.count()).toBe(4); // les deux flux sains ont bien produit
  });

  it('isole un flux qui sert du HTML au lieu du XML', async () => {
    const store = new SourceStore(':memory:');
    const reports = await runCollection(
      [feed('Déplacé', 'https://a.test/feed'), feed('Sain', 'https://b.test/feed')],
      store,
      { fetchImpl: fakeFetch({
        'https://a.test/feed': fixture('html-instead-of-xml.html'),
        'https://b.test/feed': fixture('rss2.xml'),
      }) },
    );

    expect(reports[0]!.error).toMatch(/HTML reçu au lieu de XML/);
    expect(store.count()).toBe(2);
  });

  it('isole un XML tronqué et un HTTP 503', async () => {
    const store = new SourceStore(':memory:');
    const reports = await runCollection(
      [
        feed('Cassé', 'https://a.test/feed'),
        feed('Indispo', 'https://b.test/feed'),
        feed('Sain', 'https://c.test/feed'),
      ],
      store,
      { fetchImpl: fakeFetch({
        'https://a.test/feed': fixture('broken.xml'),
        'https://b.test/feed': 503,
        'https://c.test/feed': fixture('rss2.xml'),
      }) },
    );

    expect(reports[0]!.error).not.toBeNull();
    expect(reports[1]!.error).toMatch(/HTTP 503/);
    expect(reports[2]!.error).toBeNull();
    expect(totals(reports).failed).toBe(2);
    expect(store.count()).toBe(2);
  });

  it('rapporte les entrées écartées sans les compter comme des erreurs', async () => {
    const store = new SourceStore(':memory:');
    const reports = await runCollection([feed('RSS', 'https://a.test/feed')], store, {
      fetchImpl: fakeFetch({ 'https://a.test/feed': fixture('rss2.xml') }),
    });

    expect(reports[0]).toMatchObject({ read: 3, inserted: 2, duplicates: 0, invalid: 1, error: null });
  });
});

describe('runCollection — persistance entre deux tours', () => {
  it('une seconde collecte ne réinsère rien', async () => {
    const store = new SourceStore(':memory:');
    const feeds = [feed('RSS', 'https://a.test/feed'), feed('Atom', 'https://b.test/feed')];
    const fetchImpl = fakeFetch({
      'https://a.test/feed': fixture('rss2.xml'),
      'https://b.test/feed': fixture('atom.xml'),
    });

    const first = totals(await runCollection(feeds, store, { fetchImpl }));
    expect(first).toMatchObject({ inserted: 4, duplicates: 0 });

    const second = totals(await runCollection(feeds, store, { fetchImpl }));
    expect(second).toMatchObject({ inserted: 0, duplicates: 4 });
    expect(store.count()).toBe(4);
  });
});

describe('totals', () => {
  it('additionne les colonnes et compte les flux en échec', () => {
    expect(
      totals([
        { feed: 'a', read: 10, invalid: 1, inserted: 7, duplicates: 2, error: null },
        { feed: 'b', read: 0, invalid: 0, inserted: 0, duplicates: 0, error: 'boom' },
      ]),
    ).toEqual({ read: 10, invalid: 1, inserted: 7, duplicates: 2, failed: 1 });
  });
});
