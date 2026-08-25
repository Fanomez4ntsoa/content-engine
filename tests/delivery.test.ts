import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { deliverPublications, type DeliveryDeps, type DeliveryEvent } from '../src/delivery/deposit.js';
import { assemblePublication, type Publication } from '../src/pipeline/publication.js';
import { runPipeline } from '../src/pipeline/run.js';
import { loadTopicConfig } from '../src/editorial/topic.js';
import { GatewayClient } from '../src/gateway-client.js';
import type { DepositOutcome, FetchLike, GatewayErrorCode } from '../src/gateway-client.js';
import type { EngineConfig } from '../src/config.js';
import type { PipelineConfig } from '../src/pipeline/settings.js';
import type { Persona } from '../src/editorial/persona.js';
import type { ScoringConfig } from '../src/editorial/scoring.js';
import type { SourceItem } from '../src/sources/source-item.js';
import type { Draft } from '../src/generation/draft.js';
import type { PostInput } from '../src/contract.js';
import { idempotencyKeyForBody } from '../src/idempotency.js';

/** La vraie configuration de sujets (Correctif 2) — cf. tests/topic.test.ts. */
const TOPICS = loadTopicConfig();

/* ─────────────────────────── fixtures ─────────────────────────── */

const CONFIG: PipelineConfig = {
  generation_cap: 5,
  max_generation_attempts: 12,
  max_per_persona: 2,
  attribution_format: 'Source : {source_name} — {source_url}',
  privacy: 'public',
  source_license: 'quote',
};

function persona(slug: string, displayName: string): Persona {
  return {
    slug,
    display_name: displayName,
    editorial_identity: 'Les smartphones.',
    tone: 'sobre',
    preferred_format: 'brève',
    interests: [{ term: 'smartphone', weight: 2 }],
    frequency: null,
    allowed_groups: [],
    behavior: null,
  };
}

const PREMIUM = persona('lpdp-premium', 'Chloé Vasseur');
const REPARATION = persona('lpdp-reparation', 'Mehdi Lemoine');
const FUTUR = persona('lpdp-futur', 'Léa Fontaine');

let counter = 0;
function item(): SourceItem {
  counter += 1;
  return {
    id: `00000000-0000-5000-8000-${String(counter).padStart(12, '0')}`,
    source: 'Frandroid',
    title: `Un smartphone de plus n°${counter}`,
    url: `https://exemple.test/article-${counter}`,
    url_normalized: `https://exemple.test/article-${counter}`,
    excerpt: 'Un smartphone de plus.',
    published_at: '2026-08-19T06:00:00.000Z',
    discovered_at: '2026-08-19T11:00:00.000Z',
    hash: String(counter).padStart(64, 'a'),
  };
}

function draftFor(source: SourceItem, personaSlug: string): Draft {
  return {
    content_type: 'news',
    title: `Titre reformulé ${source.id.slice(-3)}`,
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

function publicationFor(p: Persona): Publication {
  const source = item();
  return assemblePublication({ item: source, persona: p, score: 0.812, draft: draftFor(source, p.slug), config: CONFIG });
}

/* ───────────────────────── réponses mockées ───────────────────────── */

function created(postId: number): DepositOutcome {
  return {
    kind: 'created',
    status: 201,
    idempotencyKey: 'ignored',
    post: { post_id: postId, status: 'pending_review', scheduled_at: null, duplicate: false },
  };
}

function duplicate(postId: number): DepositOutcome {
  return {
    kind: 'duplicate',
    status: 200,
    idempotencyKey: 'ignored',
    post: { post_id: postId, status: 'pending_review', scheduled_at: null, duplicate: true },
  };
}

function failure(status: number, code: GatewayErrorCode): DepositOutcome {
  return { kind: 'error', code, status, message: `refus ${status}`, body: undefined, idempotencyKey: 'ignored' };
}

interface Recorded {
  input: PostInput;
  key: string;
}

/** `deposit` mocké : enregistre les appels, rejoue les réponses fournies. */
function deps(responses: DepositOutcome[]): DeliveryDeps & { calls: Recorded[]; events: DeliveryEvent[] } {
  const calls: Recorded[] = [];
  const events: DeliveryEvent[] = [];
  let index = 0;
  return {
    calls,
    events,
    deposit: async (input, key) => {
      calls.push({ input, key });
      return responses[Math.min(index++, responses.length - 1)] as DepositOutcome;
    },
    onEvent: (event) => events.push(event),
  };
}

/* ─────────────────────────── les tests ─────────────────────────── */

describe('envoi réussi', () => {
  it('appelle depositPost avec le slug de la PERSONA et la clé du 4b', async () => {
    const publications = [publicationFor(PREMIUM), publicationFor(REPARATION)];
    const d = deps([created(101), created(102)]);

    const report = await deliverPublications(publications, d);

    expect(d.calls).toHaveLength(2);
    // L'agent est la persona gagnante, jamais l'AUTOMATION_AGENT_SLUG du `.env`.
    expect(d.calls[0]!.input.agent_slug).toBe('lpdp-premium');
    expect(d.calls[1]!.input.agent_slug).toBe('lpdp-reparation');
    // La clé est celle dérivée du rawBody sérialisé une seule fois (CLAUDE.md C.2/C.4),
    // transmise telle quelle — pas recalculée en chemin.
    expect(d.calls[0]!.key).toBe(publications[0]!.idempotencyKey);
    expect(d.calls[0]!.key).toBe(idempotencyKeyForBody(publications[0]!.rawBody));
    expect(report.created).toBe(2);
  });

  it('compte le 201 en succès et retient post_id et statut', async () => {
    const report = await deliverPublications([publicationFor(PREMIUM)], deps([created(42)]));

    expect(report.created).toBe(1);
    expect(report.duplicates + report.refused + report.errors + report.skipped).toBe(0);
    expect(report.halt).toBeNull();
    expect(report.records[0]).toMatchObject({
      disposition: 'created',
      status: 201,
      postId: 42,
      postStatus: 'pending_review',
      agentSlug: 'lpdp-premium',
    });
  });
});

describe('200 duplicate:true — rejeu idempotent', () => {
  it("n'est pas une erreur, n'est pas compté comme un post neuf, et n'arrête rien", async () => {
    const publications = [publicationFor(PREMIUM), publicationFor(REPARATION)];
    const report = await deliverPublications(publications, deps([duplicate(30), created(31)]));

    expect(report.duplicates).toBe(1);
    expect(report.created).toBe(1); // le doublon n'a PAS gonflé le compte des créations
    expect(report.errors).toBe(0);
    expect(report.halt).toBeNull(); // l'envoi continue
    expect(report.records[0]!.disposition).toBe('duplicate');
    expect(report.records[0]!.postId).toBe(30);
  });
});

describe('429 — plafond dur du Gateway', () => {
  it('arrête l’envoi, ne réessaie pas, et ne compte pas une erreur', async () => {
    const publications = [publicationFor(PREMIUM), publicationFor(REPARATION), publicationFor(FUTUR)];
    const d = deps([created(50), failure(429, 'rate_limited')]);

    const report = await deliverPublications(publications, d);

    expect(d.calls).toHaveLength(2); // la 3e n'est même pas tentée
    expect(report.created).toBe(1);
    expect(report.refused).toBe(1);
    expect(report.errors).toBe(0); // un refus volontaire n'est pas une anomalie
    expect(report.skipped).toBe(1);
    expect(report.halt).toMatchObject({ code: 'rate_limited', status: 429, skipped: 1 });
    expect(report.records[2]!.disposition).toBe('skipped');
  });

  it('est une terminaison propre, pas une exception', async () => {
    // `deliverPublications` ne lève jamais : tout se lit dans le rapport.
    await expect(
      deliverPublications([publicationFor(PREMIUM)], deps([failure(429, 'rate_limited')])),
    ).resolves.toMatchObject({ refused: 1, errors: 0 });
  });
});

describe('503 — kill switch fermé', () => {
  it('arrête immédiatement, sans tenter la suite, et sans compter d’erreur', async () => {
    const publications = [publicationFor(PREMIUM), publicationFor(REPARATION)];
    const d = deps([failure(503, 'automation_disabled')]);

    const report = await deliverPublications(publications, d);

    expect(d.calls).toHaveLength(1);
    expect(report.created).toBe(0);
    expect(report.refused).toBe(1);
    expect(report.errors).toBe(0);
    expect(report.skipped).toBe(1);
    expect(report.halt).toMatchObject({ code: 'automation_disabled', status: 503 });
  });
});

describe('403 — agent inconnu', () => {
  it('est une anomalie de configuration, nommée par son slug, mais propre à cette persona', async () => {
    const publications = [publicationFor(PREMIUM), publicationFor(REPARATION)];
    const d = deps([failure(403, 'unknown_agent'), created(60)]);

    const report = await deliverPublications(publications, d);

    expect(report.errors).toBe(1);
    expect(report.records[0]).toMatchObject({ disposition: 'error', status: 403, code: 'unknown_agent', agentSlug: 'lpdp-premium' });
    // Un slug non whitelisté ne dit rien des autres : l'envoi continue.
    expect(d.calls).toHaveLength(2);
    expect(report.created).toBe(1);
    expect(report.halt).toBeNull();
  });
});

describe('422 — validation', () => {
  it('est une anomalie propre à ce draft : l’envoi continue', async () => {
    const publications = [publicationFor(PREMIUM), publicationFor(REPARATION)];
    const d = deps([failure(422, 'validation_failed'), created(70)]);

    const report = await deliverPublications(publications, d);

    expect(report.errors).toBe(1);
    expect(report.records[0]!.code).toBe('validation_failed');
    expect(report.created).toBe(1);
    expect(d.calls).toHaveLength(2);
  });
});

describe('400 / 401 / réseau — anomalies systémiques', () => {
  it.each([
    [400, 'missing_idempotency_key' as const],
    [401, 'unauthorized' as const],
    [0, 'network_error' as const],
  ])('%i %s arrête l’envoi : la cause est commune à toutes les publications', async (status, code) => {
    const publications = [publicationFor(PREMIUM), publicationFor(REPARATION), publicationFor(FUTUR)];
    const d = deps([failure(status, code)]);

    const report = await deliverPublications(publications, d);

    expect(d.calls).toHaveLength(1);
    expect(report.errors).toBe(1);
    expect(report.skipped).toBe(2);
    expect(report.halt).toMatchObject({ code });
  });

  it('un code HTTP inattendu arrête aussi : on ne martèle pas un Gateway incompris', async () => {
    const publications = [publicationFor(PREMIUM), publicationFor(REPARATION)];
    const report = await deliverPublications(publications, deps([failure(418, 'unexpected')]));

    expect(report.halt).toMatchObject({ code: 'unexpected' });
    expect(report.skipped).toBe(1);
  });
});

describe('le rapport d’exécution', () => {
  it('ventile chaque publication dans exactement une catégorie', async () => {
    const publications = [
      publicationFor(PREMIUM),
      publicationFor(REPARATION),
      publicationFor(FUTUR),
      publicationFor(PREMIUM),
    ];
    const report = await deliverPublications(
      publications,
      deps([created(1), duplicate(2), failure(429, 'rate_limited')]),
    );

    expect(report.records).toHaveLength(4);
    expect(report.created + report.duplicates + report.refused + report.errors + report.skipped).toBe(4);
    expect(report).toMatchObject({ created: 1, duplicates: 1, refused: 1, errors: 0, skipped: 1 });
  });

  it('journalise un événement par envoi, plus l’arrêt', async () => {
    const d = deps([created(1), failure(503, 'automation_disabled')]);
    await deliverPublications([publicationFor(PREMIUM), publicationFor(REPARATION), publicationFor(FUTUR)], d);

    expect(d.events.filter((e) => e.kind === 'sending')).toHaveLength(2);
    expect(d.events.filter((e) => e.kind === 'result')).toHaveLength(2);
    expect(d.events.filter((e) => e.kind === 'halted')).toHaveLength(1);
  });
});

describe('dry-run — le mode du 4b reste intact', () => {
  it('runPipeline seul n’appelle jamais le client Gateway', async () => {
    const scoring: ScoringConfig = {
      title_weight: 3,
      excerpt_weight: 1,
      half_point: 4,
      fresh_hours: 24,
      max_age_hours: 96,
      undated_freshness: 0.5,
      threshold: 0.1,
      domain_terms: ['smartphone'],
      off_scope_terms: ['ordinateur portable', 'pc portable', 'laptop', 'galaxy book'],
    };
    const source = item();

    let deposits = 0;
    const gateway = new GatewayClient(
      { gatewayUrl: 'https://gateway.test/v1', secret: 's', agentSlug: 'lpdp-actu', timeoutMs: 500 },
      {
        fetchImpl: (() => {
          deposits += 1;
          throw new Error('le dry-run ne doit émettre AUCUNE requête');
        }) as unknown as FetchLike,
      },
    );
    void gateway; // construit, jamais passé au pipeline — exactement le dry-run

    const result = await runPipeline([PREMIUM], ['Phrases courtes.'], scoring, TOPICS, CONFIG, {
      loadItems: () => [source],
      generate: async (i, profile) => ({
        kind: 'draft',
        draft: draftFor(i, profile.slug),
        attempts: 1,
        prompt: 'p',
        durationMs: 1,
        evalCount: 1,
      }),
      now: () => new Date('2026-08-19T12:00:00.000Z'),
    });

    expect(result.publications.length).toBeGreaterThan(0);
    expect(deposits).toBe(0); // aucune requête, donc aucun envoi
  });

  it('deliverPublications sur une liste vide ne dépose rien', async () => {
    const d = deps([created(1)]);
    const report = await deliverPublications([], d);

    expect(d.calls).toHaveLength(0);
    expect(report.records).toHaveLength(0);
    expect(report.halt).toBeNull();
  });
});

describe('frontière — l’envoi est isolé dans src/delivery/', () => {
  it("le module d'envoi ne connaît ni Ollama ni la collecte : il dépose, c'est tout", () => {
    const source = readFileSync('src/delivery/deposit.ts', 'utf8');
    expect(source).not.toContain('ollama');
    expect(source).not.toContain('sources/');
  });
});

describe('le chemin réel du client Gateway (fetch mocké)', () => {
  const engine: EngineConfig = {
    gatewayUrl: 'https://gateway.test/automation/v1',
    secret: 'test-secret-do-not-use',
    agentSlug: 'lpdp-actu',
    timeoutMs: 1000,
  };

  it('envoie le rawBody du 4b octet pour octet, sous le slug de la persona', async () => {
    const publication = publicationFor(FUTUR);
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      seen.push({ url, init });
      return new Response(
        JSON.stringify({ post_id: 77, status: 'pending_review', scheduled_at: null, duplicate: false }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    };
    const client = new GatewayClient(engine, { fetchImpl, now: () => 1_755_500_000 });

    const report = await deliverPublications([publication], {
      deposit: (input, key) => client.depositPost(input, key),
    });

    expect(report.created).toBe(1);
    expect(seen[0]!.url).toBe('https://gateway.test/automation/v1/posts');
    // Le corps HTTP est EXACTEMENT la chaîne assemblée au 4b : re-sérialiser
    // aurait donné d'autres octets que ceux signés (401) ou une autre clé (doublon).
    expect(seen[0]!.init.body).toBe(publication.rawBody);
    expect((seen[0]!.init.headers as Record<string, string>)['Idempotency-Key']).toBe(publication.idempotencyKey);
    // L'agent whitelisté du `.env` (`lpdp-actu`) n'est qu'un défaut : la persona gagne.
    expect(JSON.parse(publication.rawBody).agent_slug).toBe('lpdp-futur');
  });
});
