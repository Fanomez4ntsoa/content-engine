import { describe, expect, it, vi } from 'vitest';

import {
  articleBrands,
  detectBrands,
  filterByBrand,
  loadBrandConfig,
  photoBrands,
} from '../src/illustration/brand.js';
import { findIllustration } from '../src/illustration/illustrate.js';
import type { Photo } from '../src/illustration/pexels.js';
import { loadPersonasFile, type Persona } from '../src/editorial/persona.js';
import { loadScoringConfig } from '../src/editorial/scoring.js';

/**
 * Correctif 4 — LA COHÉRENCE DE MARQUE de l'illustration.
 *
 * Ce que ce fichier verrouille :
 *
 *  - le cas réel du grief : un article Pixel ne reçoit JAMAIS la photo d'un
 *    iPhone, quelle que soit la graine ;
 *  - un article qui ne nomme aucune marque n'en affiche aucune ;
 *  - les faux positifs mesurés restent des faux positifs : « Nothing Ahead » et
 *    « Bullet Honore » sont des photographes, « android » un système ;
 *  - le piège « objet » de D.20 n'est PAS rouvert : sur un article Pixel Watch,
 *    le filtre écarte des marques sans jamais aller chercher un téléphone ;
 *  - jamais de photo de marque concurrente faute de mieux — plutôt pas d'image.
 *
 * LES FIXTURES SONT DE VRAIES RÉPONSES PEXELS. Slugs, textes alternatifs et noms
 * de photographes sont recopiés des mesures du 2026-08-26 sur 496 photos, et les
 * titres d'articles viennent de `storage/sources.db`. Une fixture inventée
 * prouverait seulement que le filtre marche sur ce qu'on a imaginé.
 *
 * Aucun réseau : la recherche est mockée de bout en bout.
 */

/* ─────────────────────────── fixtures réelles ─────────────────────────── */

const BRANDS = loadBrandConfig().brands;

function photo(slug: string, alt: string, photographer: string): Photo {
  return {
    url: `https://images.pexels.com/photos/${slug.length}/pexels-photo.jpeg?h=650&w=940`,
    photographer,
    alt,
    page: `https://www.pexels.com/photo/${slug}-${slug.length}/`,
  };
}

/** Un iPhone — la photo du grief. Mesurée dans « modern smartphone ». */
const IPHONE = photo(
  'silver-iphone-6-on-white-table',
  'Overhead view of digital devices on a white table - ideal for tech themes.',
  'cottonbro studio',
);

/** Un Galaxy. Mesuré dans « flagship smartphone » ET « premium smartphone ». */
const GALAXY = photo(
  'a-samsung-galaxy-s22',
  'Close-up image of Samsung Galaxy S22 with its box in an outdoor setting.',
  'DEBRAJ  ROY',
);

/** LA seule photo de Pixel identifiable de tout Pexels (mesuré : 1 sur 72). */
const PIXEL = photo(
  'google-pixel-9-smartphone-and-box-on-display',
  'Close-up of Google Pixel 9 smartphone with the original packaging box, showcasing sleek design.',
  'Richard L',
);

/** Anonyme — et son slug porte « android », qui n'est PAS une marque. */
const ANONYME = photo(
  'black-android-smartphone',
  'Close-up of a smartphone displaying various app icons in a low-light setting.',
  'freemockups.org',
);

/** Anonyme, photographiée par « Nothing Ahead » — le faux positif mesuré. */
const ANONYME_NOTHING = photo(
  'modern-mobile-phone-with-optical-lens-against-blurred-background',
  'Zoom optical lens attached to camera of modern smartphone against blurred background.',
  'Nothing Ahead',
);

/** Anonyme, photographiée par « Bullet Honore » — l'autre faux positif mesuré. */
const ANONYME_HONORE = photo(
  'young-professionals-working-in-modern-office',
  'Two young professionals using laptops and smartphones in a modern office setting.',
  'Bullet Honore',
);

/* Titres réels de `storage/sources.db`. */
const T_PIXEL = 'Test du Google Pixel 11 Pro en vidéo : pourquoi sa fiche technique déçoit mais son usage séduit';
const T_PIXEL_WATCH = 'Test Google Pixel Watch 5 : la montre ultime sous Android se perfectionne encore';
const T_GALAXY = 'Actualité : Samsung cache des fonctionnalités photo indispensables dans le Galaxy S26';
const T_SANS_MARQUE =
  'Réseaux sociaux et mineurs : la loi est castrée, mais les smartphones sont désormais interdits au lycée';

const { personas, imageFallbackKeywords: FALLBACK } = loadPersonasFile();
const PREMIUM = personas.find((p) => p.slug === 'lpdp-premium') as Persona;

function request(articleTitle: string, seed = 'article-1') {
  return { persona: PREMIUM, fallbackKeywords: FALLBACK, seed, articleTitle, brands: BRANDS };
}

/* ─────────────── 1. lire la marque, des deux côtés ─────────────── */

describe('detectBrands — la même table lit un titre français et un slug anglais', () => {
  it('lit la marque d’un titre d’article', () => {
    expect(articleBrands(T_PIXEL, BRANDS)).toEqual(['google']);
    expect(articleBrands(T_GALAXY, BRANDS)).toEqual(['samsung']);
  });

  it('un titre sans marque n’est PAS une erreur — c’est le cas ordinaire', () => {
    // Mesuré : 9 des 17 candidats retenus d'une journée réelle ne nomment
    // aucune marque.
    expect(articleBrands(T_SANS_MARQUE, BRANDS)).toEqual([]);
  });

  it('LE TITRE SEUL, jamais l’extrait — le cas réel qui tranche', () => {
    // Mesuré sur les 444 articles de la base : lire l'extrait ajouterait des
    // marques à 8 articles, et celui-ci est décisif. L'extrait d'un comparatif
    // cite les concurrents en passant ; les lire ferait AUTORISER une photo
    // d'Oppo sur un article Pixel, c'est-à-dire le défaut qu'on corrige,
    // réintroduit par la porte de derrière. Même décision qu'en D.19.
    const titre = 'Actualité : Le test du smartphone Google Pixel 11 Pro a rejoint notre comparatif';
    const extrait = 'Face au Oppo Find X10, le Pixel 11 Pro se défend bien sur la photo de nuit.';

    expect(articleBrands(titre, BRANDS)).toEqual(['google']);
    expect(articleBrands(`${titre} ${extrait}`, BRANDS)).toEqual(['google', 'oppo']);
  });

  it('lit la marque dans le SLUG, là où elle se trouve vraiment', () => {
    // Mesuré sur 496 photos : « iphone » apparaît 48 fois dans le slug contre 2
    // dans l'alt, parce que le slug est le titre d'origine du contributeur.
    expect(photoBrands(IPHONE, BRANDS)).toEqual(['apple']);
    expect(IPHONE.alt.toLowerCase()).not.toContain('iphone');
  });

  it('lit aussi la marque dans l’alt quand elle y est', () => {
    expect(photoBrands(GALAXY, BRANDS)).toEqual(['samsung']);
  });
});

/* ─────────────── 2. LES FAUX POSITIFS, mesurés ─────────────── */

describe('faux positifs — ce que le filtre ne doit PAS prendre pour une marque', () => {
  it('« Nothing Ahead » est un PHOTOGRAPHE, pas Nothing Phone', () => {
    expect(photoBrands(ANONYME_NOTHING, BRANDS)).toEqual([]);
  });

  it('« Bullet Honore » est un PHOTOGRAPHE, pas Honor', () => {
    // Deux garde-fous se cumulent ici : le nom du photographe n'est jamais lu,
    // et « Honore » ne satisferait de toute façon pas la frontière de mot.
    expect(photoBrands(ANONYME_HONORE, BRANDS)).toEqual([]);
    expect(detectBrands('Bullet Honore', BRANDS)).toEqual([]);
  });

  it('« android » est un SYSTÈME, pas une marque', () => {
    // Mesuré : 19 photos du corpus le portent dans leur slug. L'inscrire
    // écarterait 19 photos parfaitement anonymes sans rien gagner.
    expect(photoBrands(ANONYME, BRANDS)).toEqual([]);
    expect(ANONYME.page).toContain('android');
  });

  it('une photo anonyme légitime n’est jamais écartée', () => {
    for (const p of [ANONYME, ANONYME_NOTHING, ANONYME_HONORE]) {
      expect(filterByBrand([p], ['google'], BRANDS)).toEqual([p]);
      expect(filterByBrand([p], [], BRANDS)).toEqual([p]);
    }
  });

  it('« moto » seul n’est pas Motorola — en français c’est un deux-roues', () => {
    expect(detectBrands('Une moto électrique connectée au smartphone', BRANDS)).toEqual([]);
    expect(detectBrands('Le Motorola Edge 60 baisse de prix', BRANDS)).toEqual(['motorola']);
  });
});

/* ─────────────── 3. le filtre lui-même ─────────────── */

describe('filterByBrand — on écarte les mauvaises marques, on ne cherche pas la bonne', () => {
  const MELANGE = [IPHONE, ANONYME, GALAXY, PIXEL, ANONYME_NOTHING];

  it('article Pixel : les iPhone et les Galaxy tombent, l’anonyme et le Pixel restent', () => {
    expect(filterByBrand(MELANGE, ['google'], BRANDS)).toEqual([ANONYME, PIXEL, ANONYME_NOTHING]);
  });

  it('article sans marque : TOUTES les marques tombent', () => {
    expect(filterByBrand(MELANGE, [], BRANDS)).toEqual([ANONYME, ANONYME_NOTHING]);
  });

  it('l’ordre de Pexels est préservé — le filtre retire, il ne reclasse pas', () => {
    const kept = filterByBrand(MELANGE, ['google'], BRANDS);
    expect(kept).toEqual(MELANGE.filter((p) => kept.includes(p)));
  });
});

/* ─────────────── 4. LE CAS RÉEL DU GRIEF ─────────────── */

describe('le grief : un article Pixel ne reçoit jamais une photo d’iPhone', () => {
  it('quelle que soit la graine, l’iPhone n’est jamais choisi', async () => {
    // Une seule graine ne prouverait rien : `pick()` aurait pu tomber ailleurs
    // par chance. On balaie deux cents articles.
    const search = vi.fn(async (_q: string): Promise<Photo[]> => [IPHONE, GALAXY, ANONYME, PIXEL]);

    const chosen = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const outcome = await findIllustration(request(T_PIXEL, `article-${i}`), { search });
      expect(outcome.kind).toBe('found');
      if (outcome.kind === 'found') chosen.add(outcome.image.url);
    }

    expect(chosen.has(IPHONE.url)).toBe(false);
    expect(chosen.has(GALAXY.url)).toBe(false);
    expect([...chosen].every((u) => u === ANONYME.url || u === PIXEL.url)).toBe(true);
  });

  it('sans le filtre, l’iPhone SERAIT choisi — le test dit ce qu’il corrige', async () => {
    // La preuve que le cas n'est pas hypothétique : avec le même mélange et un
    // titre qui nomme Apple, la photo d'iPhone devient légitime et sort.
    const search = vi.fn(async (_q: string): Promise<Photo[]> => [IPHONE, GALAXY, ANONYME, PIXEL]);
    const seeds = Array.from({ length: 200 }, (_, i) => `article-${i}`);

    const outcomes = await Promise.all(
      seeds.map((s) => findIllustration(request('Test de l’iPhone 17 Pro : notre verdict', s), { search })),
    );
    const urls = new Set(outcomes.flatMap((o) => (o.kind === 'found' ? [o.image.url] : [])));

    expect(urls.has(IPHONE.url)).toBe(true);
    expect(urls.has(GALAXY.url)).toBe(false);
  });

  it('annonce combien de photos ont été écartées, et pour quelle marque', async () => {
    const search = vi.fn(async (_q: string): Promise<Photo[]> => [IPHONE, GALAXY, ANONYME]);
    const outcome = await findIllustration(request(T_PIXEL), { search });

    expect(outcome.kind).toBe('found');
    if (outcome.kind === 'found') {
      expect(outcome.brands).toEqual(['google']);
      expect(outcome.rejected).toBe(2);
    }
  });
});

/* ─────────────── 5. LE PIÈGE « OBJET » DE D.20 ─────────────── */

describe('D.20 n’est pas rouvert : on écarte des marques, on ne cherche pas un produit', () => {
  it('un article « Pixel Watch » ne déclenche AUCUNE recherche de téléphone', async () => {
    const search = vi.fn(async (_q: string): Promise<Photo[]> => [ANONYME]);
    await findIllustration(request(T_PIXEL_WATCH), { search });

    // La requête reste le mot-clé de la persona, mot pour mot. Le filtre ne sait
    // qu'ÔTER : il n'ajoute aucune recherche, donc il ne peut pas inventer un
    // objet — c'est structurellement ce qui le distingue du Galaxy Book de D.20.
    expect(search.mock.calls.map((c) => c[0])).toEqual([PREMIUM.image_keywords[0]]);
    expect(search.mock.calls.flat().join(' ')).not.toMatch(/pixel|watch|montre/i);
  });

  it('et il écarte quand même les marques concurrentes', async () => {
    const search = vi.fn(async (_q: string): Promise<Photo[]> => [IPHONE, ANONYME]);
    const outcome = await findIllustration(request(T_PIXEL_WATCH), { search });

    expect(outcome.kind).toBe('found');
    if (outcome.kind === 'found') expect(outcome.image.url).toBe(ANONYME.url);
  });
});

/* ─────────────── 6. LE REPLI ─────────────── */

describe('repli — jamais une marque concurrente faute de mieux', () => {
  it('élargit d’abord au mot-clé générique', async () => {
    // La première requête ne rend que des marques concurrentes : vidée par le
    // filtre, elle est traitée comme un flux vide, et le repli générique — celui
    // qui existait déjà — sert d'élargissement.
    const search = vi.fn(async (query: string): Promise<Photo[]> =>
      query === PREMIUM.image_keywords[0] ? [IPHONE, GALAXY] : [ANONYME],
    );

    const outcome = await findIllustration(request(T_PIXEL), { search });

    expect(search.mock.calls.map((c) => c[0])).toEqual([PREMIUM.image_keywords[0], FALLBACK[0]]);
    expect(outcome.kind).toBe('found');
    if (outcome.kind === 'found') {
      expect(outcome.image.url).toBe(ANONYME.url);
      expect(outcome.fallback).toBe(true);
    }
  });

  it('si RIEN ne survit nulle part : pas d’image — jamais la mauvaise marque', async () => {
    const search = vi.fn(async (_q: string): Promise<Photo[]> => [IPHONE, GALAXY]);

    const outcome = await findIllustration(request(T_PIXEL), { search });

    expect(outcome.kind).toBe('none');
    if (outcome.kind === 'none') {
      expect(outcome.reason).toBe('no_result');
      // Le journal doit DIRE que c'est le filtre qui a vidé la page, sinon on
      // croirait Pexels à court de photos de smartphones.
      expect(outcome.detail).toContain('cohérence de marque');
      expect(outcome.detail).toContain('google');
    }
  });

  it('un post sans photo reste un post — l’absence d’image ne lève jamais', async () => {
    const search = vi.fn(async (_q: string): Promise<Photo[]> => [IPHONE]);
    await expect(findIllustration(request(T_PIXEL), { search })).resolves.toMatchObject({ kind: 'none' });
  });
});

/* ─────────────── 7. déterminisme, et pureté du payload ─────────────── */

describe('déterminisme et frontières', () => {
  it('même article, mêmes résultats → même photo', async () => {
    const search = vi.fn(async (_q: string): Promise<Photo[]> => [IPHONE, ANONYME, PIXEL, ANONYME_NOTHING]);

    const a = await findIllustration(request(T_PIXEL, 'uuid-stable'), { search });
    const b = await findIllustration(request(T_PIXEL, 'uuid-stable'), { search });

    expect(a).toEqual(b);
  });

  it('les métadonnées de marque ne franchissent PAS la frontière du payload', async () => {
    // `alt` et `page` servent à décider, jamais à publier : le contrat §8bis.1
    // n'admet que l'URL et le photographe.
    const search = vi.fn(async (_q: string): Promise<Photo[]> => [ANONYME]);
    const outcome = await findIllustration(request(T_PIXEL), { search });

    expect(outcome.kind).toBe('found');
    if (outcome.kind === 'found') {
      expect(Object.keys(outcome.image).sort()).toEqual(['photographer', 'url']);
    }
  });
});

/* ─────────────── 8. sentinelles de configuration ─────────────── */

describe('sentinelles — ce qui ne doit pas dériver', () => {
  it('la table des marques sert aux DEUX côtés, et c’est la même', () => {
    // Le cœur du fichier de configuration. Si un jour deux tables coexistaient,
    // ce test tomberait — c'est exactement l'impasse de D.11 qu'il surveille.
    for (const [brand, tokens] of Object.entries(BRANDS)) {
      for (const token of tokens) {
        expect(detectBrands(`Le nouveau ${token} arrive en France`, BRANDS)).toContain(brand);
        expect(photoBrands(photo(token.replace(/ /g, '-'), '', 'X'), BRANDS)).toContain(brand);
      }
    }
  });

  it('« android » n’est jamais réintroduit comme marque', () => {
    // Sentinelle mesurée : 19 photos anonymes du corpus le portent.
    expect(Object.values(BRANDS).flat()).not.toContain('android');
  });

  it('`domain_terms` n’est PAS recyclé en table de marques', () => {
    // Tentation naturelle, et ce serait faux : `domain_terms` répond à « cet
    // article parle-t-il de téléphones ? » (D.11), pas à « de quelle marque ? ».
    // Il porte « smartphone », « 5g », « forfait », « android » — aucun n'est
    // une marque.
    const domain = new Set(loadScoringConfig().domain_terms);
    const brandTokens = new Set(Object.values(BRANDS).flat());
    expect([...brandTokens].some((t) => !domain.has(t))).toBe(true);
    expect([...domain].some((t) => !brandTokens.has(t))).toBe(true);
    for (const t of ['smartphone', 'android', '5g', 'forfait', 'mobile']) {
      expect(brandTokens.has(t)).toBe(false);
    }
  });
});
