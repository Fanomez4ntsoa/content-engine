import { describe, expect, it } from 'vitest';

import { assemblePublication, composeBody } from '../src/pipeline/publication.js';
import { GatewayClient } from '../src/gateway-client.js';
import { PostPayloadSchema, SourceSchema } from '../src/contract.js';
import { longestVerbatimRun, MAX_VERBATIM_RUN } from '../src/generation/verbatim.js';
import type { EngineConfig } from '../src/config.js';
import type { PipelineConfig } from '../src/pipeline/settings.js';
import type { Persona } from '../src/editorial/persona.js';
import type { SourceItem } from '../src/sources/source-item.js';
import type { Draft } from '../src/generation/draft.js';

/**
 * Visuel Lot 1b — la bascule vers l'attribution structurée (contrat §8).
 *
 * Le lot fait DEUX changements qui n'ont de sens qu'ensemble :
 *   1. envoyer `source.{publisher,url}` (déjà en place depuis le CE-Lot 4b) ;
 *   2. cesser de coller la ligne « Source : … » dans le corps.
 *
 * L'endpoint ne change PAS (`/automation/v1`) : `source` était déjà au contrat
 * et déjà optionnel, la révision ne fait qu'en changer le traitement côté
 * serveur. Il n'existe d'ailleurs aucun mécanisme pour signaler une version.
 *
 * Chaque moitié prise seule a un mode de panne distinct, et c'est ce que ce
 * fichier verrouille :
 *   - 2 sans 1 → contenu repris SANS SOURCE ;
 *   - 1 sans 2 → attribution affichée DEUX FOIS.
 *
 * ⚠️ Un troisième mode de panne existe, et AUCUN test ne peut l'attraper :
 * déposer sur un Gateway pas encore à jour de la révision. Il répondrait 201 en
 * jetant `source`, et `contract_version` vaudrait `v1` dans les deux cas — les
 * deux serveurs sont indiscernables. Seul l'ordre de déploiement protège
 * (contrat §8.4) : Laravel d'abord.
 *
 * Aucun réseau, aucun LLM : `fetch` et le dépôt sont mockés.
 */

/* ─────────────────────────── fixtures ─────────────────────────── */

const CONFIG: PipelineConfig = {
  generation_cap: 5,
  max_generation_attempts: 12,
  max_per_persona: 2,
  privacy: 'public',
  source_license: 'quote',
};

const PERSONA: Persona = {
  slug: 'lpdp-actu',
  display_name: 'LPDP Actu',
  editorial_identity: "L'actualité des smartphones.",
  tone: 'sobre',
  preferred_format: 'brève',
  interests: [{ term: 'smartphone', weight: 2 }],
  image_keywords: ['flagship smartphone'],
  frequency: null,
  allowed_groups: [],
  behavior: null,
};

const ITEM: SourceItem = {
  id: '00000000-0000-5000-8000-000000000001',
  source: 'Frandroid',
  title: 'Apple prépare un iPhone pliable',
  url: 'https://www.frandroid.com/marques/apple/2189456_iphone-pliable',
  url_normalized: 'https://www.frandroid.com/marques/apple/2189456_iphone-pliable',
  excerpt: "Apple travaillerait sur un iPhone pliable dont la charnière ne laisserait aucun pli visible à l'écran.",
  published_at: '2026-08-25T06:00:00.000Z',
  discovered_at: '2026-08-25T09:00:00.000Z',
  hash: 'a'.repeat(64),
};

const DRAFT: Draft = {
  content_type: 'news',
  title: 'Un iPhone qui se plie, vraiment ?',
  body: "La marque planche sur un écran sans marque de pliure. Le tarif évoqué dépasse les deux mille euros.",
  question: 'Un pliable à ce prix, vous signeriez ?',
  source_url: ITEM.url,
  confidence: 0.8,
  source_item_id: ITEM.id,
  source_name: ITEM.source,
  persona: PERSONA.slug,
  model: 'qwen2.5:7b-instruct-q5_K_M',
  generated_at: '2026-08-25T10:00:00.000Z',
};

const publication = assemblePublication({ item: ITEM, persona: PERSONA, score: 0.81, draft: DRAFT, config: CONFIG });

/* ─────────── 1. La source part en structuré, recopiée du SourceItem ─────── */

describe('la source voyage en champ structuré', () => {
  it('remplit source.{publisher,url} depuis le SourceItem, sans rien inventer', () => {
    expect(publication.payload.source).toEqual({
      url: ITEM.url,
      publisher: ITEM.source,
      license: 'quote',
    });
  });

  /**
   * Le nom du média et l'URL sont des FAITS DE LA COLLECTE. Le modèle ne connaît
   * même pas le nom du média (CLAUDE.md D.9) — ce test vérifie que l'attribution
   * ne passe à aucun moment par sa production.
   */
  it("ne lit rien du draft pour composer l'attribution", () => {
    const draftMenteur: Draft = { ...DRAFT, source_name: 'Média Inventé', source_url: 'https://usurpation.test/a' };

    const pub = assemblePublication({ item: ITEM, persona: PERSONA, score: 0.81, draft: draftMenteur, config: CONFIG });

    expect(pub.payload.source?.publisher).toBe('Frandroid');
    expect(pub.payload.source?.url).toBe(ITEM.url);
  });
});

/* ─────────── 2. Le corps ne porte plus l'attribution ────────────────────── */

describe('le corps ne porte plus l’attribution', () => {
  it('ne contient ni « Source : », ni l’URL, ni le nom du média', () => {
    expect(publication.body).not.toContain('Source :');
    expect(publication.body).not.toContain(ITEM.url);
    expect(publication.body).not.toContain('Frandroid');
    expect(publication.body).not.toMatch(/https?:\/\//);
  });

  it('reste titre + corps + question, dans cet ordre', () => {
    expect(composeBody(DRAFT)).toBe([DRAFT.title, DRAFT.body, DRAFT.question].join('\n\n'));
  });

  /**
   * Le garde-fou anti-copie mesure `draft.body` DANS LE GÉNÉRATEUR, avant tout
   * assemblage : la ligne d'attribution n'y est jamais passée. Le retrait ne peut
   * donc pas déplacer le seuil — ce test le fige, parce que l'inverse
   * (« la source comptait dans la mesure ») est une inquiétude naturelle.
   */
  it('ne change rien à la mesure du garde-fou anti-copie', () => {
    const mesure = (corps: string) => longestVerbatimRun(`${ITEM.title} ${ITEM.excerpt}`, corps).score;

    const avecAttribution = `${publication.body}\n\nSource : ${ITEM.source} — ${ITEM.url}`;

    expect(mesure(publication.body)).toBe(mesure(avecAttribution));
    expect(mesure(publication.body)).toBeLessThanOrEqual(MAX_VERBATIM_RUN);
  });

  it('reste un corps valide au sens du contrat (zod)', () => {
    expect(PostPayloadSchema.safeParse(publication.payload).success).toBe(true);
    expect(publication.payload.body.length).toBeGreaterThan(0);
    expect(publication.payload.body.length).toBeLessThanOrEqual(5000);
  });
});

/* ─────────── 3. Le schéma refuse ce que le Gateway v2 refuserait ────────── */

describe('SourceSchema reprend les bornes du Gateway v2', () => {
  const valide = { url: 'https://exemple.fr/a', publisher: 'Exemple', license: 'quote' };

  it('accepte une source https bien formée', () => {
    expect(SourceSchema.safeParse(valide).success).toBe(true);
  });

  it.each([
    ['http en clair', 'http://exemple.fr/a'],
    ['javascript', 'javascript:alert(1)'],
    ['data', 'data:text/html,<script>alert(1)</script>'],
    ['file', 'file:///etc/passwd'],
    ['url malformée', 'pas-une-url'],
  ])('refuse localement une url %s, sans aller chercher le 422', (_libelle, url) => {
    expect(SourceSchema.safeParse({ ...valide, url }).success).toBe(false);
  });

  it('refuse un publisher vide ou hors borne', () => {
    expect(SourceSchema.safeParse({ ...valide, publisher: '' }).success).toBe(false);
    expect(SourceSchema.safeParse({ ...valide, publisher: 'a'.repeat(101) }).success).toBe(false);
  });
});

/* ─────────── 4. Bout en bout mocké : ce qui part sur le réseau ──────────── */

describe('envoi complet (fetch mocké) — le payload est bien formé', () => {
  it('poste sur /automation/v1/posts un corps sans source et un champ source rempli', async () => {
    const config: EngineConfig = {
      gatewayUrl: 'http://localhost:8000/automation/v1',
      secret: 'secret-de-test',
      agentSlug: 'lpdp-actu',
      timeoutMs: 5_000,
    };

    let url = '';
    let envoye = '';
    const entetes: Record<string, string> = {};

    const fetchMock = async (input: string, init: RequestInit): Promise<Response> => {
      url = input;
      envoye = init.body as string;
      Object.entries(init.headers as Record<string, string>).forEach(([k, v]) => {
        entetes[k] = v;
      });
      return new Response(
        JSON.stringify({ post_id: 501, status: 'pending_review', scheduled_at: null, duplicate: false }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const client = new GatewayClient(config, { fetchImpl: fetchMock });
    const outcome = await client.depositPost(publication.input, publication.idempotencyKey);

    expect(outcome.kind).toBe('created');
    expect(url).toBe('http://localhost:8000/automation/v1/posts');

    // Ce qui part réellement sur le réseau — pas l'objet, les OCTETS signés.
    const corpsEnvoye = JSON.parse(envoye) as Record<string, unknown>;

    expect(corpsEnvoye['source']).toEqual({
      url: ITEM.url,
      publisher: 'Frandroid',
      license: 'quote',
    });
    expect(corpsEnvoye['body']).not.toContain('Source :');
    expect(corpsEnvoye['body']).not.toContain(ITEM.url);

    // Les octets envoyés sont EXACTEMENT ceux assemblés par le pipeline
    // (CLAUDE.md C.2 — sérialiser deux fois donnerait un 401).
    expect(envoye).toBe(publication.rawBody);
    expect(entetes['Idempotency-Key']).toBe(publication.idempotencyKey);
  });
});
