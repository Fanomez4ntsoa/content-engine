import { describe, expect, it } from 'vitest';
import {
  cleanExcerpt,
  contentHash,
  EXCERPT_MAX_LENGTH,
  normalizeUrl,
  SourceItemSchema,
  sourceItemId,
  toIsoDate,
} from '../src/sources/source-item.js';

describe('normalizeUrl', () => {
  it('retire les paramètres de suivi', () => {
    expect(normalizeUrl('https://exemple.test/a?utm_source=rss&utm_medium=feed')).toBe(
      'https://exemple.test/a',
    );
    expect(normalizeUrl('https://exemple.test/a?fbclid=xyz&gclid=abc')).toBe('https://exemple.test/a');
  });

  it('conserve les paramètres significatifs et les trie', () => {
    expect(normalizeUrl('https://exemple.test/a?page=2&id=7')).toBe(
      'https://exemple.test/a?id=7&page=2',
    );
  });

  it('retire le fragment et le slash final', () => {
    expect(normalizeUrl('https://exemple.test/a/#commentaires')).toBe('https://exemple.test/a');
  });

  it("normalise la casse de l'hôte, jamais celle du chemin", () => {
    expect(normalizeUrl('https://EXEMPLE.test/Article-Majuscules')).toBe(
      'https://exemple.test/Article-Majuscules',
    );
  });

  it('ne fusionne pas www. et le domaine nu (hôtes distincts)', () => {
    expect(normalizeUrl('https://www.exemple.test/a')).not.toBe(normalizeUrl('https://exemple.test/a'));
  });

  it('lève sur une URL illisible', () => {
    expect(() => normalizeUrl('/article-relatif')).toThrow();
  });
});

describe('contentHash', () => {
  it('est déterministe : même entrée -> même hash', () => {
    expect(contentHash('https://exemple.test/a')).toBe(contentHash('https://exemple.test/a'));
  });

  it('produit un SHA-256 hexadécimal', () => {
    expect(contentHash('https://exemple.test/a')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('diffère pour deux URL différentes', () => {
    expect(contentHash('https://exemple.test/a')).not.toBe(contentHash('https://exemple.test/b'));
  });

  it('rend identiques deux liens de suivi vers le même article', () => {
    const a = normalizeUrl('https://exemple.test/article?utm_source=rss');
    const b = normalizeUrl('https://exemple.test/article#partage');
    expect(contentHash(a)).toBe(contentHash(b));
  });
});

describe('sourceItemId', () => {
  it('est un UUID v5 stable pour une URL donnée', () => {
    const id = sourceItemId('https://exemple.test/a');
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(sourceItemId('https://exemple.test/a')).toBe(id);
  });

  it("n'entre pas en collision avec la clé d'idempotence du Gateway", async () => {
    // Les deux dérivent du même namespace : le préfixe `source:` sépare les usages.
    const { idempotencyKeyForBody } = await import('../src/idempotency.js');
    expect(sourceItemId('https://exemple.test/a')).not.toBe(
      idempotencyKeyForBody('https://exemple.test/a'),
    );
  });
});

describe('cleanExcerpt', () => {
  it('retire le balisage et replie les blancs', () => {
    expect(cleanExcerpt('<p>Bonjour   <b>le</b>\n monde</p>')).toBe('Bonjour le monde');
  });

  it('décode les entités courantes', () => {
    expect(cleanExcerpt('Prix &lt; 200 &amp; garantie')).toBe('Prix < 200 & garantie');
  });

  it('tronque au-delà de la limite, sans jamais stocker un article entier', () => {
    const long = 'mot '.repeat(400);
    const out = cleanExcerpt(long);
    expect(out.length).toBeLessThanOrEqual(EXCERPT_MAX_LENGTH);
    expect(out.endsWith('…')).toBe(true);
  });

  it('accepte une entrée absente', () => {
    expect(cleanExcerpt(undefined)).toBe('');
  });
});

describe('toIsoDate', () => {
  it('convertit une date RSS (RFC 822) en ISO UTC', () => {
    expect(toIsoDate('Tue, 18 Aug 2026 13:52:58 +0000')).toBe('2026-08-18T13:52:58.000Z');
  });

  it('convertit une date Atom avec offset', () => {
    expect(toIsoDate('2026-08-18T16:20:00+02:00')).toBe('2026-08-18T14:20:00.000Z');
  });

  it('renvoie null sur une date absente ou illisible', () => {
    expect(toIsoDate(undefined)).toBeNull();
    expect(toIsoDate('pas une date')).toBeNull();
  });
});

describe('SourceItemSchema', () => {
  const valid = {
    id: sourceItemId('https://exemple.test/a'),
    source: 'Exemple',
    title: 'Titre',
    url: 'https://exemple.test/a',
    url_normalized: 'https://exemple.test/a',
    excerpt: 'Résumé.',
    published_at: '2026-08-18T13:52:58.000Z',
    discovered_at: '2026-08-18T14:00:00.000Z',
    hash: contentHash('https://exemple.test/a'),
  };

  it('accepte un item complet', () => {
    expect(SourceItemSchema.safeParse(valid).success).toBe(true);
  });

  it('accepte published_at à null (flux sans date)', () => {
    expect(SourceItemSchema.safeParse({ ...valid, published_at: null }).success).toBe(true);
  });

  it('refuse un titre vide, une URL invalide, un hash mal formé', () => {
    expect(SourceItemSchema.safeParse({ ...valid, title: '' }).success).toBe(false);
    expect(SourceItemSchema.safeParse({ ...valid, url: 'pas-une-url' }).success).toBe(false);
    expect(SourceItemSchema.safeParse({ ...valid, hash: 'court' }).success).toBe(false);
  });

  it('refuse un champ hors format (strict)', () => {
    expect(SourceItemSchema.safeParse({ ...valid, contenu_complet: 'non' }).success).toBe(false);
  });
});
