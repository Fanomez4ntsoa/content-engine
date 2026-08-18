import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fetchFeedXml, parseFeedXml } from '../src/sources/rss-collector.js';

const fixture = (name: string): string =>
  readFileSync(resolve(import.meta.dirname, 'fixtures', name), 'utf8');

const DISCOVERED = '2026-08-18T14:00:00.000Z';

describe('parseFeedXml — RSS 2.0', () => {
  it('normalise les entrées exploitables et écarte les autres', async () => {
    const parsed = await parseFeedXml(fixture('rss2.xml'), 'Exemple RSS', DISCOVERED);

    expect(parsed.read).toBe(3);
    expect(parsed.items).toHaveLength(2);
    expect(parsed.invalid).toBe(1); // l'entrée sans link ni guid
  });

  it('produit un SourceItem complet', async () => {
    const { items } = await parseFeedXml(fixture('rss2.xml'), 'Exemple RSS', DISCOVERED);
    const item = items[0]!;

    expect(item.source).toBe('Exemple RSS');
    expect(item.title).toBe('Un smartphone reconditionné à 199 €');
    expect(item.published_at).toBe('2026-08-18T13:52:58.000Z');
    expect(item.discovered_at).toBe(DISCOVERED);
    expect(item.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(item.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("nettoie l'URL de ses paramètres de suivi", async () => {
    const { items } = await parseFeedXml(fixture('rss2.xml'), 'Exemple RSS', DISCOVERED);
    expect(items[0]!.url).toContain('utm_source'); // l'URL d'origine est conservée telle quelle
    expect(items[0]!.url_normalized).toBe('https://exemple.test/mobile/1234_smartphone-reconditionne');
  });

  it("prend la description du flux, JAMAIS l'article complet de content:encoded", async () => {
    const { items } = await parseFeedXml(fixture('rss2.xml'), 'Exemple RSS', DISCOVERED);
    expect(items[0]!.excerpt).toBe('Le constructeur annonce un modèle à petit prix.');
    expect(items[0]!.excerpt).not.toContain('ARTICLE COMPLET');
  });
});

describe('parseFeedXml — Atom', () => {
  it('gère le format Atom aussi bien que RSS 2.0', async () => {
    const parsed = await parseFeedXml(fixture('atom.xml'), 'Exemple Atom', DISCOVERED);

    expect(parsed.read).toBe(2);
    expect(parsed.items).toHaveLength(2);
    expect(parsed.invalid).toBe(0);
  });

  it('lit le lien dans l’attribut href et la date dans updated', async () => {
    const { items } = await parseFeedXml(fixture('atom.xml'), 'Exemple Atom', DISCOVERED);
    const item = items[0]!;

    expect(item.url_normalized).toBe('https://atom.test/tablette/n260553.html');
    expect(item.published_at).toBe('2026-08-18T14:20:00.000Z'); // +02:00 ramené en UTC
    expect(item.excerpt).toBe('Résumé fourni par le flux Atom.');
    expect(item.excerpt).not.toContain('ARTICLE COMPLET');
  });
});

describe('parseFeedXml — résilience', () => {
  it('rejette explicitement du HTML servi à la place du XML', async () => {
    await expect(
      parseFeedXml(fixture('html-instead-of-xml.html'), 'Flux déplacé', DISCOVERED),
    ).rejects.toThrow(/HTML reçu au lieu de XML/);
  });

  it('rejette un XML tronqué', async () => {
    await expect(parseFeedXml(fixture('broken.xml'), 'Flux cassé', DISCOVERED)).rejects.toThrow();
  });

  it('accepte un flux vide sans lever', async () => {
    const empty = '<?xml version="1.0"?><rss version="2.0"><channel><title>Vide</title></channel></rss>';
    const parsed = await parseFeedXml(empty, 'Vide', DISCOVERED);
    expect(parsed).toEqual({ items: [], read: 0, invalid: 0 });
  });

  it('est déterministe : deux passes sur le même XML donnent les mêmes hash', async () => {
    const a = await parseFeedXml(fixture('rss2.xml'), 'Exemple RSS', DISCOVERED);
    const b = await parseFeedXml(fixture('rss2.xml'), 'Exemple RSS', '2026-09-01T00:00:00.000Z');
    expect(a.items.map((i) => i.hash)).toEqual(b.items.map((i) => i.hash));
    expect(a.items[0]!.discovered_at).not.toBe(b.items[0]!.discovered_at);
  });
});

describe('fetchFeedXml', () => {
  it('transmet un User-Agent et renvoie le corps', async () => {
    let seen: RequestInit | undefined;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      seen = init;
      return new Response('<rss/>', { status: 200 });
    }) as unknown as typeof fetch;

    const xml = await fetchFeedXml('https://exemple.test/feed', { fetchImpl });
    expect(xml).toBe('<rss/>');
    expect((seen!.headers as Record<string, string>)['User-Agent']).toMatch(/ContentEngine/);
  });

  it('lève sur une réponse non-2xx', async () => {
    const fetchImpl = (async () => new Response('nope', { status: 503 })) as unknown as typeof fetch;
    await expect(fetchFeedXml('https://exemple.test/feed', { fetchImpl })).rejects.toThrow(/HTTP 503/);
  });

  it('laisse remonter une panne réseau', async () => {
    const fetchImpl = (async () => {
      throw new Error('ENOTFOUND');
    }) as unknown as typeof fetch;
    await expect(fetchFeedXml('https://exemple.test/feed', { fetchImpl })).rejects.toThrow(/ENOTFOUND/);
  });
});
