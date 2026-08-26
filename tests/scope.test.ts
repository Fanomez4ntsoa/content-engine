import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { describeOffScope, findOffScope } from '../src/editorial/scope.js';
import { containsTerm, loadScoringConfig, normalizeText, scoreItem, ScoringConfigSchema } from '../src/editorial/scoring.js';
import { assign } from '../src/editorial/assign.js';
import type { Persona } from '../src/editorial/persona.js';
import type { SourceItem } from '../src/sources/source-item.js';

/**
 * Correctif 3 — le périmètre.
 *
 * Les tests tournent sur la VRAIE configuration (`config/scoring.json`). Le
 * calibrage EST le correctif : une liste de marqueurs fictive ne prouverait rien
 * du fichier qui tourne en production.
 */
const CONFIG = loadScoringConfig();

/* ───────────── les cas mesurés dans storage/sources.db ───────────── */

/**
 * LE CAS RÉEL. Relevé tel quel dans la base : l'article qui a produit un post
 * sous Chloé pendant le mini-test. Noter que le TITRE ne porte aucun mot du
 * vocabulaire générique de l'ordinateur — c'est ce qui réfute la règle du titre.
 */
const GALAXY_BOOK = {
  title: 'Test Samsung Galaxy Book6 Edge : un 16 pouces OLED performant mais fermé à toute évolution',
  excerpt:
    'Le Galaxy Book6 Edge est un PC portable fin et léger de chez Samsung. Il se distingue des autres ' +
    'Galaxy Book6 par l’emploi d’un processeur Snapdragon X2 Elite de chez Qualcomm lui offrant des ' +
    'performances de premier ordre tout en conservant tous les atouts du reste de la gamme.',
};

/** Le second laptop de la base, lui aussi retenu par le scoring avant ce correctif. */
const SURFACE_LAPTOP = {
  title: 'À peine sortie, le nouveau laptop de Microsoft porté par le Snapdragon X2 Elite perd déjà 280 euros chez Darty',
  excerpt:
    'Le Microsoft Surface Laptop 8 fait honneur à son appellation de PC portable grâce à sa finesse et ' +
    'à sa légèreté. Darty renforce l’attractivité de ce laptop avec une réduction de presque 300 euros.',
};

/**
 * CONTRE-CAS RÉEL, lui aussi relevé dans la base : un article qui cite un
 * ordinateur portable en passant. Il n'a jamais été question de l'écarter.
 */
const CHARGEUR = {
  title: 'Actualité : Coupon Amazon - Le chargeur Ugreen Nexode Air 100 W et son câble baisse à 37.49 € en cochant une case',
  excerpt:
    'Ce chargeur compact alimente un ordinateur portable, un smartphone et une tablette avec un seul bloc. ' +
    'À ce niveau de remise, l’ensemble devient plus simple à envisager au quotidien.',
};

/** Autre contre-cas réel : « téléphone portable » ne doit JAMAIS être lu comme un ordinateur. */
const TELEPHONE_DE_SECOURS = {
  title: 'Actualité : On pensait que conserver un téléphone de secours était inoffensif…',
  excerpt:
    'Conserver un ancien téléphone portable en guise de secours est une habitude partagée par de nombreux ' +
    'Français, mais le laisser de côté sur une très longue période comporte des risques insoupçonnés.',
};

describe('LE CAS RÉEL — l’article qui a motivé le correctif', () => {
  it('le Galaxy Book6 Edge est écarté', () => {
    const finding = findOffScope(GALAXY_BOOK.title, GALAXY_BOOK.excerpt, CONFIG);
    expect(finding).not.toBeNull();
    expect(finding?.terms).toEqual(['pc portable', 'galaxy book']);
  });

  it('le Surface Laptop est écarté lui aussi', () => {
    expect(findOffScope(SURFACE_LAPTOP.title, SURFACE_LAPTOP.excerpt, CONFIG)).not.toBeNull();
  });

  it('SENTINELLE : sans « galaxy book », le cas réel se sauve tout seul avec « galaxy »', () => {
    // C'est la raison d'être du retrait des marqueurs avant de chercher l'ancre.
    // « Galaxy Book » contient « galaxy », qui est un mot de `domain_terms` : si
    // la gamme nommée n'est pas retirée d'abord, l'article rescape.
    const sansGamme = { ...CONFIG, off_scope_terms: CONFIG.off_scope_terms.filter((t) => t !== 'galaxy book') };
    expect(findOffScope(GALAXY_BOOK.title, GALAXY_BOOK.excerpt, sansGamme)).toBeNull();
  });

  it('« galaxy book » attrape « Galaxy Book6 » — le numéro de modèle est collé au nom', () => {
    const seuleGamme = { ...CONFIG, off_scope_terms: ['galaxy book'] };
    expect(findOffScope('Test Samsung Galaxy Book6 Edge', 'Un 16 pouces OLED.', seuleGamme)).not.toBeNull();
    expect(findOffScope('Test Samsung Galaxy Book5 Pro', 'Un 14 pouces.', seuleGamme)).not.toBeNull();
  });

  it('RÉFUTATION de la règle du titre : le titre du cas réel ne porte AUCUN mot générique d’ordinateur', () => {
    // Le fait brut, lu sur le texte : une exclusion bâtie sur le seul titre et
    // sur le vocabulaire générique proposé au départ n'avait rien à voir.
    const titre = normalizeText(GALAXY_BOOK.title);
    for (const generique of ['ordinateur portable', 'pc portable', 'laptop', 'ultrabook', 'notebook']) {
      expect(containsTerm(titre, generique)).toBe(false);
    }
    // Le marqueur générique qui le désigne est dans l'EXTRAIT.
    expect(containsTerm(normalizeText(GALAXY_BOOK.excerpt), 'pc portable')).toBe(true);
  });

  it('RÉFUTATION bis : le vocabulaire générique SEUL ne suffit pas, où qu’il soit', () => {
    // Même en lisant titre + extrait, « pc portable » retiré, il reste
    // « galaxy » — un mot du domaine — et l'article se sauve. Il faut nommer la
    // gamme pour l'attraper.
    const generiques = { ...CONFIG, off_scope_terms: ['ordinateur portable', 'pc portable', 'laptop'] };
    expect(findOffScope(GALAXY_BOOK.title, GALAXY_BOOK.excerpt, generiques)).toBeNull();
  });
});

describe('LE CONTRE-CAS CRITIQUE — un smartphone qui MENTIONNE un ordinateur', () => {
  it.each([
    ['Ce smartphone est aussi puissant qu’un PC portable', ''],
    ['Le téléphone qui veut remplacer votre ordinateur portable', ''],
    ['DeX : transformez votre Galaxy en ordinateur portable', ''],
    ['Ce mobile rivalise avec un ultrabook', 'Un smartphone taillé pour la bureautique.'],
  ])('garde « %s »', (title, excerpt) => {
    expect(findOffScope(title, excerpt, CONFIG)).toBeNull();
  });

  it('garde le contre-cas RÉEL de la base : un chargeur pour laptop, téléphone et tablette', () => {
    expect(findOffScope(CHARGEUR.title, CHARGEUR.excerpt, CONFIG)).toBeNull();
  });

  it('ne lit JAMAIS « téléphone portable » comme un ordinateur', () => {
    // « portable » seul est un téléphone en français. Il n'est pas — et ne doit
    // jamais devenir — un marqueur d'exclusion.
    expect(findOffScope(TELEPHONE_DE_SECOURS.title, TELEPHONE_DE_SECOURS.excerpt, CONFIG)).toBeNull();
    expect(CONFIG.off_scope_terms).not.toContain('portable');
  });

  it('le marqueur DANS LE TITRE ne suffit pas à écarter', () => {
    // La position ne décide rien : ces deux titres portent « ordinateur
    // portable » en toutes lettres et sont gardés.
    const finding = findOffScope('Le téléphone qui veut remplacer votre ordinateur portable', '', CONFIG);
    expect(finding).toBeNull();
  });
});

describe('les articles smartphone ordinaires ne bougent pas', () => {
  it.each([
    ['Test Google Pixel 11 Pro XL : un excellent smartphone aux ambitions XS', 'Le nouveau flagship de Google.'],
    ['Samsung fixe une date de sortie pour le Galaxy S26 FE', 'On sait déjà tout sur le téléphone.'],
    ['Le Fairphone 6 se répare en dix minutes', 'Un smartphone conçu pour durer.'],
    ['Android 17 limite l’usage de la mémoire RAM', 'Ce qui va changer sur votre smartphone.'],
  ])('garde « %s »', (title, excerpt) => {
    expect(findOffScope(title, excerpt, CONFIG)).toBeNull();
  });

  it('ne touche pas non plus une tablette — elle n’est PAS exclue, délibérément', () => {
    expect(findOffScope('Test Boox Note Air5 C : la liseuse-tablette couleur', 'Une ardoise e-ink sous Android 15.', CONFIG)).toBeNull();
    expect(CONFIG.off_scope_terms).not.toContain('tablette');
  });

  it('ni une enceinte « portable »', () => {
    expect(
      findOffScope('Bon plan – L’enceinte Bluetooth portable Bose Portable Home Speaker', 'Elle passe sous les 250 €.', CONFIG),
    ).toBeNull();
  });
});

describe('un article purement ordinateur est écarté', () => {
  it.each([
    ['Le meilleur ordinateur portable de 2026', 'Notre sélection de PC portables du moment.'],
    ['Framework Laptop 12 : le PC portable modulaire abordable', 'Un an après sa première itération.'],
    ['Bon plan – L’ordinateur Portable Apple MacBook Air 13 pouces', 'Il passe sous les 1800 € chez Amazon.'],
    ['Ce laptop HP avec 16 Go de RAM coûte moins de 600 €', 'Idéal pour travailler, ce PC portable HP OmniBook 3.'],
  ])('écarte « %s »', (title, excerpt) => {
    expect(findOffScope(title, excerpt, CONFIG)).not.toBeNull();
  });
});

describe('LE SENS DE L’ERREUR — en cas de doute, on garde', () => {
  it('un ordinateur qui parle aussi de 5G est GARDÉ : l’ancre est facile à déclencher', () => {
    // Choix assumé. Un faux rejet est une perte sèche ; un faux accepté coûte un
    // post que la validation humaine recale.
    expect(findOffScope('Le PC portable qui embarque la 5G', 'Un ultrabook connecté partout.', CONFIG)).toBeNull();
  });

  it('un seul mot du domaine suffit à sauver l’article', () => {
    expect(findOffScope('Ce laptop se recharge en USB-C', 'Comme un iPhone.', CONFIG)).toBeNull();
  });

  it('une liste vide désactive complètement la règle', () => {
    expect(findOffScope(GALAXY_BOOK.title, GALAXY_BOOK.excerpt, { ...CONFIG, off_scope_terms: [] })).toBeNull();
  });

  it('est déterministe : mêmes entrées, même verdict', () => {
    const verdicts = new Set(
      Array.from({ length: 100 }, () => JSON.stringify(findOffScope(GALAXY_BOOK.title, GALAXY_BOOK.excerpt, CONFIG))),
    );
    expect(verdicts.size).toBe(1);
  });

  it('énonce le motif en clair', () => {
    const finding = findOffScope(GALAXY_BOOK.title, GALAXY_BOOK.excerpt, CONFIG);
    if (finding === null) throw new Error('le cas réel aurait dû être écarté');
    const message = describeOffScope(finding);
    expect(message).toContain('hors périmètre');
    expect(message).toContain('pc portable');
    expect(message).toContain('aucun téléphone nommé');
  });
});

/* ───────────── la règle DANS le scoring (CE-Lot 4a) ───────────── */

const CHLOE: Persona = {
  slug: 'lpdp-premium',
  display_name: 'Chloé',
  editorial_identity: 'Les smartphones haut de gamme.',
  tone: 'enthousiaste',
  preferred_format: 'brève, une question à la fin',
  interests: [
    { term: 'oled', weight: 2 },
    { term: 'snapdragon', weight: 2.5 },
    { term: 'performances', weight: 1.5 },
    { term: 'smartphone', weight: 2 },
  ],
  image_keywords: ['flagship smartphone'],
  frequency: null,
  allowed_groups: [],
  behavior: null,
};

const NOW = new Date('2026-08-22T12:00:00.000Z');

function item(fields: { title: string; excerpt: string }): SourceItem {
  return {
    id: '00000000-0000-5000-8000-000000000001',
    source: 'Les Numériques',
    title: fields.title,
    url: 'https://exemple.test/article',
    url_normalized: 'https://exemple.test/article',
    excerpt: fields.excerpt,
    published_at: '2026-08-22T06:00:00.000Z',
    discovered_at: '2026-08-22T11:00:00.000Z',
    hash: 'a'.repeat(64),
  };
}

describe('le périmètre dans le scoring', () => {
  it('annule le score du Galaxy Book, quel que soit son vocabulaire', () => {
    // Ses centres d'intérêt collent pourtant : OLED, Snapdragon, performances.
    const score = scoreItem(item(GALAXY_BOOK), CHLOE, CONFIG, NOW);
    expect(score.score).toBe(0);
    expect(score.hits).toEqual([]);
    expect(score.off_scope).not.toBeNull();
  });

  it('le distingue de « hors domaine » — l’article EST dans le domaine', () => {
    // Il nomme « Galaxy », qui est bien un mot de `domain_terms`. Confondre les
    // deux motifs ferait lire « ne parle pas de téléphone » sur un article qui
    // en parle beaucoup.
    const score = scoreItem(item(GALAXY_BOOK), CHLOE, CONFIG, NOW);
    expect(score.in_domain).toBe(true);
    expect(score.off_scope).not.toBeNull();
  });

  it('donne un motif de rejet nommé : off_scope', () => {
    expect(assign(item(GALAXY_BOOK), [CHLOE], CONFIG, NOW).reason).toBe('off_scope');
    expect(assign(item(GALAXY_BOOK), [CHLOE], CONFIG, NOW).winner).toBeNull();
  });

  it('le périmètre prime sur la fraîcheur : un vieux laptop reste « off_scope »', () => {
    const vieux = { ...item(GALAXY_BOOK), published_at: '2026-08-01T06:00:00.000Z' };
    expect(assign(vieux, [CHLOE], CONFIG, NOW).reason).toBe('off_scope');
  });

  it('ne change RIEN pour un article smartphone', () => {
    const article = item({
      title: 'Test du smartphone Google Pixel 11 Pro : un écran OLED et un Snapdragon',
      excerpt: 'Des performances de premier ordre pour ce smartphone.',
    });
    const score = scoreItem(article, CHLOE, CONFIG, NOW);
    expect(score.off_scope).toBeNull();
    expect(score.score).toBeGreaterThan(CONFIG.threshold);
  });
});

describe('config/scoring.json — la vraie configuration', () => {
  it('charge et valide', () => {
    expect(CONFIG.off_scope_terms.length).toBeGreaterThan(0);
  });

  it('refuse un marqueur d’un seul caractère', () => {
    expect(ScoringConfigSchema.safeParse({ ...CONFIG, off_scope_terms: ['p'] }).success).toBe(false);
  });

  it('ne contient aucun terme qui désigne aussi un téléphone', () => {
    // Le piège symétrique : un marqueur ambigu écarterait de vrais smartphones.
    for (const piege of ['portable', 'tablette', 'mobile', 'ecran', 'pc']) {
      expect(CONFIG.off_scope_terms).not.toContain(piege);
    }
  });

  it('aucun marqueur d’exclusion n’est aussi un terme du domaine', () => {
    for (const term of CONFIG.off_scope_terms) {
      expect(CONFIG.domain_terms).not.toContain(term);
    }
  });
});

describe('frontière du module — il ne juge que du texte', () => {
  const source = readFileSync('src/editorial/scope.ts', 'utf8');

  it('ne contacte ni le Gateway, ni Ollama, ni la base', () => {
    expect(source).not.toContain('gateway-client');
    expect(source).not.toContain('ollama');
    expect(source).not.toContain('sources/store');
    expect(source).not.toContain('fetch(');
  });

  it('ne lit pas l’horloge : le périmètre ne dépend pas de la date', () => {
    expect(source).not.toContain('Date.now(');
    expect(source).not.toContain('new Date(');
  });
});
