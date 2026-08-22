import { describe, expect, it, vi } from 'vitest';
import { generateDraft, MAX_ATTEMPTS, type GenerationDeps } from '../src/generation/generator.js';
import { LPDP_ACTU } from '../src/generation/persona.js';
import { LLM_DRAFT_JSON_SCHEMA } from '../src/generation/draft.js';
import { loadPromptTemplate } from '../src/generation/prompt.js';
import { OllamaError, type CompletionResult } from '../src/generation/ollama-client.js';
import type { SourceItem } from '../src/sources/source-item.js';

const TEMPLATE = loadPromptTemplate();

const ITEM: SourceItem = {
  id: '6f7a1c2e-0d3b-5f8a-9c1d-2e3f4a5b6c7d',
  source: 'Numerama',
  title: 'Un nouveau protocole de charge rapide en préparation',
  url: 'https://www.numerama.com/charge-rapide',
  url_normalized: 'https://www.numerama.com/charge-rapide',
  excerpt: 'Le consortium annonce une norme commune de charge rapide pour 2027.',
  published_at: '2026-08-19T06:00:00.000Z',
  discovered_at: '2026-08-19T08:00:00.000Z',
  hash: 'b'.repeat(64),
};

const GOOD = JSON.stringify({
  title: 'Une norme commune de charge rapide annoncée pour 2027',
  body: "Le consortium a présenté une norme commune de charge rapide, attendue pour 2027.",
  question: 'Quelle serait pour vous la vraie avancée : la vitesse, ou enfin un seul chargeur ?',
  confidence: 0.68,
});

/** Sert les réponses fournies, dans l'ordre, une par appel. */
function completerServing(...responses: Array<string | Partial<CompletionResult>>) {
  const calls: unknown[] = [];
  const complete = vi.fn(async (request: { prompt: string; format?: unknown }) => {
    const index = calls.length;
    calls.push(request);
    const served = responses[Math.min(index, responses.length - 1)];
    const partial = typeof served === 'string' ? { response: served } : (served ?? {});
    return {
      response: '',
      model: 'qwen2.5:7b-instruct-q5_K_M',
      doneReason: 'stop',
      durationMs: 12_345,
      evalCount: 210,
      ...partial,
    } satisfies CompletionResult;
  });
  return { complete, calls };
}

function deps(complete: GenerationDeps['complete']): GenerationDeps {
  return { complete, template: TEMPLATE, now: () => new Date('2026-08-19T10:00:00.000Z') };
}

describe('generateDraft — chemin nominal', () => {
  it('produit un draft validé du premier coup', async () => {
    const { complete } = completerServing(GOOD);
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));

    expect(outcome.kind).toBe('draft');
    if (outcome.kind !== 'draft') return;
    expect(outcome.attempts).toBe(1);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(outcome.draft.content_type).toBe('news');
    expect(outcome.draft.persona).toBe('lpdp-actu');
    expect(outcome.draft.source_item_id).toBe(ITEM.id);
    expect(outcome.draft.generated_at).toBe('2026-08-19T10:00:00.000Z');
  });

  it('estampille l’URL de la source, pas une URL du modèle', () => {
    // Verrouille la décision : `source_url` ne peut venir que du SourceItem.
    expect(Object.keys(LLM_DRAFT_JSON_SCHEMA.properties)).not.toContain('source_url');
  });

  it('transmet le JSON Schema à Ollama pour contraindre le décodage', async () => {
    const { complete, calls } = completerServing(GOOD);
    await generateDraft(ITEM, LPDP_ACTU, deps(complete));
    expect((calls[0] as { format: unknown }).format).toBe(LLM_DRAFT_JSON_SCHEMA);
  });

  it('reprend le modèle réellement servi par Ollama, pas celui demandé', async () => {
    const { complete } = completerServing({ response: GOOD, model: 'mistral:7b-instruct-q4_K_M' });
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));
    expect(outcome.kind === 'draft' && outcome.draft.model).toBe('mistral:7b-instruct-q4_K_M');
  });
});

describe('generateDraft — une retentative, puis rejet', () => {
  it('retente UNE fois après une sortie invalide, et réussit', async () => {
    const { complete, calls } = completerServing('Voici la publication : {"title":"x"}', GOOD);
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));

    expect(outcome.kind).toBe('draft');
    expect(outcome.attempts).toBe(2);
    expect(complete).toHaveBeenCalledTimes(2);
    // Le MÊME prompt est resoumis : aucune greffe corrective, aucune trace de l'échec.
    expect((calls[0] as { prompt: string }).prompt).toBe((calls[1] as { prompt: string }).prompt);
  });

  it('rejette après la retentative, sans jamais boucler', async () => {
    const { complete } = completerServing('pas du JSON du tout');
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));

    expect(outcome.kind).toBe('rejected');
    if (outcome.kind !== 'rejected') return;
    expect(outcome.attempts).toBe(MAX_ATTEMPTS);
    expect(complete).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    expect(outcome.reason).toBe('invalid_json');
    // Les deux réponses refusées sont conservées pour l'itération du prompt.
    expect(outcome.rawResponses).toHaveLength(2);
  });

  it('rejette un JSON entouré de prose plutôt que d’en extraire l’objet', async () => {
    const { complete } = completerServing(`Bien sûr ! ${GOOD}`);
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));
    expect(outcome.kind).toBe('rejected');
    expect(outcome.kind === 'rejected' && outcome.reason).toBe('invalid_json');
  });

  it('rejette un champ manquant', async () => {
    const { complete } = completerServing(JSON.stringify({ title: 'x', body: 'y', confidence: 0.5 }));
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));
    expect(outcome.kind === 'rejected' && outcome.reason).toBe('schema_violation');
    expect(outcome.kind === 'rejected' && outcome.message).toContain('question');
  });

  it('rejette une confidence hors bornes que la grammaire ne sait pas contraindre', async () => {
    // Cas réel : le JSON Schema d'Ollama impose `number`, pas l'intervalle [0,1].
    const { complete } = completerServing(JSON.stringify({ ...JSON.parse(GOOD), confidence: 85 }));
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));
    expect(outcome.kind === 'rejected' && outcome.reason).toBe('schema_violation');
  });

  it('rejette un body vide', async () => {
    const { complete } = completerServing(JSON.stringify({ ...JSON.parse(GOOD), body: '   ' }));
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));
    expect(outcome.kind === 'rejected' && outcome.reason).toBe('schema_violation');
  });

  it('n’essaie PAS une seconde fois quand la réponse a été tronquée par le contexte', async () => {
    const { complete } = completerServing({ response: '{"title":"un début', doneReason: 'length' });
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));

    expect(outcome.kind).toBe('rejected');
    expect(complete).toHaveBeenCalledTimes(1);
    expect(outcome.kind === 'rejected' && outcome.message).toContain('OLLAMA_NUM_CTX');
  });

  it('un rejet ne laisse RIEN passer : aucun draft n’est renvoyé', async () => {
    const { complete } = completerServing('{}');
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));
    expect(outcome).not.toHaveProperty('draft');
  });
});

describe('generateDraft — garde-fou anti-reprise littérale', () => {
  // L'extrait de l'ITEM : « Le consortium annonce une norme commune de charge
  // rapide pour 2027. »
  const copie = (body: string): string => JSON.stringify({ ...JSON.parse(GOOD), body });

  it('REJETTE un corps qui recopie l’extrait', async () => {
    const { complete } = completerServing(
      copie('Le consortium annonce une norme commune de charge rapide pour 2027 selon nos informations.'),
    );
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));

    expect(outcome.kind).toBe('rejected');
    if (outcome.kind !== 'rejected') return;
    expect(outcome.reason).toBe('verbatim_copy');
    expect(outcome.message).toContain('mots ordinaires');
    expect(complete).toHaveBeenCalledTimes(MAX_ATTEMPTS);
  });

  it('la retentative existante donne sa seconde chance à un texte recopié', async () => {
    const { complete } = completerServing(
      copie('Le consortium annonce une norme commune de charge rapide pour 2027 selon nos informations.'),
      GOOD,
    );
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));

    expect(outcome.kind).toBe('draft');
    expect(outcome.attempts).toBe(2);
  });

  it('LAISSE PASSER une reformulation qui reprend le titre du produit', async () => {
    const { complete } = completerServing(
      copie('Une norme unique de recharge rapide devrait voir le jour d’ici 2027, à l’initiative du consortium.'),
    );
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));
    expect(outcome.kind).toBe('draft');
    expect(outcome.attempts).toBe(1);
  });

  it('mesure sur le titre AUSSI, pas seulement sur l’extrait', async () => {
    // Le titre de l'ITEM : « Un nouveau protocole de charge rapide en préparation ».
    const { complete } = completerServing(
      copie('Un nouveau protocole de charge rapide en préparation chez plusieurs industriels du secteur.'),
    );
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));
    expect(outcome.kind === 'rejected' && outcome.reason).toBe('verbatim_copy');
  });
});

describe('generateDraft — garde-fou de langue', () => {
  /**
   * Le body corrompu relevé TEL QUEL dans le feed pendant le mini-test réel :
   * phrase française coupée net, message d'erreur interne du modèle en chinois
   * soudé derrière. Structurellement irréprochable — chaîne non vide, bonne
   * longueur, tous les champs présents — donc invisible pour zod, et copié de
   * nulle part, donc invisible pour le garde-fou anti-reprise.
   */
  const CORROMPU = JSON.stringify({
    ...JSON.parse(GOOD),
    body:
      "Est-ce suffisant pour motiver un changement d'设备已停止响应，请尝试再次输入或修改您的问题。" +
      '如果您需要关于智能手机和科技的讨论话题',
  });

  it('REJETTE le body corrompu du mini-test', async () => {
    const { complete } = completerServing(CORROMPU);
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));

    expect(outcome.kind).toBe('rejected');
    if (outcome.kind !== 'rejected') return;
    expect(outcome.reason).toBe('foreign_script');
    expect(outcome.message).toContain('chinois');
    expect(outcome.attempts).toBe(MAX_ATTEMPTS);
    expect(complete).toHaveBeenCalledTimes(MAX_ATTEMPTS);
  });

  it('la retentative EXISTANTE donne sa seconde chance à un draft corrompu', async () => {
    const { complete, calls } = completerServing(CORROMPU, GOOD);
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));

    expect(outcome.kind).toBe('draft');
    expect(outcome.attempts).toBe(2);
    // Aucun traitement particulier : le même prompt est resoumis, comme pour
    // tous les autres rejets.
    expect((calls[0] as { prompt: string }).prompt).toBe((calls[1] as { prompt: string }).prompt);
  });

  it('deux tentatives corrompues → rejet définitif, sans troisième essai', async () => {
    const { complete } = completerServing(CORROMPU);
    await generateDraft(ITEM, LPDP_ACTU, deps(complete));
    expect(complete).toHaveBeenCalledTimes(MAX_ATTEMPTS);
  });

  it('contrôle aussi le title et la question, pas seulement le body', async () => {
    for (const field of ['title', 'question'] as const) {
      const { complete } = completerServing(
        JSON.stringify({ ...JSON.parse(GOOD), [field]: `${JSON.parse(GOOD)[field]} 设备已停止` }),
      );
      const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));
      expect(outcome.kind === 'rejected' && outcome.reason, field).toBe('foreign_script');
      expect(outcome.kind === 'rejected' && outcome.message, field).toContain(field);
    }
  });

  it('LAISSE PASSER un draft français bourré de termes tech anglais', async () => {
    const { complete } = completerServing(
      JSON.stringify({
        ...JSON.parse(GOOD),
        body: 'Ce flagship embarque un display OLED et un Snapdragon X2 Elite pensé pour le gaming.',
      }),
    );
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));
    expect(outcome.kind).toBe('draft');
    expect(outcome.attempts).toBe(1);
  });

  it('la langue est contrôlée AVANT la reprise littérale', async () => {
    // Un texte à la fois recopié et corrompu doit sortir en `foreign_script` :
    // annoncer « reprise littérale » sur du chinois dirait n'importe quoi.
    const { complete } = completerServing(
      JSON.stringify({
        ...JSON.parse(GOOD),
        body: 'Le consortium annonce une norme commune de charge rapide pour 2027 设备已停止响应，请尝试再次输入。',
      }),
    );
    const outcome = await generateDraft(ITEM, LPDP_ACTU, deps(complete));
    expect(outcome.kind === 'rejected' && outcome.reason).toBe('foreign_script');
  });

  it('n’ajoute aucun garde-fou aux champs techniques du draft estampillé', async () => {
    // `source_url` vient du SourceItem, pas du modèle : le contrôle de langue
    // ne doit pas s'y appliquer.
    const item = { ...ITEM, url: 'https://www.numerama.com/charge-rapide?ref=中文', source: 'Numerama' };
    const { complete } = completerServing(GOOD);
    const outcome = await generateDraft(item, LPDP_ACTU, deps(complete));
    expect(outcome.kind).toBe('draft');
  });
});

describe('generateDraft — panne d’Ollama', () => {
  it('LAISSE remonter une panne d’infrastructure au lieu de la maquiller en rejet', async () => {
    // Un service arrêté n'est pas « cet article n'a pas été retenu » : le
    // confondre ferait passer une centaine d'items pour filtrés sans qu'aucun
    // n'ait été tenté.
    const complete = vi.fn(async () => {
      throw new OllamaError('network_error', 'Ollama injoignable');
    });
    await expect(generateDraft(ITEM, LPDP_ACTU, deps(complete))).rejects.toThrowError(OllamaError);
    expect(complete).toHaveBeenCalledTimes(1);
  });
});
