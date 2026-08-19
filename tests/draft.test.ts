import { describe, expect, it } from 'vitest';
import {
  BODY_MAX_LENGTH,
  DraftRejected,
  DraftSchema,
  LLM_DRAFT_JSON_SCHEMA,
  LlmDraftSchema,
  parseLlmDraft,
  stampDraft,
  TITLE_MAX_LENGTH,
} from '../src/generation/draft.js';

const VALID = {
  title: 'Un titre reformulé',
  body: "Le corps de la publication, en français, reformulé avec ses propres mots.",
  question: 'Et vous, quel usage en feriez-vous ?',
  confidence: 0.72,
};

const json = (value: unknown): string => JSON.stringify(value);

describe('LlmDraftSchema', () => {
  it('accepte un draft conforme', () => {
    expect(LlmDraftSchema.parse(VALID)).toEqual(VALID);
  });

  it('refuse une confidence hors de [0, 1]', () => {
    for (const confidence of [-0.1, 1.01, 85]) {
      expect(LlmDraftSchema.safeParse({ ...VALID, confidence }).success).toBe(false);
    }
  });

  it('refuse un body vide ou fait uniquement de blancs', () => {
    expect(LlmDraftSchema.safeParse({ ...VALID, body: '' }).success).toBe(false);
    expect(LlmDraftSchema.safeParse({ ...VALID, body: '   \n  ' }).success).toBe(false);
  });

  it('refuse un champ manquant', () => {
    for (const field of ['title', 'body', 'question', 'confidence'] as const) {
      const { [field]: _removed, ...partial } = VALID;
      expect(LlmDraftSchema.safeParse(partial).success).toBe(false);
    }
  });

  it('refuse un champ en trop — le modèle est sorti du format demandé', () => {
    expect(LlmDraftSchema.safeParse({ ...VALID, source_url: 'https://exemple.fr' }).success).toBe(false);
  });

  it('refuse une confidence donnée sous forme de chaîne', () => {
    expect(LlmDraftSchema.safeParse({ ...VALID, confidence: '0.7' }).success).toBe(false);
  });

  it('refuse un body au-delà du plafond éditorial', () => {
    expect(LlmDraftSchema.safeParse({ ...VALID, body: 'a'.repeat(BODY_MAX_LENGTH + 1) }).success).toBe(false);
  });
});

describe('LLM_DRAFT_JSON_SCHEMA', () => {
  // Le schéma existe en deux écritures (zod pour valider, JSON Schema pour
  // contraindre le décodage d'Ollama). Ce test est ce qui les empêche de dériver.
  it('décrit exactement les mêmes champs que le schéma zod', () => {
    const zodKeys = Object.keys(LlmDraftSchema.shape).sort();
    expect(Object.keys(LLM_DRAFT_JSON_SCHEMA.properties).sort()).toEqual(zodKeys);
    expect([...LLM_DRAFT_JSON_SCHEMA.required].sort()).toEqual(zodKeys);
  });

  it('ferme la porte aux champs supplémentaires, comme le `.strict()` de zod', () => {
    expect(LLM_DRAFT_JSON_SCHEMA.additionalProperties).toBe(false);
  });

  it('fait produire confidence en dernier — le modèle s’auto-évalue après avoir écrit', () => {
    expect(Object.keys(LLM_DRAFT_JSON_SCHEMA.properties).at(-1)).toBe('confidence');
  });
});

describe('parseLlmDraft — le garde-fou', () => {
  it('accepte du JSON conforme', () => {
    expect(parseLlmDraft(json(VALID))).toEqual(VALID);
  });

  it('tolère les blancs de tête et de queue (JSON.parse le fait déjà)', () => {
    expect(parseLlmDraft(`\n  ${json(VALID)}  \n`)).toEqual(VALID);
  });

  it('REJETTE un JSON entouré de prose, sans tenter de le récupérer', () => {
    const raw = `Voici la publication : ${json(VALID)}\nBonne lecture !`;
    expect(() => parseLlmDraft(raw)).toThrowError(DraftRejected);
    try {
      parseLlmDraft(raw);
    } catch (error) {
      expect((error as DraftRejected).reason).toBe('invalid_json');
      // La pièce à conviction est conservée entière.
      expect((error as DraftRejected).raw).toBe(raw);
    }
  });

  it('REJETTE un JSON enrobé dans un bloc de code markdown', () => {
    expect(() => parseLlmDraft('```json\n' + json(VALID) + '\n```')).toThrowError(DraftRejected);
  });

  it('REJETTE une réponse tronquée', () => {
    expect(() => parseLlmDraft('{"title":"Un titre","body":"Le début du te')).toThrowError(DraftRejected);
  });

  it('REJETTE du JSON valide mais hors schéma, en nommant le champ fautif', () => {
    let captured: DraftRejected | undefined;
    try {
      parseLlmDraft(json({ ...VALID, confidence: 12 }));
    } catch (error) {
      captured = error as DraftRejected;
    }
    expect(captured?.reason).toBe('schema_violation');
    expect(captured?.message).toContain('confidence');
  });

  it('REJETTE un champ manquant', () => {
    expect(() => parseLlmDraft(json({ title: 'x', body: 'y', question: 'z' }))).toThrowError(DraftRejected);
  });

  it('REJETTE un tableau ou une chaîne JSON — c’est du JSON, pas un draft', () => {
    expect(() => parseLlmDraft('[]')).toThrowError(DraftRejected);
    expect(() => parseLlmDraft('"une publication"')).toThrowError(DraftRejected);
  });
});

describe('stampDraft', () => {
  const base = {
    llm: VALID,
    contentType: 'news' as const,
    personaSlug: 'lpdp-actu',
    sourceItemId: '6f7a1c2e-0d3b-5f8a-9c1d-2e3f4a5b6c7d',
    sourceName: 'Frandroid',
    sourceUrl: 'https://www.frandroid.com/un-article',
    model: 'qwen2.5:7b-instruct-q5_K_M',
    generatedAt: new Date('2026-08-19T10:00:00.000Z'),
  };

  it('estampille les champs que le modèle n’a pas produits', () => {
    const draft = stampDraft(base);
    expect(draft.content_type).toBe('news');
    expect(draft.source_url).toBe('https://www.frandroid.com/un-article');
    expect(draft.persona).toBe('lpdp-actu');
    expect(draft.model).toBe('qwen2.5:7b-instruct-q5_K_M');
    expect(draft.generated_at).toBe('2026-08-19T10:00:00.000Z');
    expect(DraftSchema.safeParse(draft).success).toBe(true);
  });

  it('l’URL vient du SourceItem, jamais du modèle', () => {
    // Même si le modèle avait glissé une URL, elle n'a aucun chemin jusqu'ici :
    // `LlmDraftSchema` est strict et ne porte pas ce champ.
    expect(Object.keys(LlmDraftSchema.shape)).not.toContain('source_url');
    expect(stampDraft(base).source_url).toBe(base.sourceUrl);
  });

  it('refuse une estampille invalide plutôt que de produire un draft douteux', () => {
    expect(() => stampDraft({ ...base, sourceUrl: 'pas-une-url' })).toThrowError(DraftRejected);
    expect(() => stampDraft({ ...base, sourceItemId: 'pas-un-uuid' })).toThrowError(DraftRejected);
  });

  it('rogne les blancs laissés par le modèle', () => {
    const draft = stampDraft({ ...base, llm: { ...VALID, title: `  ${'t'.repeat(TITLE_MAX_LENGTH)}  ` } });
    expect(draft.title).toHaveLength(TITLE_MAX_LENGTH);
  });
});
