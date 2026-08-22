import { z } from 'zod';

/**
 * Le draft — sortie du CE-Lot 3.
 *
 * DEUX SCHÉMAS, PAS UN. La distinction est le garde-fou central de ce fichier :
 *
 *  - `LlmDraftSchema` : ce que le modèle a le DROIT de produire. C'est aussi ce
 *    qui part dans le `format` d'Ollama pour contraindre le décodage.
 *  - `DraftSchema` : la sortie du lot. On y estampille `content_type`,
 *    `source_url` et la traçabilité DEPUIS le SourceItem.
 *
 * Pourquoi ne pas laisser le modèle produire `source_url` : il la recopierait de
 * mémoire, donc parfois de travers. Le contrat §8 fait porter l'attribution de
 * source sur nous ; une URL hallucinée serait une attribution fausse. La seule
 * URL digne de confiance est celle que la collecte a réellement lue.
 */

export const CONTENT_TYPES = ['news'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

/**
 * Garde-fous de longueur.
 *
 * Le contrat autorise un `body` de 1 à 5000 caractères. On coupe TRÈS en
 * dessous : ceci est une publication de communauté, un ou deux paragraphes, et
 * la ligne d'attribution de source ajoutée à la publication (CE-Lot 4) doit
 * encore tenir sous la limite du contrat.
 *
 * `BODY_MAX_LENGTH` est un PLAFOND et rien d'autre. Le template ne donne plus
 * de longueur à viser : une cible chiffrée poussait le modèle à broder pour
 * l'atteindre, ce qui contredisait frontalement la consigne « n'invente rien ». Ce sont des seuils éditoriaux, pas des
 * seuils du contrat — une seule ligne à changer s'ils se révèlent mal calibrés.
 */
export const TITLE_MAX_LENGTH = 120;
export const BODY_MAX_LENGTH = 1800;
export const QUESTION_MAX_LENGTH = 220;

/** Ce que le modèle produit. Rien d'autre ne lui est demandé. */
export const LlmDraftSchema = z
  .object({
    title: z.string().trim().min(1).max(TITLE_MAX_LENGTH),
    body: z.string().trim().min(1).max(BODY_MAX_LENGTH),
    question: z.string().trim().min(1).max(QUESTION_MAX_LENGTH),
    /** Auto-évaluation du modèle. Servira au filtrage éditorial du CE-Lot 4. */
    confidence: z.number().min(0).max(1),
  })
  .strict();

export type LlmDraft = z.infer<typeof LlmDraftSchema>;

/**
 * Le même contrat, en JSON Schema, pour le champ `format` d'Ollama.
 *
 * POURQUOI DEUX ÉCRITURES. Ollama convertit ce schéma en grammaire et contraint
 * le décodage : le modèle devient INCAPABLE d'omettre un champ, d'inventer une
 * clé ou d'entourer sa réponse de prose. C'est ce qui désamorce l'essentiel du
 * piège « JSON malformé » — mais la grammaire ne sait pas contraindre « body non
 * vide » ni « confidence dans [0,1] ». D'où zod derrière, systématiquement.
 * Le test `draft.test.ts` verrouille l'accord des deux écritures.
 *
 * Pas de `maxLength` ici volontairement : s'il était appliqué par la grammaire,
 * il couperait le texte en plein mot au lieu de rejeter. La longueur est l'affaire
 * de zod, qui rejette proprement.
 *
 * L'ORDRE DES CLÉS COMPTE : la grammaire fait produire les champs dans cet
 * ordre. `confidence` en dernier, pour que le modèle s'auto-évalue une fois le
 * texte écrit et non avant.
 */
export const LLM_DRAFT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    body: { type: 'string' },
    question: { type: 'string' },
    confidence: { type: 'number' },
  },
  required: ['title', 'body', 'question', 'confidence'],
  additionalProperties: false,
} as const;

/** La sortie du lot : ce que le modèle a écrit, plus ce que nous savons de source sûre. */
export const DraftSchema = z
  .object({
    content_type: z.enum(CONTENT_TYPES),
    title: z.string().min(1).max(TITLE_MAX_LENGTH),
    body: z.string().min(1).max(BODY_MAX_LENGTH),
    question: z.string().min(1).max(QUESTION_MAX_LENGTH),
    /** Estampillé depuis le SourceItem, jamais produit par le modèle. */
    source_url: z.string().url(),
    confidence: z.number().min(0).max(1),
    /** Traçabilité : sans elle, un draft ne peut plus être relié à son article. */
    source_item_id: z.string().uuid(),
    source_name: z.string().min(1),
    persona: z.string().min(1),
    /** Modèle réellement utilisé, tel que rapporté par Ollama. */
    model: z.string().min(1),
    generated_at: z.string().datetime(),
  })
  .strict();

export type Draft = z.infer<typeof DraftSchema>;

export type RejectionReason =
  | 'invalid_json' // la réponse n'est pas du JSON : prose autour, troncature, guillemets cassés
  | 'schema_violation' // du JSON, mais pas celui-là : champ manquant, vide, hors bornes
  | 'foreign_script' // conforme au schéma, mais pas écrit en alphabet latin (cf. language.ts)
  | 'verbatim_copy'; // conforme au schéma, mais recopié de la source (cf. verbatim.ts)

/**
 * Un draft refusé. Levée par le parsing, rattrapée par le générateur.
 *
 * `raw` est conservé ENTIER : c'est la seule pièce à conviction pour comprendre
 * pourquoi un modèle a dérapé, et c'est là que se joue l'itération du prompt.
 */
export class DraftRejected extends Error {
  readonly reason: RejectionReason;
  readonly raw: string;

  constructor(reason: RejectionReason, message: string, raw: string) {
    super(message);
    this.name = 'DraftRejected';
    this.reason = reason;
    this.raw = raw;
  }
}

/**
 * Réponse brute du modèle → draft validé, ou rejet.
 *
 * PARSING STRICT, AUCUN SAUVETAGE. Une réponse du type
 * `Voici la publication : { ... }` est REJETÉE, pas rattrapée. Extraire le JSON
 * d'un texte à la regex, c'est réparer au jugé une sortie qu'on n'a pas comprise :
 * on ne saurait jamais si le modèle a produit un objet ou deux, ni lequel était
 * le bon. Mieux vaut une retentative propre.
 *
 * `JSON.parse` tolère déjà les blancs de tête et de queue — on ne « nettoie »
 * donc rien avant lui.
 */
export function parseLlmDraft(raw: string): LlmDraft {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (cause) {
    throw new DraftRejected(
      'invalid_json',
      `Réponse non parsable en JSON : ${(cause as Error).message}`,
      raw,
    );
  }

  const result = LlmDraftSchema.safeParse(parsed);
  if (!result.success) {
    throw new DraftRejected('schema_violation', result.error.issues.map(describeIssue).join(' · '), raw);
  }
  return result.data;
}

function describeIssue(issue: z.ZodIssue): string {
  const path = issue.path.length > 0 ? issue.path.join('.') : '(racine)';
  return `${path}: ${issue.message}`;
}

export interface StampInput {
  llm: LlmDraft;
  contentType: ContentType;
  personaSlug: string;
  sourceItemId: string;
  sourceName: string;
  sourceUrl: string;
  model: string;
  generatedAt: Date;
}

/**
 * Assemble le draft final : texte du modèle + faits connus de la collecte.
 *
 * Revalidé par `DraftSchema` bien que `llm` soit déjà validé : l'estampille
 * apporte des données extérieures (une URL de SourceItem, un slug de persona)
 * qui n'ont, elles, encore rien prouvé.
 */
export function stampDraft(input: StampInput): Draft {
  const candidate = {
    content_type: input.contentType,
    title: input.llm.title.trim(),
    body: input.llm.body.trim(),
    question: input.llm.question.trim(),
    source_url: input.sourceUrl,
    confidence: input.llm.confidence,
    source_item_id: input.sourceItemId,
    source_name: input.sourceName,
    persona: input.personaSlug,
    model: input.model,
    generated_at: input.generatedAt.toISOString(),
  };

  const result = DraftSchema.safeParse(candidate);
  if (!result.success) {
    throw new DraftRejected(
      'schema_violation',
      `Estampille invalide — ${result.error.issues.map(describeIssue).join(' · ')}`,
      JSON.stringify(candidate),
    );
  }
  return result.data;
}
