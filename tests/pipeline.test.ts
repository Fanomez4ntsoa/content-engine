import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runPipeline, type PipelineDeps } from '../src/pipeline/run.js';
import { toPersonaProfile } from '../src/pipeline/profile.js';
import { assemblePublication, composeBody, type Publication } from '../src/pipeline/publication.js';
import { loadPipelineConfig, PipelineConfigSchema, type PipelineConfig } from '../src/pipeline/settings.js';
import type { Persona } from '../src/editorial/persona.js';
import type { ScoringConfig } from '../src/editorial/scoring.js';
import { loadTopicConfig } from '../src/editorial/topic.js';
import type { SourceItem } from '../src/sources/source-item.js';
import type { PersonaProfile } from '../src/generation/persona.js';
import type { GenerationOutcome } from '../src/generation/generator.js';
import type { Draft } from '../src/generation/draft.js';
import { OllamaError } from '../src/generation/ollama-client.js';
import { buildPostPayload } from '../src/contract.js';
import { idempotencyKeyForBody } from '../src/idempotency.js';

const SCORING: ScoringConfig = {
  title_weight: 3,
  excerpt_weight: 1,
  half_point: 4,
  fresh_hours: 24,
  max_age_hours: 96,
  undated_freshness: 0.5,
  threshold: 0.4,
  domain_terms: ['smartphone', 'telephone'],
  // Correctif 3 hors sujet dans ces scénarios : aucune exclusion de périmètre.
  off_scope_terms: [],
};

const CONFIG: PipelineConfig = {
  generation_cap: 2,
  max_generation_attempts: 4,
  max_per_persona: 2,
  privacy: 'public',
  source_license: 'quote',
};

// La VRAIE configuration de sujets : le filtre du Correctif 2 traverse tous ces
// scénarios, ils doivent le faire avec le calibrage réel et non un doublon de
// laboratoire. Les titres de fixtures ne partagent jamais 3 mots-clés.
const TOPICS = loadTopicConfig();

const HOUSE_RULES = ['Phrases courtes.', "Aucun conseil d'achat."];

const PREMIUM: Persona = {
  slug: 'premium',
  display_name: 'Chloé',
  editorial_identity: 'Les smartphones haut de gamme.',
  tone: 'enthousiaste',
  preferred_format: 'brève, une question à la fin',
  interests: [{ term: 'flagship', weight: 2.5 }, { term: 'smartphone', weight: 1.25 }],
  image_keywords: ['flagship smartphone'],
  frequency: null,
  allowed_groups: [],
  behavior: null,
};

const REPARATION: Persona = {
  ...PREMIUM,
  slug: 'reparation',
  display_name: 'Mehdi',
  editorial_identity: 'Réparer plutôt que jeter.',
  tone: 'pratique',
  interests: [{ term: 'reparation', weight: 2.5 }, { term: 'reconditionne', weight: 3 }, { term: 'smartphone', weight: 1 }],
};

const NOW = new Date('2026-08-19T12:00:00.000Z');

let counter = 0;
function item(fields: Partial<SourceItem> = {}): SourceItem {
  counter += 1;
  return {
    id: `00000000-0000-5000-8000-${String(counter).padStart(12, '0')}`,
    source: 'Frandroid',
    title: 'Un flagship de plus',
    url: `https://exemple.test/article-${counter}`,
    url_normalized: `https://exemple.test/article-${counter}`,
    excerpt: 'Un smartphone de plus.',
    published_at: '2026-08-19T06:00:00.000Z',
    discovered_at: '2026-08-19T11:00:00.000Z',
    hash: 'a'.repeat(64),
    ...fields,
  };
}

function draftFor(source: SourceItem, personaSlug: string): Draft {
  return {
    content_type: 'news',
    title: 'Titre reformulé',
    body: 'Un corps de publication court et reformulé.',
    question: 'Et vous, quel modèle gardez-vous le plus longtemps ?',
    source_url: source.url,
    confidence: 0.8,
    source_item_id: source.id,
    source_name: source.source,
    persona: personaSlug,
    model: 'qwen2.5:7b-instruct-q5_K_M',
    generated_at: '2026-08-19T12:00:00.000Z',
  };
}

function accept(source: SourceItem, profile: PersonaProfile): GenerationOutcome {
  return {
    kind: 'draft',
    draft: draftFor(source, profile.slug),
    attempts: 1,
    prompt: 'prompt',
    durationMs: 1000,
    evalCount: 100,
  };
}

function reject(): GenerationOutcome {
  return {
    kind: 'rejected',
    attempts: 2,
    reason: 'verbatim_copy',
    message: 'Reprise littérale de 9 mots ordinaires',
    rawResponses: ['{}', '{}'],
    prompt: 'prompt',
  };
}

function deps(overrides: Partial<PipelineDeps> & Pick<PipelineDeps, 'loadItems' | 'generate'>): PipelineDeps {
  return { now: () => NOW, ...overrides };
}

describe('toPersonaProfile — le point de jointure', () => {
  it('construit le profil depuis la persona donnée', () => {
    const profile = toPersonaProfile(REPARATION, HOUSE_RULES);
    expect(profile.slug).toBe('reparation');
    expect(profile.displayName).toBe('Mehdi');
    expect(profile.tone).toBe('pratique');
    expect(profile.topics).toEqual(['Réparer plutôt que jeter.']);
    expect(profile.contentType).toBe('news');
  });

  it('porte les règles de maison AVANT le format de la persona', () => {
    const profile = toPersonaProfile(REPARATION, HOUSE_RULES);
    expect(profile.styleRules.slice(0, 2)).toEqual(HOUSE_RULES);
    expect(profile.styleRules.at(-1)).toContain('brève, une question à la fin');
  });

  it('ne transmet JAMAIS les mots-clés de scoring au modèle', () => {
    // Ce sont des clés de mesure — normalisées, sans accents (« reparabilite »,
    // « ecran casse ») — pas des sujets rédactionnels : les servir au prompt
    // fabriquerait du bourrage de mots-clés.
    const persona: Persona = {
      ...REPARATION,
      slug: 'temoin',
      interests: [{ term: 'reparabilite', weight: 3 }, { term: 'ecran casse', weight: 3 }],
    };
    const serialized = JSON.stringify(toPersonaProfile(persona, HOUSE_RULES));
    for (const interest of persona.interests) {
      expect(serialized).not.toContain(interest.term);
    }
    expect(serialized).not.toContain('weight');
  });
});

describe('assemblage de la publication', () => {
  const source = item();
  const publication = assemblePublication({
    item: source,
    persona: PREMIUM,
    score: 0.777,
    draft: draftFor(source, 'premium'),
    config: CONFIG,
  });

  /**
   * BASCULE v2 : l'attribution a quitté le corps pour le champ structuré.
   * Ces deux tests sont le pendant l'un de l'autre — ils doivent toujours se
   * lire ensemble, parce que c'est leur SIMULTANÉITÉ qui est la garantie :
   * l'un seul passerait aussi bien sur une source perdue que sur un doublon.
   */
  it("ne met plus AUCUNE attribution dans le corps (contrat §8.2)", () => {
    expect(publication.body).not.toContain('Source :');
    expect(publication.body).not.toContain(source.url);
    expect(publication.body).not.toContain('Frandroid');
  });

  it("porte l'attribution en champ STRUCTURÉ, recopiée du SourceItem", () => {
    expect(publication.payload.source).toEqual({
      url: source.url,
      publisher: source.source,
      license: CONFIG.source_license,
    });
    // Recopie stricte : rien n'est reformulé, tronqué ni inventé.
    expect(publication.payload.source?.publisher).toBe(source.source);
    expect(publication.payload.source?.url).toBe(source.url);
  });

  it('publie sous le slug de la persona gagnante, pas celui du .env', () => {
    expect(publication.payload.agent_slug).toBe('premium');
  });

  it('compose titre, corps et question — trois blocs, plus quatre', () => {
    const body = composeBody(draftFor(source, 'premium'));
    expect(body.split('\n\n')).toHaveLength(3);
  });

  it('reste sous le plafond de corps du contrat', () => {
    expect(publication.payload.body.length).toBeLessThanOrEqual(5000);
  });

  it("n'émet aucun `media` — interdit en v1", () => {
    expect(Object.keys(publication.payload)).not.toContain('media');
  });

  it('trace la source et la persona sans les substituer à l’attribution visible', () => {
    expect(publication.payload.source).toEqual({
      url: source.url,
      publisher: 'Frandroid',
      license: 'quote',
    });
    expect(publication.payload.meta?.['persona']).toBe('premium');
    expect(publication.payload.meta?.['source_item_id']).toBe(source.id);
  });

  it('dérive la clé d’idempotence du rawBody sérialisé UNE FOIS', () => {
    expect(publication.rawBody).toBe(JSON.stringify(publication.payload));
    expect(publication.idempotencyKey).toBe(idempotencyKeyForBody(publication.rawBody));
  });

  it('produit exactement les octets que le client Gateway reproduira au 4c', () => {
    // Si cette égalité casse, le 4c signerait un corps différent de celui dont
    // la clé a été dérivée : 401 côté Gateway, ou doublon.
    const rebuilt = JSON.stringify(buildPostPayload(publication.input, PREMIUM.slug));
    expect(rebuilt).toBe(publication.rawBody);
    expect(idempotencyKeyForBody(rebuilt)).toBe(publication.idempotencyKey);
  });

  it('est stable : deux assemblages du même draft donnent la même clé', () => {
    const twin = assemblePublication({
      item: source,
      persona: PREMIUM,
      score: 0.777,
      draft: draftFor(source, 'premium'),
      config: CONFIG,
    });
    expect(twin.idempotencyKey).toBe(publication.idempotencyKey);
  });
});

describe('runPipeline', () => {
  it('génère chaque article avec le profil de la persona qui a GAGNÉ son scoring', async () => {
    const premiumItem = item({ title: 'Le flagship au meilleur écran', excerpt: 'un smartphone' });
    const reparationItem = item({
      title: 'Réparation : ce smartphone reconditionné tient la distance',
      excerpt: 'La réparation est documentée.',
    });

    const seen: Array<{ url: string; slug: string; displayName: string }> = [];
    const result = await runPipeline([PREMIUM, REPARATION], HOUSE_RULES, SCORING, TOPICS, CONFIG, deps({
      loadItems: () => [premiumItem, reparationItem],
      generate: (source, profile) => {
        seen.push({ url: source.url, slug: profile.slug, displayName: profile.displayName });
        return Promise.resolve(accept(source, profile));
      },
    }));

    expect(seen).toContainEqual({ url: premiumItem.url, slug: 'premium', displayName: 'Chloé' });
    expect(seen).toContainEqual({ url: reparationItem.url, slug: 'reparation', displayName: 'Mehdi' });
    // Et le draft assemblé porte bien la persona du scoring, pas une autre.
    for (const publication of result.publications) {
      expect(publication.draft.persona).toBe(publication.persona.slug);
      expect(publication.payload.agent_slug).toBe(publication.persona.slug);
    }
  });

  it('collecte AVANT de lire la base', async () => {
    const order: string[] = [];
    await runPipeline([PREMIUM], HOUSE_RULES, SCORING, TOPICS, CONFIG, deps({
      collect: () => {
        order.push('collect');
        return Promise.resolve([]);
      },
      loadItems: () => {
        order.push('load');
        return [];
      },
      generate: (source, profile) => Promise.resolve(accept(source, profile)),
    }));
    expect(order).toEqual(['collect', 'load']);
  });

  it('saute la collecte quand elle n’est pas fournie (--no-collect)', async () => {
    const result = await runPipeline([PREMIUM], HOUSE_RULES, SCORING, TOPICS, CONFIG, deps({
      loadItems: () => [],
      generate: (source, profile) => Promise.resolve(accept(source, profile)),
    }));
    expect(result.collected).toBeNull();
  });

  it('ne génère que les N meilleurs quand il y a plus de candidats que le plafond', async () => {
    const items = [
      item({ title: 'Un flagship', excerpt: 'smartphone' }), //   le plus fort
      item({ title: 'Un flagship', excerpt: 'smartphone' }),
      item({ title: 'Un smartphone', excerpt: 'sans plus' }), //  le plus faible
    ];
    const generate = vi.fn((source: SourceItem, profile: PersonaProfile) => Promise.resolve(accept(source, profile)));

    const result = await runPipeline([PREMIUM], HOUSE_RULES, SCORING, TOPICS, CONFIG, deps({
      loadItems: () => items,
      generate,
    }));

    expect(result.eligible).toBe(3);
    expect(generate).toHaveBeenCalledTimes(CONFIG.generation_cap);
    expect(result.publications).toHaveLength(CONFIG.generation_cap);
    expect(result.stopped).toBe('cap_reached');
    // Le plus faible n'a jamais été tenté.
    const tried = generate.mock.calls.map((call) => call[0].url);
    expect(tried).not.toContain(items[2]?.url);
    // Et les retenus sont bien classés du meilleur au moins bon.
    expect(result.publications[0]!.score).toBeGreaterThanOrEqual(result.publications[1]!.score);
  });

  it('pioche le candidat suivant quand un draft est rejeté — le plafond compte les valides', async () => {
    const items = [item(), item(), item(), item()];
    let call = 0;
    const result = await runPipeline([PREMIUM], HOUSE_RULES, SCORING, TOPICS, CONFIG, deps({
      loadItems: () => items,
      generate: (source, profile) => {
        call += 1;
        return Promise.resolve(call <= 2 ? reject() : accept(source, profile));
      },
    }));

    expect(result.rejections).toHaveLength(2);
    expect(result.publications).toHaveLength(CONFIG.generation_cap); // le plafond est REMPLI
    expect(result.attempts).toBe(4);
    expect(result.stopped).toBe('cap_reached');
  });

  it('ne boucle pas indéfiniment : le budget de tentatives est respecté', async () => {
    const items = Array.from({ length: 50 }, () => item());
    const generate = vi.fn(() => Promise.resolve(reject()));

    const result = await runPipeline([PREMIUM], HOUSE_RULES, SCORING, TOPICS, CONFIG, deps({
      loadItems: () => items,
      generate,
    }));

    expect(generate).toHaveBeenCalledTimes(CONFIG.max_generation_attempts);
    expect(result.attempts).toBe(CONFIG.max_generation_attempts);
    expect(result.publications).toHaveLength(0);
    expect(result.stopped).toBe('attempt_budget_exhausted');
  });

  it('s’arrête proprement quand les candidats sont épuisés avant le plafond', async () => {
    const result = await runPipeline([PREMIUM], HOUSE_RULES, SCORING, TOPICS, CONFIG, deps({
      loadItems: () => [item()],
      generate: (source, profile) => Promise.resolve(accept(source, profile)),
    }));
    expect(result.publications).toHaveLength(1);
    expect(result.stopped).toBe('candidates_exhausted');
  });

  it('dit « aucun article éligible » sur une base vide, sans planter ni générer', async () => {
    const generate = vi.fn(() => Promise.resolve(reject()));
    const result = await runPipeline([PREMIUM], HOUSE_RULES, SCORING, TOPICS, CONFIG, deps({
      loadItems: () => [],
      generate,
    }));

    expect(result.stopped).toBe('no_candidate');
    expect(result.eligible).toBe(0);
    expect(result.publications).toEqual([]);
    expect(generate).not.toHaveBeenCalled();
  });

  it('dit « aucun article éligible » sur une base entièrement périmée', async () => {
    const stale = item({ title: 'Un flagship', excerpt: 'smartphone', published_at: '2026-01-01T00:00:00.000Z' });
    const result = await runPipeline([PREMIUM], HOUSE_RULES, SCORING, TOPICS, CONFIG, deps({
      loadItems: () => [stale],
      generate: (source, profile) => Promise.resolve(accept(source, profile)),
    }));
    expect(result.scanned).toBe(1);
    expect(result.stopped).toBe('no_candidate');
  });

  it('s’arrête à la PREMIÈRE panne Ollama, sans faire défiler la base en rejets', async () => {
    const items = Array.from({ length: 30 }, () => item());
    const generate = vi.fn(() => Promise.reject(new OllamaError('network_error', 'Ollama ne répond pas')));

    const result = await runPipeline([PREMIUM], HOUSE_RULES, SCORING, TOPICS, CONFIG, deps({
      loadItems: () => items,
      generate,
    }));

    expect(generate).toHaveBeenCalledTimes(1); // une seule, pas trente
    expect(result.stopped).toBe('llm_failure');
    expect(result.rejections).toHaveLength(0); // une panne n'est PAS un rejet éditorial
    expect(result.publications).toHaveLength(0);
    expect(result.failure?.message).toContain('network_error');
  });

  it('laisse remonter une erreur qui n’est pas une panne Ollama', async () => {
    await expect(
      runPipeline([PREMIUM], HOUSE_RULES, SCORING, TOPICS, CONFIG, deps({
        loadItems: () => [item()],
        generate: () => Promise.reject(new TypeError('bug de programmation')),
      })),
    ).rejects.toThrow(TypeError);
  });
});

describe('répartition entre personas', () => {
  const FUTUR: Persona = {
    ...PREMIUM,
    slug: 'futur',
    display_name: 'Léa',
    editorial_identity: 'Ce qui arrive.',
    interests: [{ term: 'rumeur', weight: 2.5 }, { term: 'smartphone', weight: 1 }],
  };
  /** Volontairement le mieux noté des trois : sans cela son rejet ne serait jamais atteint. */
  const PREMIUM_TOP: Persona = { ...PREMIUM, interests: [{ term: 'flagship', weight: 5 }, { term: 'smartphone', weight: 1.25 }] };
  const TRIO = [PREMIUM_TOP, REPARATION, FUTUR];
  const WIDE: PipelineConfig = { ...CONFIG, generation_cap: 5, max_generation_attempts: 12, max_per_persona: 2 };

  const premiumItem = (): SourceItem => item({ title: 'Un flagship de plus', excerpt: 'un smartphone' });
  const reparationItem = (): SourceItem =>
    item({ title: 'Un smartphone reconditionné', excerpt: 'seconde main' });
  const futurItem = (): SourceItem => item({ title: 'Rumeur autour d’un smartphone', excerpt: 'une rumeur' });

  const countByPersona = (publications: Publication[]): Record<string, number> =>
    publications.reduce<Record<string, number>>((acc, p) => {
      acc[p.persona.slug] = (acc[p.persona.slug] ?? 0) + 1;
      return acc;
    }, {});

  it('répartit les places au lieu de laisser une persona monopoliser la journée', async () => {
    // 3 candidats premium, 2 réparation, 1 futur : le score global nu donnerait
    // 3 premium sur 5. Le tour de rôle donne 2/2/1.
    const items = [
      premiumItem(), premiumItem(), premiumItem(),
      reparationItem(), reparationItem(),
      futurItem(),
    ];
    const result = await runPipeline(TRIO, HOUSE_RULES, SCORING, TOPICS, WIDE, deps({
      loadItems: () => items,
      generate: (source, profile) => Promise.resolve(accept(source, profile)),
    }));

    expect(result.publications).toHaveLength(5);
    expect(countByPersona(result.publications)).toEqual({ premium: 2, reparation: 2, futur: 1 });
  });

  it('ne publie jamais un article devant un meilleur article de la MÊME persona', async () => {
    const fort = item({ title: 'Un flagship de plus', excerpt: 'un smartphone' });
    const faible = item({ title: 'Un smartphone de plus', excerpt: 'sans plus' });
    const result = await runPipeline([PREMIUM], HOUSE_RULES, SCORING, TOPICS, WIDE, deps({
      loadItems: () => [faible, fort],
      generate: (source, profile) => Promise.resolve(accept(source, profile)),
    }));

    const premium = result.publications.filter((p) => p.persona.slug === 'premium');
    expect(premium[0]?.item.url).toBe(fort.url);
    expect(premium[0]!.score).toBeGreaterThan(premium[1]!.score);
  });

  it('pioche le candidat suivant DE LA MÊME PERSONA après un rejet', async () => {
    // Le comblement d'un rejet reste à l'intérieur de la persona : c'est le tour
    // de rôle qui le ramène, pas un repêchage par une autre.
    const rejete = reparationItem();
    const result = await runPipeline(TRIO, HOUSE_RULES, SCORING, TOPICS, WIDE, deps({
      loadItems: () => [rejete, reparationItem(), premiumItem(), futurItem()],
      generate: (source, profile) => Promise.resolve(source.url === rejete.url ? reject() : accept(source, profile)),
    }));

    expect(result.rejections).toHaveLength(1);
    expect(countByPersona(result.publications)).toEqual({ premium: 1, reparation: 1, futur: 1 });
  });

  it('laisse la place VIDE plutôt que de la donner à une autre persona', async () => {
    // L'ARBITRAGE DU LOT : équité prioritaire. Premium n'a qu'un candidat, il se
    // fait rejeter ; sa place n'est reprise par personne, la journée compte un
    // post de moins. `generation_cap` est un maximum, pas un objectif.
    const premium = premiumItem();
    const result = await runPipeline(TRIO, HOUSE_RULES, SCORING, TOPICS, WIDE, deps({
      loadItems: () => [premium, reparationItem(), reparationItem(), futurItem(), futurItem()],
      generate: (source, profile) => Promise.resolve(source.url === premium.url ? reject() : accept(source, profile)),
    }));

    expect(result.rejections).toHaveLength(1);
    expect(result.publications).toHaveLength(4); // 4 et non 5 : la place est perdue
    expect(countByPersona(result.publications)).toEqual({ reparation: 2, futur: 2 });
    expect(result.stopped).toBe('candidates_exhausted');
  });

  it('ne dépasse JAMAIS max_per_persona, même s’il reste des places à pourvoir', async () => {
    // Une seule persona a de la matière, quota 2, plafond 4 : deux places
    // restent vides. Une dérive de voix coûte plus cher que deux posts en moins.
    const config: PipelineConfig = { ...WIDE, generation_cap: 4, max_per_persona: 2 };
    const result = await runPipeline(TRIO, HOUSE_RULES, SCORING, TOPICS, config, deps({
      loadItems: () => [reparationItem(), reparationItem(), reparationItem(), reparationItem()],
      generate: (source, profile) => Promise.resolve(accept(source, profile)),
    }));

    expect(result.publications).toHaveLength(2);
    expect(countByPersona(result.publications)).toEqual({ reparation: 2 });
    expect(result.stopped).toBe('candidates_exhausted');
  });

  it('sert chaque persona avant de revenir à la première', async () => {
    const config: PipelineConfig = { ...WIDE, generation_cap: 3, max_per_persona: 1 };
    const order: string[] = [];
    await runPipeline(TRIO, HOUSE_RULES, SCORING, TOPICS, config, deps({
      loadItems: () => [premiumItem(), premiumItem(), reparationItem(), futurItem()],
      generate: (source, profile) => {
        order.push(profile.slug);
        return Promise.resolve(accept(source, profile));
      },
    }));

    // L'invariant n'est pas un ordre de slugs (il suit les scores) mais le fait
    // qu'aucune persona ne repasse avant que les autres aient été servies.
    expect(new Set(order).size).toBe(3);
    expect(order).toHaveLength(3);
  });
});

describe('frontière du lot — assembler n’est toujours pas envoyer', () => {
  // CLAUDE.md D.4 : le module `src/pipeline/` ne contacte pas le Gateway.
  // Le CE-Lot 4c n'a PAS relâché cette garantie : l'envoi vit dans
  // `src/delivery/`, et le point de jointure est l'entrée `src/pipeline.ts`.
  // Vérifié sur le code plutôt que sur une promesse — un `import` ajouté par
  // mégarde casse ce test avant de casser une démo.
  const sources = [
    'src/pipeline/run.ts',
    'src/pipeline/profile.ts',
    'src/pipeline/publication.ts',
    'src/pipeline/settings.ts',
  ];

  it("n'importe jamais le client Gateway", () => {
    for (const path of sources) {
      expect(readFileSync(path, 'utf8')).not.toContain('gateway-client');
    }
  });

  it("n'importe pas non plus la signature HMAC : rien n'est signable ici", () => {
    // L'absence d'`import` est la garantie forte — sans le module, ni
    // `depositPost()` ni `signatureHeader()` ne sont atteignables. Une mention
    // en commentaire (« passée à depositPost() par le 4c ») n'est pas un appel.
    for (const path of sources) {
      expect(readFileSync(path, 'utf8')).not.toMatch(/from '.*\/signature\.js'/);
    }
  });

  it("n'importe pas non plus le module d'envoi du 4c", () => {
    for (const path of sources) {
      expect(readFileSync(path, 'utf8')).not.toContain('delivery/');
    }
  });

  it('ne construit le client Gateway que derrière --send', () => {
    // Le dry-run reste le DÉFAUT du CE-Lot 4b : sans le drapeau, aucun client
    // n'est construit, donc `.env` n'a même pas besoin d'AUTOMATION_SECRET.
    const entry = readFileSync('src/pipeline.ts', 'utf8');
    expect(entry.match(/new GatewayClient\(/g) ?? []).toHaveLength(1);
    expect(entry).toContain("const send = process.argv.includes('--send');");
    expect(entry).toContain('const gateway = send ? new GatewayClient(loadConfig()) : null;');
  });
});

describe('config/pipeline.json — la vraie configuration', () => {
  const config = loadPipelineConfig();

  it('charge et valide', () => {
    expect(config.generation_cap).toBeGreaterThan(0);
  });

  it('laisse de la marge pour les rejets', () => {
    expect(config.max_generation_attempts).toBeGreaterThan(config.generation_cap);
  });

  /**
   * `attribution_format` a été retiré du schéma au passage en v2. `.strict()`
   * doit le refuser BRUYAMMENT s'il reparaît en configuration : le laisser
   * passer laisserait croire qu'une attribution est encore composée quelque
   * part, alors que plus aucun code ne la lit.
   */
  it("refuse un attribution_format résiduel (retiré en v2)", () => {
    expect(
      PipelineConfigSchema.safeParse({ ...config, attribution_format: 'Source : {source_name} — {source_url}' }).success,
    ).toBe(false);
  });

  it('refuse un budget de tentatives inférieur au plafond', () => {
    expect(
      PipelineConfigSchema.safeParse({ ...config, generation_cap: 5, max_generation_attempts: 3 }).success,
    ).toBe(false);
  });
});
