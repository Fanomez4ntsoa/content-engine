import { describe, expect, it } from 'vitest';
import {
  ageInHours,
  containsTerm,
  freshness,
  loadScoringConfig,
  normalizeText,
  scoreItem,
  type ScoringConfig,
} from '../src/editorial/scoring.js';
import { assign, sortItems } from '../src/editorial/assign.js';
import type { Persona } from '../src/editorial/persona.js';
import type { SourceItem } from '../src/sources/source-item.js';

const CONFIG: ScoringConfig = {
  title_weight: 3,
  excerpt_weight: 1,
  half_point: 4,
  fresh_hours: 24,
  max_age_hours: 96,
  undated_freshness: 0.5,
  threshold: 0.4,
  domain_terms: ['smartphone', 'telephone', 'iphone', 'galaxy'],
  off_scope_terms: ['ordinateur portable', 'pc portable', 'laptop', 'galaxy book'],
};

const PREMIUM: Persona = {
  slug: 'premium',
  display_name: 'Premium',
  editorial_identity: 'haut de gamme',
  tone: 'ton',
  preferred_format: 'forme',
  interests: [
    { term: 'flagship', weight: 2.5 },
    { term: 'haut de gamme', weight: 2.5 },
    { term: 'smartphone', weight: 1.25 },
    { term: 'ecran', weight: 1.25 },
    { term: 'photo', weight: 1.25 },
  ],
  image_keywords: ['flagship smartphone'],
  frequency: null,
  allowed_groups: [],
  behavior: null,
};

const REPARATION: Persona = {
  slug: 'reparation',
  display_name: 'Réparation',
  editorial_identity: 'réparer plutôt que jeter',
  tone: 'ton',
  preferred_format: 'forme',
  interests: [
    { term: 'reparation', weight: 2.5 },
    { term: 'reconditionne', weight: 3 },
    { term: 'reparabilite', weight: 3 },
    { term: 'batterie', weight: 1.5 },
    { term: 'smartphone', weight: 1 },
  ],
  image_keywords: ['flagship smartphone'],
  frequency: null,
  allowed_groups: [],
  behavior: null,
};

const NOW = new Date('2026-08-19T12:00:00.000Z');

let counter = 0;
function item(fields: Partial<SourceItem>): SourceItem {
  counter += 1;
  return {
    id: `00000000-0000-5000-8000-${String(counter).padStart(12, '0')}`,
    source: 'Test',
    title: 'titre',
    url: `https://exemple.test/${counter}`,
    url_normalized: `https://exemple.test/${counter}`,
    excerpt: '',
    published_at: '2026-08-19T06:00:00.000Z', // 6 h — dans la fenêtre de fraîcheur
    discovered_at: '2026-08-19T11:00:00.000Z',
    hash: 'a'.repeat(64),
    ...fields,
  };
}

describe('normalizeText', () => {
  it('replie accents, casse et ponctuation', () => {
    expect(normalizeText("L'écran RÉPARÉ, déjà !")).toBe(' l ecran repare deja ');
  });

  it('encadre le texte d’espaces pour permettre la recherche de mots entiers', () => {
    expect(normalizeText('smartphone')).toBe(' smartphone ');
  });
});

describe('containsTerm', () => {
  const text = normalizeText('Le nouveau smartphone testé a un très bel écran');

  it('trouve un mot entier, accents et casse ignorés', () => {
    expect(containsTerm(text, 'écran')).toBe(true);
    expect(containsTerm(text, 'SMARTPHONE')).toBe(true);
  });

  it('tolère le pluriel simple', () => {
    expect(containsTerm(normalizeText('des smartphones pliants'), 'smartphone')).toBe(true);
  });

  it('ne se déclenche pas sur une sous-chaîne', () => {
    // « test » ne doit pas être trouvé dans « testé » : ce sont deux mots.
    expect(containsTerm(text, 'test')).toBe(false);
    expect(containsTerm(normalizeText('protester contre'), 'test')).toBe(false);
  });

  it('ne dérive pas au-delà du pluriel : la morphologie est de la donnée', () => {
    expect(containsTerm(normalizeText('un appareil réparable'), 'reparation')).toBe(false);
  });

  it('trouve une expression de plusieurs mots', () => {
    expect(containsTerm(normalizeText('un modèle haut de gamme'), 'haut de gamme')).toBe(true);
    expect(containsTerm(normalizeText('haut la main, de la gamme'), 'haut de gamme')).toBe(false);
  });
});

describe('freshness', () => {
  it('vaut 1 dans la fenêtre de fraîcheur', () => {
    expect(freshness(0, CONFIG)).toBe(1);
    expect(freshness(24, CONFIG)).toBe(1);
  });

  it('décroît linéairement, puis s’annule', () => {
    expect(freshness(60, CONFIG)).toBeCloseTo(0.5, 6);
    expect(freshness(96, CONFIG)).toBe(0);
    expect(freshness(500, CONFIG)).toBe(0);
  });

  it('rend une valeur médiane fixe quand la date est inconnue', () => {
    // Ni frais, ni périmé : « âge inconnu ». Surtout pas un repli sur
    // discovered_at, qui ferait passer une archive pour une actualité du jour.
    expect(freshness(null, CONFIG)).toBe(CONFIG.undated_freshness);
  });

  it('ne récompense pas un article daté dans le futur', () => {
    expect(ageInHours('2026-08-20T12:00:00.000Z', NOW)).toBe(0);
  });

  it('traite une date illisible comme une absence de date', () => {
    expect(ageInHours('pas une date', NOW)).toBeNull();
  });
});

describe('scoreItem', () => {
  it('est déterministe : mêmes entrées, même score', () => {
    const article = item({ title: 'Le flagship au meilleur écran', excerpt: 'un smartphone haut de gamme' });
    const first = scoreItem(article, PREMIUM, CONFIG, NOW);
    const second = scoreItem(article, PREMIUM, CONFIG, NOW);
    expect(second).toEqual(first);
    expect(first.score).toBeGreaterThan(0);
  });

  it('pèse le titre plus que l’extrait', () => {
    const inTitle = scoreItem(item({ title: 'Un flagship de plus', excerpt: 'un smartphone' }), PREMIUM, CONFIG, NOW);
    const inExcerpt = scoreItem(item({ title: 'Un smartphone', excerpt: 'un flagship de plus' }), PREMIUM, CONFIG, NOW);
    const points = (score: { hits: Array<{ term: string; points: number }> }): number =>
      score.hits.find((h) => h.term === 'flagship')?.points ?? 0;
    expect(points(inTitle)).toBe(3 * points(inExcerpt));
  });

  it('ne compte pas les répétitions : un terme martelé ne vaut pas plus', () => {
    const once = scoreItem(item({ title: 'flagship', excerpt: 'smartphone' }), PREMIUM, CONFIG, NOW);
    const many = scoreItem(
      item({ title: 'flagship flagship flagship', excerpt: 'smartphone smartphone smartphone' }),
      PREMIUM,
      CONFIG,
      NOW,
    );
    expect(many.raw).toBe(once.raw);
  });

  it('note haut pour la persona concernée et à zéro pour l’autre', () => {
    const article = item({
      title: 'Indice de réparabilité : ce téléphone reconditionné tient la distance',
      excerpt: 'La réparation de la batterie est documentée.',
    });
    const forReparation = scoreItem(article, REPARATION, CONFIG, NOW);
    const forPremium = scoreItem(article, PREMIUM, CONFIG, NOW);

    expect(forReparation.score).toBeGreaterThan(0.7);
    // L'article est dans le domaine, mais ne porte aucun centre d'intérêt de la
    // persona haut de gamme : son score est nul, pas seulement « plus bas ».
    expect(forPremium.score).toBe(0);
    expect(forPremium.in_domain).toBe(true);
  });

  it('note à zéro un article hors domaine, même truffé de mots-clés', () => {
    // « réparation » et « batterie » appartiennent aussi à l'automobile : sans
    // mot du domaine, l'article n'est le sujet de personne.
    const article = item({
      title: 'Fini les batteries jetables des voitures électriques : la réparation se démocratise',
      excerpt: 'Un indice de réparabilité arrive sur les véhicules.',
    });
    const score = scoreItem(article, REPARATION, CONFIG, NOW);
    expect(score.in_domain).toBe(false);
    expect(score.score).toBe(0);
    expect(score.hits).toEqual([]);
  });

  it('classe le plus récent devant, à sujet identique', () => {
    const fields = { title: 'Un flagship au grand écran', excerpt: 'photo et smartphone' };
    const fresh = scoreItem(item({ ...fields, published_at: '2026-08-19T00:00:00.000Z' }), PREMIUM, CONFIG, NOW);
    const older = scoreItem(item({ ...fields, published_at: '2026-08-17T00:00:00.000Z' }), PREMIUM, CONFIG, NOW);

    expect(fresh.match).toBe(older.match);
    expect(fresh.score).toBeGreaterThan(older.score);
  });

  it('écarte par la fraîcheur un article trop vieux, quel que soit son sujet', () => {
    const stale = scoreItem(
      item({
        title: 'Le flagship haut de gamme au meilleur écran photo',
        excerpt: 'un smartphone haut de gamme',
        published_at: '2026-08-01T00:00:00.000Z',
      }),
      PREMIUM,
      CONFIG,
      NOW,
    );
    expect(stale.match).toBeGreaterThan(0.7);
    expect(stale.score).toBe(0); // le produit annule : un vieux sujet parfait ne passe pas
  });

  it('pénalise sans écarter un article non daté', () => {
    const undated = scoreItem(
      item({ title: 'Un flagship haut de gamme', excerpt: 'smartphone', published_at: null }),
      PREMIUM,
      CONFIG,
      NOW,
    );
    expect(undated.age_hours).toBeNull();
    expect(undated.freshness).toBe(CONFIG.undated_freshness);
    expect(undated.score).toBeGreaterThan(0);
    expect(undated.score).toBeLessThan(undated.match);
  });
});

describe('assign — option A', () => {
  const personas = [PREMIUM, REPARATION];

  it('n’attribue l’article qu’à UNE persona, la mieux notée', () => {
    // Un article qui parle des deux : écran haut de gamme ET réparabilité.
    const article = item({
      title: 'Ce smartphone haut de gamme affiche le meilleur indice de réparabilité',
      excerpt: 'Écran, batterie et réparation : tout se démonte.',
    });
    const result = assign(article, personas, CONFIG, NOW);

    const premium = result.scores.find((s) => s.persona === 'premium') as { score: number };
    const reparation = result.scores.find((s) => s.persona === 'reparation') as { score: number };
    expect(premium.score).toBeGreaterThan(0);
    expect(reparation.score).toBeGreaterThan(0);

    expect(result.winner?.slug).toBe('reparation');
    expect(result.best.persona).toBe('reparation');
    expect(result.reason).toBeNull();
  });

  it('écarte un article hors sujet et dit pourquoi', () => {
    const article = item({
      title: 'Avengers Doomsday : Disney dévoile les films Marvel à voir',
      excerpt: 'Le programme complet avant la sortie.',
    });
    const result = assign(article, personas, CONFIG, NOW);
    expect(result.winner).toBeNull();
    expect(result.reason).toBe('out_of_domain');
  });

  it('écarte un article du domaine dont le sujet est trop faible', () => {
    const article = item({ title: 'Un chargeur à 37 €', excerpt: 'Compatible avec tout smartphone.' });
    const result = assign(article, personas, CONFIG, NOW);
    expect(result.winner).toBeNull();
    expect(result.reason).toBe('below_threshold');
    expect(result.best.score).toBeGreaterThan(0);
    expect(result.best.score).toBeLessThan(CONFIG.threshold);
  });

  it('distingue « trop vieux » de « hors sujet »', () => {
    const article = item({
      title: 'Le flagship haut de gamme au meilleur écran',
      excerpt: 'smartphone',
      published_at: '2026-01-01T00:00:00.000Z',
    });
    expect(assign(article, personas, CONFIG, NOW).reason).toBe('stale');
  });

  it('départage une égalité par l’ordre de déclaration, pas par l’ordre du tri', () => {
    // « smartphone » vaut 1,25 pour l'une et 1 pour l'autre : on force l'égalité
    // en donnant aux deux personas le même unique terme.
    const twins: Persona[] = [
      { ...PREMIUM, slug: 'a', interests: [{ term: 'smartphone', weight: 1 }] },
      { ...REPARATION, slug: 'b', interests: [{ term: 'smartphone', weight: 1 }] },
    ];
    const article = item({ title: 'Un smartphone', excerpt: 'smartphone' });
    expect(assign(article, twins, CONFIG, NOW).winner?.slug).toBe('a');
    expect(assign(article, [twins[1] as Persona, twins[0] as Persona], CONFIG, NOW).winner?.slug).toBe('b');
  });
});

describe('sortItems', () => {
  it('range chaque article dans au plus une pile, les mieux notés d’abord', () => {
    const items = [
      item({ title: 'Indice de réparabilité de ce smartphone reconditionné', excerpt: 'réparation' }),
      item({ title: 'Le flagship haut de gamme au meilleur écran', excerpt: 'un smartphone en photo' }),
      item({ title: 'Reacher saison 4', excerpt: 'la meilleure saison' }),
      item({ title: 'Un smartphone reconditionné à petit prix', excerpt: 'batterie' }),
    ];
    const report = sortItems(items, [PREMIUM, REPARATION], CONFIG, NOW);

    const total = [...report.byPersona.values()].reduce((n, list) => n + list.length, 0);
    expect(total + report.rejected.length).toBe(items.length);
    expect(report.rejected).toHaveLength(1);
    expect(report.byPersona.get('reparation')).toHaveLength(2);
    expect(report.byPersona.get('premium')).toHaveLength(1);

    const reparation = report.byPersona.get('reparation') ?? [];
    expect(reparation[0]?.best.score).toBeGreaterThanOrEqual(reparation[1]?.best.score ?? 0);
  });
});

describe('config/scoring.json — la vraie configuration', () => {
  const config = loadScoringConfig();

  it('charge et valide', () => {
    expect(config.threshold).toBeGreaterThan(0);
    expect(config.domain_terms.length).toBeGreaterThan(0);
  });

  it('donne plus de poids au titre qu’à l’extrait', () => {
    expect(config.title_weight).toBeGreaterThan(config.excerpt_weight);
  });

  it('rend un article de plus de `max_age_hours` inpubliable', () => {
    expect(freshness(config.max_age_hours, config)).toBe(0);
  });
});
