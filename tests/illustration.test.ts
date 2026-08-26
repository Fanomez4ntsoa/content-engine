import { describe, expect, it, vi } from 'vitest';

import { PexelsClient, PexelsError, type Illustration, type Photo } from '../src/illustration/pexels.js';
import { loadBrandConfig } from '../src/illustration/brand.js';
import { findIllustration, pick } from '../src/illustration/illustrate.js';
import { loadPexelsConfig, type PexelsConfig } from '../src/config.js';
import { loadPersonasFile, type Persona } from '../src/editorial/persona.js';
import { toPersonaProfile } from '../src/pipeline/profile.js';
import { assemblePublication } from '../src/pipeline/publication.js';
import { runPipeline } from '../src/pipeline/run.js';
import { ImageSchema, PEXELS_IMAGE_HOST, PostPayloadSchema } from '../src/contract.js';
import type { PipelineConfig } from '../src/pipeline/settings.js';
import type { ScoringConfig } from '../src/editorial/scoring.js';
import { loadTopicConfig } from '../src/editorial/topic.js';
import type { SourceItem } from '../src/sources/source-item.js';
import type { Draft } from '../src/generation/draft.js';

/**
 * Visuel Lot 3b — l'illustration Pexels (contrat §8bis).
 *
 * Ce que ce fichier verrouille, et pourquoi chaque point compte :
 *
 *  - l'URL envoyée est TOUJOURS sur `images.pexels.com`, jamais celle de
 *    l'article source. C'est la règle absolue du lot (§8bis.0) : reproduire
 *    l'image d'un éditeur de presse est le risque de contrefaçon qui avait fait
 *    fermer `media`. Le Gateway refuse tout autre hôte — mais EN SILENCE
 *    (§8bis.3), donc le seul endroit où une URL d'article se ferait remarquer
 *    est notre propre schéma ;
 *  - le crédit photographe accompagne toujours l'image. La licence Pexels
 *    l'exige, et le Gateway répondrait 422 sur l'un sans l'autre ;
 *  - AUCUN post n'est bloqué faute de photo. API muette, quota épuisé, clé
 *    morte, zéro résultat : le payload part sans `image`, et il est valide.
 *
 * Aucun réseau : `fetch` est mocké de bout en bout. Le vrai Pexels n'est exercé
 * que par une exécution réelle du pipeline.
 */

/* ─────────────────────────── fixtures ─────────────────────────── */

/**
 * La VRAIE table des marques, lue du dépôt — pas une copie de test.
 *
 * Correctif 4 : un doublon de fixture divergerait du fichier livré, et les tests
 * verrouilleraient alors un vocabulaire que le pipeline n'utilise pas.
 */
const BRANDS = loadBrandConfig().brands;

/** Un titre qui ne nomme aucune marque — le cas ordinaire (9 candidats sur 17). */
const SANS_MARQUE = 'Les smartphones désormais interdits au lycée';

const PEXELS: PexelsConfig = {
  baseUrl: 'https://api.pexels.com',
  apiKey: 'cle-de-test',
  timeoutMs: 1000,
  perPage: 15,
};

/** Une photo telle que l'API la rend réellement — query string comprise. */
function photo(id: number, photographer: string) {
  return {
    id,
    width: 5472,
    height: 3648,
    url: `https://www.pexels.com/photo/${id}/`,
    photographer,
    photographer_url: 'https://www.pexels.com/@quelquun',
    avg_color: '#C4C9CC',
    src: {
      original: `https://images.pexels.com/photos/${id}/pexels-photo-${id}.jpeg`,
      large2x: `https://images.pexels.com/photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&dpr=2&h=650&w=940`,
      large: `https://images.pexels.com/photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&h=650&w=940`,
      tiny: `https://images.pexels.com/photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&dpr=1&fit=crop&h=200&w=280`,
    },
    alt: 'Un téléphone posé sur une table en bois.',
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const PREMIUM: Persona = {
  slug: 'lpdp-premium',
  display_name: 'Chloé',
  editorial_identity: 'Les smartphones haut de gamme.',
  tone: 'enthousiaste',
  preferred_format: 'brève',
  interests: [{ term: 'flagship', weight: 2.5 }, { term: 'smartphone', weight: 1.25 }],
  image_keywords: ['flagship smartphone'],
  frequency: null,
  allowed_groups: [],
  behavior: null,
};

const REPARATION: Persona = {
  ...PREMIUM,
  slug: 'lpdp-reparation',
  display_name: 'Mehdi',
  editorial_identity: 'Réparer plutôt que jeter.',
  interests: [{ term: 'reparation', weight: 2.5 }, { term: 'smartphone', weight: 1 }],
  image_keywords: ['smartphone repair'],
};

const FALLBACK = ['smartphone'];

const CONFIG: PipelineConfig = {
  generation_cap: 2,
  max_generation_attempts: 4,
  max_per_persona: 2,
  privacy: 'public',
  source_license: 'quote',
};

const SCORING: ScoringConfig = {
  title_weight: 3,
  excerpt_weight: 1,
  half_point: 4,
  fresh_hours: 24,
  max_age_hours: 96,
  undated_freshness: 0.5,
  threshold: 0.4,
  domain_terms: ['smartphone', 'telephone'],
  off_scope_terms: [],
};

const TOPICS = loadTopicConfig();
const NOW = new Date('2026-08-26T12:00:00.000Z');

let counter = 0;
function item(fields: Partial<SourceItem> = {}): SourceItem {
  counter += 1;
  return {
    id: `00000000-0000-5000-8000-${String(counter).padStart(12, '0')}`,
    source: 'Frandroid',
    title: 'Un flagship de plus chez Xiaomi',
    url: `https://frandroid.test/article-${counter}`,
    url_normalized: `https://frandroid.test/article-${counter}`,
    excerpt: 'Un smartphone de plus.',
    published_at: '2026-08-26T06:00:00.000Z',
    discovered_at: '2026-08-26T11:00:00.000Z',
    hash: 'a'.repeat(64),
    ...fields,
  };
}

const DRAFT: Draft = {
  content_type: 'news',
  title: 'Titre reformulé',
  body: 'Un corps de publication court et reformulé.',
  question: 'Et vous, qu’en pensez-vous ?',
  confidence: 0.8,
  source_url: 'https://frandroid.test/article-1',
  source_item_id: '00000000-0000-5000-8000-000000000001',
  source_name: 'Frandroid',
  persona: 'lpdp-premium',
  model: 'qwen2.5:7b',
  generated_at: '2026-08-26T12:00:00.000Z',
};

const SUCCESS = {
  kind: 'draft' as const,
  draft: DRAFT,
  attempts: 1,
  prompt: 'prompt de test',
  durationMs: 1200,
  evalCount: 200,
};

/* ─────────────────────── 1. le client Pexels ─────────────────────── */

describe('PexelsClient — le transport', () => {
  it('rend une image : URL du CDN Pexels et nom du photographe', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ photos: [photo(47261, 'MOHI SYED')] }));
    const client = new PexelsClient(PEXELS, { fetchImpl });

    const photos = await client.search('flagship smartphone');

    expect(photos).toHaveLength(1);
    expect(new URL(photos[0]!.url).hostname).toBe(PEXELS_IMAGE_HOST);
    expect(photos[0]!.photographer).toBe('MOHI SYED');
  });

  it('envoie la variante `large`, query string comprise — pas l’originale', async () => {
    // L'originale mesure 5472 × 3648 : plusieurs mégaoctets que le Gateway
    // téléchargerait pour rien, et qu'il peut refuser sur son plafond de taille.
    const fetchImpl = vi.fn(async () => jsonResponse({ photos: [photo(47261, 'MOHI SYED')] }));
    const photos = await new PexelsClient(PEXELS, { fetchImpl }).search('smartphone');

    expect(photos[0]!.url).toContain('w=940');
    expect(photos[0]!.url).not.toBe('https://images.pexels.com/photos/47261/pexels-photo-47261.jpeg');
  });

  it('passe la clé en en-tête `Authorization`, JAMAIS dans l’URL', async () => {
    // Une URL finit dans les journaux, l'historique du shell et les messages
    // d'erreur (CLAUDE.md C.5).
    const fetchImpl = vi.fn(async () => jsonResponse({ photos: [] }));
    await new PexelsClient(PEXELS, { fetchImpl }).search('smartphone');

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain(PEXELS.apiKey);
    expect((init.headers as Record<string, string>)['Authorization']).toBe(PEXELS.apiKey);
  });

  it('écarte une photo dont l’hôte n’est pas le CDN Pexels', async () => {
    // Le filet du jour où l'API changerait d'hôte sans prévenir. Laisser passer
    // produirait une image que le Gateway jette EN SILENCE.
    const intruse = photo(1, 'Quelqu’un');
    intruse.src.large = 'https://cdn.frandroid.test/photo.jpg';
    const fetchImpl = vi.fn(async () => jsonResponse({ photos: [intruse, photo(2, 'Autre')] }));

    const photos = await new PexelsClient(PEXELS, { fetchImpl }).search('smartphone');

    expect(photos).toHaveLength(1);
    expect(photos[0]!.photographer).toBe('Autre');
  });

  it('écarte une photo sans crédit : la licence Pexels l’exige', async () => {
    const anonyme = photo(1, '   ');
    const fetchImpl = vi.fn(async () => jsonResponse({ photos: [anonyme] }));

    expect(await new PexelsClient(PEXELS, { fetchImpl }).search('smartphone')).toEqual([]);
  });

  it('lève `unauthorized` sur 401 — la clé, pas la requête', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'nope' }, 401));
    await expect(new PexelsClient(PEXELS, { fetchImpl }).search('smartphone')).rejects.toMatchObject({
      code: 'unauthorized',
    });
  });

  it('lève `rate_limited` sur 429 — le quota, pas la requête', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 429));
    await expect(new PexelsClient(PEXELS, { fetchImpl }).search('smartphone')).rejects.toMatchObject({
      code: 'rate_limited',
    });
  });

  it('lève `network_error` quand Pexels ne répond pas', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    await expect(new PexelsClient(PEXELS, { fetchImpl }).search('smartphone')).rejects.toBeInstanceOf(PexelsError);
  });
});

/* ─────────────── 2. les mots-clés par persona, et le repli ─────────────── */

describe('findIllustration — mots-clés de la persona, puis repli', () => {
  // Le paramètre est nommé même quand il ne sert pas : c'est lui qui donne à
  // `vi.fn` la signature `(query: string) => …`, donc l'accès aux requêtes émises.
  const found = async (_query: string): Promise<Photo[]> => [
    {
      url: 'https://images.pexels.com/photos/1/x.jpeg',
      photographer: 'X',
      alt: 'A modern smartphone on a wooden table',
      page: 'https://www.pexels.com/photo/modern-smartphone-on-wooden-table-1/',
    },
  ];
  const empty = async (_query: string): Promise<Photo[]> => [];

  it('chaque persona cherche avec SES mots-clés', async () => {
    const search = vi.fn(found);

    await findIllustration({ persona: PREMIUM, fallbackKeywords: FALLBACK, seed: 'a', articleTitle: SANS_MARQUE, brands: BRANDS }, { search });
    await findIllustration({ persona: REPARATION, fallbackKeywords: FALLBACK, seed: 'a', articleTitle: SANS_MARQUE, brands: BRANDS }, { search });

    expect(search.mock.calls.map((c) => c[0])).toEqual(['flagship smartphone', 'smartphone repair']);
  });

  it('n’utilise QUE les mots-clés déclarés — jamais `interests`', async () => {
    // `interests` est un instrument de MESURE : « reparabilite » ne décrit
    // aucune photo. Les deux listes ne doivent jamais se confondre.
    const search = vi.fn(found);
    await findIllustration({ persona: REPARATION, fallbackKeywords: FALLBACK, seed: 'a', articleTitle: SANS_MARQUE, brands: BRANDS }, { search });

    const query = search.mock.calls[0]![0];
    expect(REPARATION.image_keywords).toContain(query);
    expect(REPARATION.interests.map((i) => i.term)).not.toContain(query);
  });

  it('replie sur le générique quand la persona ne rend aucune photo', async () => {
    const search = vi.fn(async (query: string) => (query === 'smartphone' ? found(query) : empty(query)));

    const outcome = await findIllustration(
      { persona: PREMIUM, fallbackKeywords: FALLBACK, seed: 'a', articleTitle: SANS_MARQUE, brands: BRANDS },
      { search },
    );

    expect(search.mock.calls.map((c) => c[0])).toEqual(['flagship smartphone', 'smartphone']);
    expect(outcome.kind).toBe('found');
    if (outcome.kind === 'found') expect(outcome.fallback).toBe(true);
  });

  it('pas de photo non plus au repli → pas d’illustration, sans lever', async () => {
    const search = vi.fn(empty);

    const outcome = await findIllustration(
      { persona: PREMIUM, fallbackKeywords: FALLBACK, seed: 'a', articleTitle: SANS_MARQUE, brands: BRANDS },
      { search },
    );

    expect(outcome).toMatchObject({ kind: 'none', reason: 'no_result' });
  });

  it('une persona sans mot-clé passe directement au générique', async () => {
    // `image_keywords: []` se lit « générique seulement » — un choix explicite.
    const search = vi.fn(found);
    await findIllustration(
      { persona: { ...PREMIUM, image_keywords: [] }, fallbackKeywords: FALLBACK, seed: 'a', articleTitle: SANS_MARQUE, brands: BRANDS },
      { search },
    );

    expect(search.mock.calls.map((c) => c[0])).toEqual(['smartphone']);
  });

  it('une panne de Pexels ne déclenche PAS le repli : la panne n’est pas dans la requête', async () => {
    const search = vi.fn(async (_query: string): Promise<Photo[]> => {
      throw new PexelsError('rate_limited', 'quota épuisé', 429);
    });

    const outcome = await findIllustration(
      { persona: PREMIUM, fallbackKeywords: FALLBACK, seed: 'a', articleTitle: SANS_MARQUE, brands: BRANDS },
      { search },
    );

    expect(search).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ kind: 'none', reason: 'unavailable' });
  });

  it('ne réémet pas la même requête quand le générique tombe sur les mêmes mots', async () => {
    const search = vi.fn(empty);
    await findIllustration(
      { persona: { ...PREMIUM, image_keywords: ['smartphone'] }, fallbackKeywords: ['smartphone'], seed: 'a', articleTitle: SANS_MARQUE, brands: BRANDS },
      { search },
    );

    expect(search).toHaveBeenCalledTimes(1);
  });

  it('NE LÈVE JAMAIS, même sur une erreur qui n’est pas une PexelsError', async () => {
    const search = vi.fn(async (_query: string): Promise<Photo[]> => {
      throw new TypeError('quelque chose d’inattendu');
    });

    await expect(
      findIllustration({ persona: PREMIUM, fallbackKeywords: FALLBACK, seed: 'a', articleTitle: SANS_MARQUE, brands: BRANDS }, { search }),
    ).resolves.toMatchObject({ kind: 'none' });
  });
});

describe('pick — la variété, dérivée et non tirée au sort', () => {
  it('rend le même élément pour la même graine', () => {
    expect(pick([1, 2, 3, 4, 5], 'article-x')).toBe(pick([1, 2, 3, 4, 5], 'article-x'));
  });

  it('répartit des graines différentes sur plusieurs éléments', () => {
    // Sans variété, les cinq posts d'une journée porteraient la même photo : on
    // aurait cassé la monotonie du texte pour installer celle de l'image.
    const photos = Array.from({ length: 15 }, (_, i) => i);
    const seeds = Array.from({ length: 40 }, (_, i) => `00000000-0000-5000-8000-${String(i).padStart(12, '0')}`);
    const distinct = new Set(seeds.map((seed) => pick(photos, seed)));
    expect(distinct.size).toBeGreaterThan(5);
  });

  it('rend null sur une liste vide', () => {
    expect(pick([], 'peu importe')).toBeNull();
  });
});

/* ─────────────── 3. le payload : avec image, et sans ─────────────── */

describe('assemblePublication — l’image dans le payload', () => {
  const image: Illustration = {
    url: 'https://images.pexels.com/photos/47261/pexels-photo-47261.jpeg?auto=compress&h=650&w=940',
    photographer: 'MOHI SYED',
  };

  it('joint l’URL Pexels ET le photographe', () => {
    const publication = assemblePublication({
      item: item(),
      persona: PREMIUM,
      score: 0.8,
      draft: DRAFT,
      config: CONFIG,
      image,
    });

    expect(publication.payload.image).toEqual({ url: image.url, photographer: 'MOHI SYED' });
    expect(PostPayloadSchema.safeParse(publication.payload).success).toBe(true);
  });

  it('l’URL envoyée n’est JAMAIS celle de l’article source', () => {
    // La règle absolue du lot (§8bis.0). L'image de l'article appartient à son
    // éditeur ; celle-ci sort d'une banque libre de droits.
    const source = item();
    const publication = assemblePublication({
      item: source,
      persona: PREMIUM,
      score: 0.8,
      draft: DRAFT,
      config: CONFIG,
      image,
    });

    expect(new URL(publication.payload.image!.url).hostname).toBe(PEXELS_IMAGE_HOST);
    expect(publication.payload.image!.url).not.toContain(new URL(source.url).hostname);
    // La source, elle, reste bien celle de l'article (contrat §8).
    expect(publication.payload.source?.url).toBe(source.url);
  });

  it('sans image, le payload est valide et ne porte pas le champ', () => {
    const publication = assemblePublication({
      item: item(),
      persona: PREMIUM,
      score: 0.8,
      draft: DRAFT,
      config: CONFIG,
      image: null,
    });

    expect('image' in publication.payload).toBe(false);
    expect(PostPayloadSchema.safeParse(publication.payload).success).toBe(true);
    expect(publication.rawBody).toBe(JSON.stringify(publication.payload));
  });

  it('l’image ne fuit pas dans le corps publié : elle est structurée, pas rédigée', () => {
    const publication = assemblePublication({
      item: item(),
      persona: PREMIUM,
      score: 0.8,
      draft: DRAFT,
      config: CONFIG,
      image,
    });

    expect(publication.body).not.toContain('pexels');
    expect(publication.body).not.toContain('MOHI SYED');
  });
});

describe('ImageSchema — les bornes du Gateway, tenues ici', () => {
  const ok = { url: 'https://images.pexels.com/photos/1/x.jpeg', photographer: 'X' };

  it('accepte une URL du CDN avec sa query string', () => {
    expect(
      ImageSchema.safeParse({ ...ok, url: `${ok.url}?auto=compress&cs=tinysrgb&h=650&w=940` }).success,
    ).toBe(true);
  });

  it('refuse un autre hôte — y compris un sous-domaine de pexels.com', () => {
    for (const url of [
      'https://cdn.frandroid.test/photo.jpg',
      'https://www.pexels.com/photos/1/x.jpeg',
      'https://evil.images.pexels.com/photos/1/x.jpeg',
    ]) {
      expect(ImageSchema.safeParse({ ...ok, url }).success).toBe(false);
    }
  });

  it('refuse `https://images.pexels.com@evil.tld` — l’hôte RÉEL est evil.tld', () => {
    // Un `startsWith` sur la chaîne se ferait berner ; `new URL()` non.
    expect(ImageSchema.safeParse({ ...ok, url: 'https://images.pexels.com@evil.tld/x.jpg' }).success).toBe(false);
  });

  it('refuse http:// et tout autre schéma', () => {
    expect(ImageSchema.safeParse({ ...ok, url: 'http://images.pexels.com/photos/1/x.jpeg' }).success).toBe(false);
  });

  it('exige le crédit photographe : les deux champs sont solidaires', () => {
    expect(ImageSchema.safeParse({ url: ok.url }).success).toBe(false);
    expect(ImageSchema.safeParse({ ...ok, photographer: '' }).success).toBe(false);
    expect(ImageSchema.safeParse({ photographer: 'X' }).success).toBe(false);
  });
});

/* ─────────────── 4. l’intégration au pipeline ─────────────── */

describe('runPipeline — l’illustration, jamais bloquante', () => {
  const deps = (extra: Record<string, unknown>) => ({
    loadItems: () => [item()],
    generate: async () => SUCCESS,
    now: () => NOW,
    ...extra,
  });

  it('joint l’image trouvée au payload', async () => {
    const result = await runPipeline([PREMIUM], ['Phrases courtes.'], SCORING, TOPICS, CONFIG, deps({
      illustrate: async () => ({
        kind: 'found' as const,
        image: { url: 'https://images.pexels.com/photos/1/x.jpeg', photographer: 'X' },
        query: 'flagship smartphone',
        fallback: false,
      }),
    }));

    expect(result.publications).toHaveLength(1);
    expect(result.publications[0]!.payload.image).toEqual({
      url: 'https://images.pexels.com/photos/1/x.jpeg',
      photographer: 'X',
    });
  });

  it('publie quand même quand aucune image n’est trouvée', async () => {
    const result = await runPipeline([PREMIUM], ['Phrases courtes.'], SCORING, TOPICS, CONFIG, deps({
      illustrate: async () => ({ kind: 'none' as const, reason: 'unavailable' as const, detail: 'quota' }),
    }));

    expect(result.publications).toHaveLength(1);
    expect('image' in result.publications[0]!.payload).toBe(false);
  });

  it('publie quand même sans dépendance d’illustration du tout (pas de clé Pexels)', async () => {
    const result = await runPipeline([PREMIUM], ['Phrases courtes.'], SCORING, TOPICS, CONFIG, deps({}));

    expect(result.publications).toHaveLength(1);
    expect('image' in result.publications[0]!.payload).toBe(false);
  });

  it('ne cherche PAS d’image pour un draft rejeté : le quota Pexels n’est pas dépensé pour rien', async () => {
    const illustrate = vi.fn(async () => ({ kind: 'none' as const, reason: 'no_result' as const, detail: '' }));
    await runPipeline([PREMIUM], ['Phrases courtes.'], SCORING, TOPICS, CONFIG, deps({
      generate: async () => ({
        kind: 'rejected' as const,
        reason: 'verbatim' as const,
        message: 'reprise littérale',
        attempts: 2,
        rawResponses: [],
      }),
      illustrate,
    }));

    expect(illustrate).not.toHaveBeenCalled();
  });

  it('journalise ce qui a été envoyé — un 201 ne prouverait rien (§8bis.3)', async () => {
    const events: string[] = [];
    await runPipeline([PREMIUM], ['Phrases courtes.'], SCORING, TOPICS, CONFIG, deps({
      illustrate: async () => ({
        kind: 'found' as const,
        image: { url: 'https://images.pexels.com/photos/1/x.jpeg', photographer: 'X' },
        query: 'flagship smartphone',
        fallback: false,
      }),
      onEvent: (event: { kind: string }) => events.push(event.kind),
    }));

    expect(events).toContain('illustration');
  });
});

/* ─────────────── 5. la vraie configuration ─────────────── */

describe('config/personas.json — les mots-clés d’image réels', () => {
  const file = loadPersonasFile();

  it('chaque persona déclare le champ, et un repli commun existe', () => {
    for (const persona of file.personas) {
      expect(Array.isArray(persona.image_keywords)).toBe(true);
    }
    expect(file.imageFallbackKeywords.length).toBeGreaterThan(0);
  });

  it('les mots-clés sont en anglais et nomment le mobile — c’est une mesure, pas un goût', () => {
    // Mesuré sur l'API réelle le 2026-08-26 : « réparation téléphone » rend
    // 1507 résultats et un panorama des toits de Nice en tête, « smartphone
    // repair » 8000 tous sur des téléphones. Et le nom de l'objet ancre la
    // recherche : « repair shop » seul rend un GARAGE AUTOMOBILE (même leçon
    // qu'en D.11 et D.20).
    const ancres = ['smartphone', 'phone'];
    for (const keywords of [...file.personas.map((p) => p.image_keywords), file.imageFallbackKeywords]) {
      for (const keyword of keywords) {
        expect(keyword).toMatch(/^[\x20-\x7E]+$/); // pas d'accent : pas de français
        expect(ancres.some((ancre) => keyword.toLowerCase().includes(ancre))).toBe(true);
      }
    }
  });

  it('ne recopie aucun terme de `interests` : mesurer n’est pas chercher une photo', () => {
    for (const persona of file.personas) {
      const termes = new Set(persona.interests.map((i) => i.term));
      for (const keyword of persona.image_keywords) {
        expect(termes.has(keyword)).toBe(false);
      }
    }
  });

  it('les mots-clés d’image ne partent PAS au modèle — D.13, dans l’autre sens', () => {
    // `toPersonaProfile()` ne transmet ni `interests` ni `image_keywords` : ce
    // qui sert à chercher une photo ne décrit pas un sujet de rédaction.
    const profile = toPersonaProfile(file.personas[0]!, ['Phrases courtes.']);
    const serialise = JSON.stringify(profile);
    for (const keyword of file.personas[0]!.image_keywords) {
      expect(serialise).not.toContain(keyword);
    }
  });
});

describe('loadPexelsConfig — la clé vit dans le .env, jamais dans le dépôt', () => {
  it('rend null sans clé : les posts partiront sans image, ce n’est pas une erreur', () => {
    expect(loadPexelsConfig({})).toBeNull();
    expect(loadPexelsConfig({ PEXELS_API_KEY: '   ' })).toBeNull();
  });

  it('lit la clé et les défauts', () => {
    const config = loadPexelsConfig({ PEXELS_API_KEY: 'abc' });
    expect(config).toMatchObject({ apiKey: 'abc', baseUrl: 'https://api.pexels.com' });
  });

  it('refuse un réglage numérique absurde plutôt que de le corriger en silence', () => {
    expect(() => loadPexelsConfig({ PEXELS_API_KEY: 'abc', PEXELS_TIMEOUT_MS: '-1' })).toThrow(/PEXELS_TIMEOUT_MS/);
  });
});
