/**
 * Correctif 4 — LA COHÉRENCE DE MARQUE, sur les cas réels.
 *
 *   npm run brand:demo
 *
 * Ce que fait ce script, et rien d'autre : il lit la VRAIE base en lecture
 * seule, retient les candidats du jour comme le ferait `npm run score`,
 * interroge le VRAI Pexels avec les mots-clés réellement configurés, et montre
 * pour chacun la photo qui serait partie AVANT le correctif et celle qui part
 * APRÈS.
 *
 * ⚠️ Il ne contacte NI Ollama NI le Gateway, ne génère aucun texte, n'écrit pas
 * une ligne en base et ne dépose rien. C'est la même frontière que les trois
 * correctifs précédents (CLAUDE.md D.4) : une démonstration prouve une règle,
 * elle ne publie pas.
 *
 * Sans `PEXELS_API_KEY`, il se rabat sur les fixtures mesurées et le dit — la
 * démonstration du grief tient sans réseau, seul le repassage de la base
 * demande l'API.
 */
import { loadDotEnv, loadPexelsConfig } from './config.js';
import { loadPersonasFile } from './editorial/persona.js';
import { loadScoringConfig } from './editorial/scoring.js';
import { sortItems } from './editorial/assign.js';
import { DEFAULT_DB_PATH, SourceStore } from './sources/store.js';
import { PexelsClient, type Photo } from './illustration/pexels.js';
import { articleBrands, filterByBrand, loadBrandConfig, photoBrands } from './illustration/brand.js';
import { pick } from './illustration/illustrate.js';

function rule(label = ''): void {
  const line = '─'.repeat(92);
  console.log(label ? `${label} ${line.slice(label.length + 1)}` : line);
}

/** Le slug lisible d'une page Pexels — c'est là que se lit la marque. */
function slug(photo: Photo): string {
  return photo.page.replace('https://www.pexels.com/photo/', '').replace(/-\d+\/$/, '').replace(/\/$/, '');
}

/* ─── Les fixtures du grief : de vraies photos, mesurées le 2026-08-26 ─── */

function fixture(s: string, alt: string, photographer: string): Photo {
  return {
    url: `https://images.pexels.com/photos/${s.length}/pexels-photo.jpeg?h=650&w=940`,
    photographer,
    alt,
    page: `https://www.pexels.com/photo/${s}/`,
  };
}

const GRIEF: Photo[] = [
  fixture(
    'silver-iphone-6-on-white-table',
    'Overhead view of digital devices on a white table - ideal for tech themes.',
    'cottonbro studio',
  ),
  fixture(
    'a-samsung-galaxy-s22',
    'Close-up image of Samsung Galaxy S22 with its box in an outdoor setting.',
    'DEBRAJ  ROY',
  ),
  fixture(
    'black-android-smartphone',
    'Close-up of a smartphone displaying various app icons in a low-light setting.',
    'freemockups.org',
  ),
  fixture(
    'modern-mobile-phone-with-optical-lens-against-blurred-background',
    'Zoom optical lens attached to camera of modern smartphone against blurred background.',
    'Nothing Ahead',
  ),
];

async function main(): Promise<number> {
  loadDotEnv();
  const brands = loadBrandConfig().brands;
  const { personas, imageFallbackKeywords } = loadPersonasFile();
  const scoring = loadScoringConfig();

  console.log('\nCorrectif 4 — cohérence de marque de l’illustration');
  console.log('Aucun LLM, aucun Gateway, aucune écriture : ce script mesure, il ne publie rien.\n');

  /* ─────────── 1. le grief, sans réseau ─────────── */

  rule('LE GRIEF, SUR DE VRAIES PHOTOS PEXELS');
  const cas = [
    // La graine est l'`id` de l'article dans le pipeline réel ; ici deux graines
    // choisies pour montrer les deux cas — celle qui tombait sur l'iPhone, et
    // celle qui tombait sur le Galaxy.
    { titre: 'Test du Google Pixel 11 Pro en vidéo : pourquoi sa fiche technique déçoit', seed: 'article-pixel' },
    {
      titre: 'Réseaux sociaux et mineurs : les smartphones désormais interdits au lycée',
      seed: 'demo-sans-marque',
    },
  ];

  for (const { titre, seed } of cas) {
    const wanted = articleBrands(titre, brands);
    const survivors = filterByBrand(GRIEF, wanted, brands);
    const avant = pick(GRIEF, seed);
    const apres = pick(survivors, seed);

    console.log(`\n  « ${titre.slice(0, 76)} »`);
    console.log(`    marque du titre : ${wanted.length > 0 ? wanted.join(', ') : '— aucune (cas ordinaire)'}`);
    for (const p of GRIEF) {
      const b = photoBrands(p, brands);
      const kept = survivors.includes(p);
      console.log(`      ${kept ? '✓' : '✗'} ${slug(p).padEnd(64)} ${b.length > 0 ? `[${b.join(',')}]` : '[anonyme]'}`);
    }
    console.log(`    AVANT le correctif → ${avant === null ? '—' : slug(avant)}`);
    console.log(`    APRÈS le correctif → ${apres === null ? '— pas d’image' : slug(apres)}`);
  }

  /* ─────────── 2. repassage de la vraie base contre le vrai Pexels ─────────── */

  console.log('');
  rule('REPASSAGE DE LA BASE — vrais candidats, vraies réponses Pexels');

  const pexelsConfig = loadPexelsConfig();
  if (pexelsConfig === null) {
    console.log('\n  PEXELS_API_KEY absente du .env — repassage impossible, le grief ci-dessus suffit.\n');
    return 0;
  }

  const store = new SourceStore(DEFAULT_DB_PATH);
  const items = store.latest(Number.MAX_SAFE_INTEGER);
  const report = sortItems(items, personas, scoring, new Date());
  const retenus = report.assignments
    .filter((a) => a.winner !== null)
    .sort((a, b) => b.best.score - a.best.score);

  console.log(`\n  ${items.length} articles en base · ${retenus.length} candidats retenus\n`);

  const search = new PexelsClient(pexelsConfig).search;
  const cache = new Map<string, Photo[]>();
  let evitees = 0;
  let inchangees = 0;

  for (const a of retenus) {
    const persona = a.winner as NonNullable<typeof a.winner>;
    // Le même mot-clé que le pipeline choisirait, dérivé de la même graine.
    const query = pick(persona.image_keywords, a.item.id) ?? imageFallbackKeywords[0] ?? 'smartphone';
    if (!cache.has(query)) {
      try {
        cache.set(query, await search(query));
      } catch (cause) {
        console.log(`  ⚠  « ${query} » : ${(cause as Error).message}`);
        cache.set(query, []);
      }
    }
    const photos = cache.get(query) as Photo[];
    if (photos.length === 0) continue;

    const wanted = articleBrands(a.item.title, brands);
    const survivors = filterByBrand(photos, wanted, brands);
    const avant = pick(photos, a.item.id);
    const apres = pick(survivors, a.item.id);

    const avantBrands = avant === null ? [] : photoBrands(avant, brands);
    const mauvaise = avantBrands.some((b) => !wanted.includes(b));
    if (mauvaise) evitees += 1;
    else inchangees += 1;

    console.log(`  ${mauvaise ? '⚠ ' : '  '}${a.item.title.slice(0, 68)}`);
    console.log(
      `     ${persona.slug.padEnd(16)} titre → ${wanted.length > 0 ? wanted.join(',') : 'aucune marque'}` +
        `   ·   « ${query} » : ${survivors.length}/${photos.length} photos gardées`,
    );
    if (mauvaise) {
      console.log(`     AVANT : ${slug(avant as Photo)}  [${avantBrands.join(',')}]  ← incohérent`);
      console.log(`     APRÈS : ${apres === null ? '— pas d’image' : slug(apres)}`);
    }
  }

  console.log('');
  rule('BILAN');
  console.log(`\n  ${evitees} illustration(s) de marque incohérente évitée(s) sur ${evitees + inchangees} candidat(s).`);
  console.log(`  ${inchangees} candidat(s) déjà cohérent(s) — le filtre n’y change rien.\n`);
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
