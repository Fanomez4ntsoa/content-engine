import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  dedupeByTopic,
  describeCollision,
  loadTopicConfig,
  sameTopic,
  sharedKeywords,
  topicKeywords,
  TopicConfigSchema,
  type TopicSubject,
} from '../src/editorial/topic.js';
import { runPipeline } from '../src/pipeline/run.js';
import type { Persona } from '../src/editorial/persona.js';
import type { ScoringConfig } from '../src/editorial/scoring.js';
import type { PipelineConfig } from '../src/pipeline/settings.js';
import type { SourceItem } from '../src/sources/source-item.js';
import type { PersonaProfile } from '../src/generation/persona.js';
import type { GenerationOutcome } from '../src/generation/generator.js';
import type { Draft } from '../src/generation/draft.js';

/**
 * Correctif 2 — déduplication par sujet.
 *
 * Les tests tournent sur la VRAIE configuration (`config/topics.json`), pas sur
 * un jeu de laboratoire. C'est délibéré : le calibrage EST le correctif, et un
 * seuil vérifié sur des mots vides fictifs ne prouverait rien du fichier qui
 * tourne en production.
 */
const TOPICS = loadTopicConfig();

/* ───────────────────── les deux cas mesurés ───────────────────── */

/**
 * LE CAS RÉEL. Deux posts sortis le même jour sous la même persona pendant le
 * mini-test, tous deux sur le Pixel 11 Pro, à deux URL différentes — donc
 * invisibles pour la déduplication par URL du CE-Lot 2 (CLAUDE.md D.6).
 */
const PIXEL_XL = 'Google Pixel 11 Pro XL : plus abouti et plus cher, mais…';
const PIXEL_COMPARATIF = 'Google Pixel 11 Pro intégré à notre comparatif de 257 smartphones';

/**
 * LE CONTRE-CAS. Deux titres qui se ressemblent en surface — même marque, même
 * gamme — mais un téléphone et une montre. Les écarter serait une PERTE, et
 * c'est l'erreur que ce module doit refuser de commettre.
 */
const PIXEL_PHONE = 'Google Pixel 11 : ce que change le nouveau capteur';
const PIXEL_WATCH = 'Google Pixel Watch : l’autonomie enfin corrigée';

const subject = (title: string, score: number): TopicSubject => ({ title, score });

describe('mots-clés d’un titre', () => {
  it('retire les mots grammaticaux et garde les marqueurs de produit', () => {
    expect(topicKeywords(PIXEL_XL, TOPICS)).toEqual(['google', 'pixel', '11', 'pro', 'xl', 'abouti', 'cher']);
  });

  it('retire le vocabulaire de rubrique — il décrit la forme, pas le sujet', () => {
    // « comparatif », « notre », « de » et « smartphones » tombent : aucun ne dit
    // de quel produit on parle.
    expect(topicKeywords(PIXEL_COMPARATIF, TOPICS)).toEqual(['google', 'pixel', '11', 'pro', 'integre', '257']);
  });

  it('replie accents et casse, et dédoublonne', () => {
    expect(topicKeywords('Réparabilité : la réparabilité en 2026', TOPICS)).toEqual(['reparabilite', '2026']);
  });

  it('jette les lettres isolées (débris d’élision) mais garde les chiffres isolés', () => {
    // « l'iPhone » donne « l iphone » : le « l » est du bruit. Le « 8 » de
    // « Galaxy Z Fold 8 », lui, est exactement le marqueur qu'on cherche.
    expect(topicKeywords("L'iPhone d'Apple", TOPICS)).toEqual(['iphone', 'apple']);
    expect(topicKeywords('Galaxy Z Fold 8', TOPICS)).toEqual(['galaxy', 'fold', '8']);
  });
});

describe('le seuil — le cœur du correctif', () => {
  it('LE CAS RÉEL : deux articles sur le Pixel 11 Pro sont le même sujet', () => {
    const a = topicKeywords(PIXEL_XL, TOPICS);
    const b = topicKeywords(PIXEL_COMPARATIF, TOPICS);

    expect(sharedKeywords(a, b)).toEqual(['google', 'pixel', '11', 'pro']);
    expect(sameTopic(a, b, TOPICS)).toBe(true);
  });

  it('LE CONTRE-CAS : le Pixel téléphone et la Pixel Watch ne le sont PAS', () => {
    const a = topicKeywords(PIXEL_PHONE, TOPICS);
    const b = topicKeywords(PIXEL_WATCH, TOPICS);

    // Marque + gamme, et rien de plus : c'est une FAMILLE de produits, pas un
    // produit. Deux mots communs ne peuvent donc pas suffire.
    expect(sharedKeywords(a, b)).toEqual(['google', 'pixel']);
    expect(sameTopic(a, b, TOPICS)).toBe(false);
  });

  it('SENTINELLE : 3 est la plus petite valeur qui sépare les deux cas mesurés', () => {
    // Ce test est le verrou du calibrage. Descendre le seuil à 2 ferait passer
    // la montre pour le téléphone ; monter à 5 laisserait filer le doublon réel.
    const reel = sharedKeywords(topicKeywords(PIXEL_XL, TOPICS), topicKeywords(PIXEL_COMPARATIF, TOPICS)).length;
    const contre = sharedKeywords(topicKeywords(PIXEL_PHONE, TOPICS), topicKeywords(PIXEL_WATCH, TOPICS)).length;

    expect(contre).toBe(2);
    expect(reel).toBe(4);
    expect(TOPICS.min_shared_keywords).toBeGreaterThan(contre);
    expect(TOPICS.min_shared_keywords).toBeLessThanOrEqual(reel);
  });

  it('le vocabulaire de rubrique ne fabrique pas de faux doublons', () => {
    // Sans les mots vides de rubrique, ces deux titres partageraient « test »,
    // « samsung », « galaxy », « avis » et « complet » — cinq mots pour deux
    // téléphones différents.
    const a = topicKeywords('Test du Samsung Galaxy S26 Ultra : notre avis complet', TOPICS);
    const b = topicKeywords('Test du Samsung Galaxy Z Fold 8 : notre avis complet', TOPICS);

    expect(sharedKeywords(a, b)).toEqual(['samsung', 'galaxy']);
    expect(sameTopic(a, b, TOPICS)).toBe(false);
  });

  it('deux sujets franchement différents ne se rencontrent jamais', () => {
    const fairphone = topicKeywords('Le Fairphone 6 se répare en dix minutes', TOPICS);
    const iphone = topicKeywords('iPhone 17 Pro : Apple revoit le châssis', TOPICS);

    expect(sharedKeywords(fairphone, iphone)).toEqual([]);
    expect(sameTopic(fairphone, iphone, TOPICS)).toBe(false);
  });
});

describe('dedupeByTopic — l’arbitrage', () => {
  it('LE CAS RÉEL : un seul des deux Pixel est gardé, et c’est le mieux scoré', () => {
    const result = dedupeByTopic([subject(PIXEL_XL, 0.62), subject(PIXEL_COMPARATIF, 0.81)], [], TOPICS);

    expect(result.kept.map((c) => c.title)).toEqual([PIXEL_COMPARATIF]);
    expect(result.dropped).toHaveLength(1);
    expect(result.dropped[0]?.candidate.title).toBe(PIXEL_XL);
    expect(result.dropped[0]?.collision.against).toBe(PIXEL_COMPARATIF);
    expect(result.dropped[0]?.collision.origin).toBe('batch');
    expect(result.dropped[0]?.collision.shared).toEqual(['google', 'pixel', '11', 'pro']);
  });

  it('LE CONTRE-CAS : le téléphone et la montre passent tous les deux', () => {
    const result = dedupeByTopic([subject(PIXEL_PHONE, 0.7), subject(PIXEL_WATCH, 0.6)], [], TOPICS);

    expect(result.kept.map((c) => c.title)).toEqual([PIXEL_PHONE, PIXEL_WATCH]);
    expect(result.dropped).toEqual([]);
  });

  it('laisse passer des sujets clairement distincts', () => {
    const titles = [
      'Le Fairphone 6 se répare en dix minutes',
      'iPhone 17 Pro : Apple revoit le châssis',
      'Xiaomi 16 Ultra : le capteur d’un appareil photo',
    ];
    const result = dedupeByTopic(
      titles.map((title, index) => subject(title, 0.9 - index * 0.1)),
      [],
      TOPICS,
    );

    expect(result.kept).toHaveLength(3);
    expect(result.dropped).toEqual([]);
  });

  it('LE MIEUX SCORÉ GAGNE — quel que soit l’ordre d’entrée', () => {
    const bas = subject(PIXEL_XL, 0.62);
    const haut = subject(PIXEL_COMPARATIF, 0.81);

    const ordreA = dedupeByTopic([bas, haut], [], TOPICS);
    const ordreB = dedupeByTopic([haut, bas], [], TOPICS);

    expect(ordreA.kept.map((c) => c.title)).toEqual([PIXEL_COMPARATIF]);
    expect(ordreB.kept.map((c) => c.title)).toEqual([PIXEL_COMPARATIF]);
    expect(ordreA.dropped[0]?.candidate.title).toBe(PIXEL_XL);
    expect(ordreB.dropped[0]?.candidate.title).toBe(PIXEL_XL);
  });

  it('à score rigoureusement égal, l’ordre d’entrée départage — et il est fixe', () => {
    const result = dedupeByTopic([subject(PIXEL_XL, 0.7), subject(PIXEL_COMPARATIF, 0.7)], [], TOPICS);
    expect(result.kept.map((c) => c.title)).toEqual([PIXEL_XL]);
  });

  it('rend les gardés dans l’ORDRE D’ENTRÉE, pas dans l’ordre des scores', () => {
    // L'ordre d'entrée est celui du tour de rôle entre personas (D.14) : le
    // filtre retire des candidats, il ne doit pas reclasser ceux qui restent.
    const result = dedupeByTopic(
      [subject('Le Fairphone 6 se répare en dix minutes', 0.4), subject('iPhone 17 Pro : Apple revoit le châssis', 0.9)],
      [],
      TOPICS,
    );
    expect(result.kept.map((c) => c.score)).toEqual([0.4, 0.9]);
  });

  it('est déterministe : mêmes entrées, même sortie', () => {
    const candidates = [
      subject(PIXEL_XL, 0.62),
      subject(PIXEL_COMPARATIF, 0.81),
      subject(PIXEL_WATCH, 0.55),
      subject('iPhone 17 Pro : Apple revoit le châssis', 0.7),
    ];
    const runs = Array.from({ length: 5 }, () => dedupeByTopic(candidates, [PIXEL_PHONE], TOPICS));

    for (const run of runs) {
      expect(run.kept.map((c) => c.title)).toEqual(runs[0]?.kept.map((c) => c.title));
      expect(run.dropped.map((d) => d.candidate.title)).toEqual(runs[0]?.dropped.map((d) => d.candidate.title));
    }
  });
});

describe('dédup contre ce qui est DÉJÀ PUBLIÉ', () => {
  it('écarte un candidat dont le sujet a été posté plus tôt dans la journée', () => {
    // Le cycle de 7 h a publié le Pixel 11 Pro ; celui de 13 h en propose un
    // autre. Aucun des deux candidats du lot ne se ressemble entre eux.
    const result = dedupeByTopic([subject(PIXEL_COMPARATIF, 0.81)], [PIXEL_XL], TOPICS);

    expect(result.kept).toEqual([]);
    expect(result.dropped[0]?.collision.origin).toBe('published');
    expect(result.dropped[0]?.collision.against).toBe(PIXEL_XL);
  });

  it('n’écarte pas un candidat sur un sujet voisin mais distinct', () => {
    const result = dedupeByTopic([subject(PIXEL_WATCH, 0.7)], [PIXEL_PHONE], TOPICS);
    expect(result.kept.map((c) => c.title)).toEqual([PIXEL_WATCH]);
  });

  it('le déjà-publié l’emporte sur la collision interne : il n’est plus négociable', () => {
    // Les deux candidats se dédoubleraient l'un l'autre ; mais le sujet est
    // DÉJÀ dans le feed, alors les deux sont écartés au titre du motif le plus
    // fort — aucun ne peut « gagner » une place déjà prise.
    const result = dedupeByTopic(
      [subject(PIXEL_COMPARATIF, 0.9), subject('Le Google Pixel 11 Pro en promotion', 0.8)],
      [PIXEL_XL],
      TOPICS,
    );
    expect(result.kept).toEqual([]);
    expect(result.dropped.map((d) => d.collision.origin)).toEqual(['published', 'published']);
  });

  it('un score élevé ne prime pas sur un sujet déjà pris', () => {
    // Le déjà-publié n'a pas de score : il est déjà dans le feed. Aucun
    // candidat, si bon soit-il, ne peut le déloger.
    const result = dedupeByTopic([subject(PIXEL_COMPARATIF, 0.99)], [PIXEL_XL], TOPICS);
    expect(result.kept).toEqual([]);
  });

  it('énonce le motif en clair', () => {
    const result = dedupeByTopic([subject(PIXEL_COMPARATIF, 0.81)], [PIXEL_XL], TOPICS);
    const drop = result.dropped[0];
    if (drop === undefined) throw new Error('le doublon aurait dû être écarté');
    const message = describeCollision(drop.collision);

    expect(message).toContain('même sujet que');
    expect(message).toContain(PIXEL_XL);
    expect(message).toContain('déjà publié');
    expect(message).toContain('google, pixel, 11, pro');
  });
});

describe('config/topics.json — la vraie configuration', () => {
  it('charge et valide', () => {
    expect(TOPICS.min_shared_keywords).toBeGreaterThanOrEqual(2);
    expect(TOPICS.stopwords.length).toBeGreaterThan(50);
  });

  it('refuse un seuil de 1 : un seul mot partagé ne peut jamais suffire', () => {
    expect(TopicConfigSchema.safeParse({ ...TOPICS, min_shared_keywords: 1 }).success).toBe(false);
  });

  it('ne contient aucun mot vide en double', () => {
    expect(new Set(TOPICS.stopwords).size).toBe(TOPICS.stopwords.length);
  });

  it('ne met AUCUN nom de produit parmi les mots vides', () => {
    // Le piège symétrique de D.11 : un mot vide qui serait un marqueur de sujet
    // rendrait le filtre aveugle sur toute une famille de produits.
    const stop = new Set(TOPICS.stopwords);
    for (const marker of ['pixel', 'galaxy', 'iphone', 'fairphone', 'xiaomi', 'pro', 'ultra', 'max', 'fold']) {
      expect(stop.has(marker)).toBe(false);
    }
  });
});

describe('frontière du module — il ne juge que du texte', () => {
  // Le filtre est déterministe et en CODE (CLAUDE.md D.8) : aucun LLM n'est
  // consulté pour juger d'une ressemblance, et rien n'est envoyé nulle part.
  // Vérifié sur le code plutôt que sur une promesse.
  const source = readFileSync('src/editorial/topic.ts', 'utf8');

  it('ne contacte ni le Gateway, ni Ollama', () => {
    expect(source).not.toContain('gateway-client');
    expect(source).not.toContain('ollama');
    expect(source).not.toContain('fetch(');
  });

  it('ne touche ni à la base des sources, ni à l’état du scheduler', () => {
    expect(source).not.toContain('sources/store');
    expect(source).not.toContain('scheduler/');
  });

  it('ne lit pas l’horloge : la fenêtre de temps est décidée par l’appelant', () => {
    expect(source).not.toContain('Date.now(');
    expect(source).not.toContain('new Date(');
  });
});

/* ───────────────────── le filtre DANS le pipeline ───────────────────── */

const SCORING: ScoringConfig = {
  title_weight: 3,
  excerpt_weight: 1,
  half_point: 4,
  fresh_hours: 24,
  max_age_hours: 96,
  undated_freshness: 0.5,
  threshold: 0.4,
  domain_terms: ['pixel', 'smartphone', 'iphone'],
  off_scope_terms: [],
};

const CONFIG: PipelineConfig = {
  generation_cap: 5,
  max_generation_attempts: 12,
  max_per_persona: 5,
  attribution_format: 'Source : {source_name} — {source_url}',
  privacy: 'public',
  source_license: 'quote',
};

const CHLOE: Persona = {
  slug: 'premium',
  display_name: 'Chloé',
  editorial_identity: 'Les smartphones haut de gamme.',
  tone: 'enthousiaste',
  preferred_format: 'brève, une question à la fin',
  interests: [
    { term: 'pixel', weight: 3 },
    { term: 'iphone', weight: 3 },
    { term: 'smartphone', weight: 1 },
  ],
  frequency: null,
  allowed_groups: [],
  behavior: null,
};

const NOW = new Date('2026-08-22T12:00:00.000Z');

let counter = 0;
function item(title: string, excerpt = 'Un smartphone de plus.'): SourceItem {
  counter += 1;
  return {
    id: `00000000-0000-5000-8000-${String(counter).padStart(12, '0')}`,
    source: 'Frandroid',
    title,
    url: `https://exemple.test/article-${counter}`,
    url_normalized: `https://exemple.test/article-${counter}`,
    excerpt,
    published_at: '2026-08-22T06:00:00.000Z',
    discovered_at: '2026-08-22T11:00:00.000Z',
    hash: String(counter).padStart(64, '0'),
  };
}

function accept(source: SourceItem, profile: PersonaProfile): GenerationOutcome {
  const draft: Draft = {
    content_type: 'news',
    title: 'Titre reformulé',
    body: 'Un corps de publication court et reformulé.',
    question: 'Et vous, quel modèle gardez-vous le plus longtemps ?',
    source_url: source.url,
    confidence: 0.8,
    source_item_id: source.id,
    source_name: source.source,
    persona: profile.slug,
    model: 'qwen2.5:7b-instruct-q5_K_M',
    generated_at: NOW.toISOString(),
  };
  return { kind: 'draft', draft, attempts: 1, prompt: 'prompt', durationMs: 10, evalCount: 100 };
}

describe('le filtre dans le pipeline — entre le scoring et la génération', () => {
  it('LE CAS RÉEL : le doublon n’atteint JAMAIS le LLM', async () => {
    // L'extrait du second lui donne un point de plus, donc un meilleur score :
    // c'est lui qui doit garder le sujet.
    const faible = item(PIXEL_XL);
    const fort = item(PIXEL_COMPARATIF, 'Un smartphone Pixel comparé aux autres.');
    const generated: string[] = [];

    const result = await runPipeline([CHLOE], ['Phrases courtes.'], SCORING, TOPICS, CONFIG, {
      loadItems: () => [faible, fort],
      generate: (source, profile) => {
        generated.push(source.title);
        return Promise.resolve(accept(source, profile));
      },
      now: () => NOW,
    });

    expect(generated).toEqual([PIXEL_COMPARATIF]);
    expect(result.publications).toHaveLength(1);
    expect(result.eligible).toBe(2);
    expect(result.topicDropped).toHaveLength(1);
    expect(result.topicDropped[0]?.item.title).toBe(PIXEL_XL);
    expect(result.topicDropped[0]?.persona.slug).toBe('premium');
  });

  it('LE CONTRE-CAS : deux sujets voisins mais distincts sont générés tous les deux', async () => {
    const generated: string[] = [];

    const result = await runPipeline([CHLOE], ['Phrases courtes.'], SCORING, TOPICS, CONFIG, {
      loadItems: () => [item(PIXEL_PHONE), item(PIXEL_WATCH, 'Une montre Pixel, pas un smartphone.')],
      generate: (source, profile) => {
        generated.push(source.title);
        return Promise.resolve(accept(source, profile));
      },
      now: () => NOW,
    });

    expect(generated).toHaveLength(2);
    expect(result.topicDropped).toEqual([]);
    expect(result.publications).toHaveLength(2);
  });

  it('écarte un candidat dont le sujet a déjà été déposé plus tôt dans la journée', async () => {
    const generated: string[] = [];

    const result = await runPipeline([CHLOE], ['Phrases courtes.'], SCORING, TOPICS, CONFIG, {
      loadItems: () => [item(PIXEL_COMPARATIF)],
      generate: (source, profile) => {
        generated.push(source.title);
        return Promise.resolve(accept(source, profile));
      },
      publishedTitles: [PIXEL_XL],
      now: () => NOW,
    });

    expect(generated).toEqual([]);
    expect(result.publications).toEqual([]);
    expect(result.topicDropped[0]?.collision.origin).toBe('published');
    expect(result.stopped).toBe('no_candidate');
  });

  it('HORS FENÊTRE : une liste de sujets vide ne bloque rien — c’est le lendemain', async () => {
    // La fenêtre n'est pas calculée ici : le pipeline reçoit les sujets du jour.
    // Au changement de jour, le registre du scheduler est remis à neuf et cette
    // liste arrive vide — le même article passe alors sans obstacle.
    const generated: string[] = [];

    await runPipeline([CHLOE], ['Phrases courtes.'], SCORING, TOPICS, CONFIG, {
      loadItems: () => [item(PIXEL_COMPARATIF)],
      generate: (source, profile) => {
        generated.push(source.title);
        return Promise.resolve(accept(source, profile));
      },
      publishedTitles: [],
      now: () => NOW,
    });

    expect(generated).toEqual([PIXEL_COMPARATIF]);
  });

  it('la place libérée n’est reprise par personne (D.14)', async () => {
    // Deux Pixel et un iPhone, plafond à 5 : la journée compte 2 posts, pas 3.
    // Le doublon n'est pas remplacé par un repêchage.
    const result = await runPipeline([CHLOE], ['Phrases courtes.'], SCORING, TOPICS, CONFIG, {
      loadItems: () => [item(PIXEL_XL), item(PIXEL_COMPARATIF), item('iPhone 17 Pro : Apple revoit le châssis')],
      generate: (source, profile) => Promise.resolve(accept(source, profile)),
      now: () => NOW,
    });

    expect(result.eligible).toBe(3);
    expect(result.publications).toHaveLength(2);
    expect(result.topicDropped).toHaveLength(1);
  });

  it('n’émet l’événement « deduped » que lorsqu’il a réellement écarté quelque chose', async () => {
    const kinds: string[] = [];
    await runPipeline([CHLOE], ['Phrases courtes.'], SCORING, TOPICS, CONFIG, {
      loadItems: () => [item(PIXEL_PHONE)],
      generate: (source, profile) => Promise.resolve(accept(source, profile)),
      onEvent: (event) => kinds.push(event.kind),
      now: () => NOW,
    });
    expect(kinds).not.toContain('deduped');
  });

  it('sans doublon, le pipeline se comporte comme avant le correctif', async () => {
    // Garde-fou de non-régression : le filtre ne retire RIEN quand les candidats
    // parlent de choses différentes.
    const result = await runPipeline([CHLOE], ['Phrases courtes.'], SCORING, TOPICS, CONFIG, {
      loadItems: () => [item(PIXEL_PHONE), item('iPhone 17 Pro : Apple revoit le châssis')],
      generate: (source, profile) => Promise.resolve(accept(source, profile)),
      now: () => NOW,
    });

    expect(result.publications).toHaveLength(2);
    expect(result.topicDropped).toEqual([]);
  });
});
