import type { SourceItem } from '../sources/source-item.js';
import { DraftRejected, LLM_DRAFT_JSON_SCHEMA, parseLlmDraft, stampDraft, type Draft, type RejectionReason } from './draft.js';
import type { PersonaProfile } from './persona.js';
import { buildPrompt } from './prompt.js';
import { describeForeignScript, findForeignScriptInDraft } from './language.js';
import { longestVerbatimRun, MAX_VERBATIM_RUN } from './verbatim.js';
import type { Completer } from './ollama-client.js';

/**
 * SourceItem + PersonaProfile → draft validé.
 *
 * Le profil est un PARAMÈTRE, jamais une constante lue ici : c'est toute la
 * décision « PersonaProfile → génération » de SESSION.md. Le CE-Lot 4 passera
 * d'autres profils à cette même fonction.
 */

/**
 * Un essai, une retentative, puis rejet. PLAFOND DUR.
 *
 * Pourquoi une seule. Le `format` d'Ollama contraint le décodage par une
 * grammaire : les échecs de STRUCTURE (champ manquant, prose autour du JSON)
 * deviennent quasi impossibles. Ce qui reste est sémantique — corps vide, texte
 * trop long, refus du modèle — et surtout STOCHASTIQUE : la température n'est pas
 * nulle, un second tirage a de vraies chances de passer, pour ~15 s de GPU.
 *
 * Au-delà d'un essai, ce n'est plus du bruit mais un problème systématique
 * (prompt cassé, modèle inadapté, contexte saturé) : insister brûlerait du GPU
 * sans rien changer, et masquerait la vraie cause. On rejette, bruyamment.
 *
 * La retentative resoumet le MÊME prompt tel quel. Ni « répare ton JSON » ni
 * greffe corrective : on ne sait pas ce que le modèle a compris de travers, et
 * lui montrer sa sortie ratée l'ancre souvent dedans.
 */
export const MAX_ATTEMPTS = 2;

export interface GenerationDeps {
  /** Le client Ollama, ou son mock en test. */
  complete: Completer;
  /** Template déjà chargé — le générateur ne touche pas au disque. */
  template: string;
  /** Injectable pour rendre `generated_at` déterministe en test. */
  now?: () => Date;
}

export interface GenerationSuccess {
  kind: 'draft';
  draft: Draft;
  attempts: number;
  prompt: string;
  durationMs: number | null;
  evalCount: number | null;
}

export interface GenerationRejected {
  kind: 'rejected';
  attempts: number;
  reason: RejectionReason;
  message: string;
  /** Chaque réponse brute refusée, dans l'ordre. Matière première de l'itération du prompt. */
  rawResponses: string[];
  prompt: string;
}

export type GenerationOutcome = GenerationSuccess | GenerationRejected;

/**
 * Génère un draft. Ne contacte JAMAIS le Gateway (CE-Lot 3, cf. CLAUDE.md D.4).
 *
 * Deux natures d'échec, traitées différemment, et c'est délibéré :
 *
 *  - un draft refusé rend un `GenerationOutcome` de type `rejected`. C'est une
 *    issue éditoriale NORMALE, que le pipeline du CE-Lot 4 devra compter item
 *    par item sans s'arrêter.
 *  - une panne d'Ollama (service arrêté, 404 sur le modèle, timeout) LÈVE une
 *    `OllamaError`. C'est une panne d'infrastructure : la traiter comme un rejet
 *    ferait passer une centaine d'items « non retenus » alors que rien n'a
 *    seulement été tenté.
 */
export async function generateDraft(
  item: SourceItem,
  persona: PersonaProfile,
  deps: GenerationDeps,
): Promise<GenerationOutcome> {
  const prompt = buildPrompt(item, persona, deps.template);
  const now = deps.now ?? (() => new Date());
  const rawResponses: string[] = [];
  let last: DraftRejected | undefined;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const completion = await deps.complete({ prompt, format: LLM_DRAFT_JSON_SCHEMA });
    rawResponses.push(completion.response);

    try {
      const llm = parseLlmDraft(completion.response);
      assertLatinScript(llm, completion.response);
      assertNotExtractive(item, llm.body, completion.response);
      const draft = stampDraft({
        llm,
        contentType: persona.contentType,
        personaSlug: persona.slug,
        sourceItemId: item.id,
        sourceName: item.source,
        sourceUrl: item.url,
        model: completion.model,
        generatedAt: now(),
      });

      return {
        kind: 'draft',
        draft,
        attempts: attempt,
        prompt,
        durationMs: completion.durationMs,
        evalCount: completion.evalCount,
      };
    } catch (cause) {
      if (!(cause instanceof DraftRejected)) throw cause;
      last = cause;
      // `done_reason: "length"` : la réponse a été coupée par la fenêtre de
      // contexte. Retenter à l'identique la recouperait — autant le dire tout de suite.
      if (completion.doneReason === 'length') {
        return {
          kind: 'rejected',
          attempts: attempt,
          reason: cause.reason,
          message:
            'Réponse tronquée par la fenêtre de contexte (done_reason = "length") — augmenter OLLAMA_NUM_CTX.',
          rawResponses,
          prompt,
        };
      }
    }
  }

  /* c8 ignore next */
  const rejection = last ?? new DraftRejected('schema_violation', 'Aucune réponse exploitable.', '');
  return {
    kind: 'rejected',
    attempts: MAX_ATTEMPTS,
    reason: rejection.reason,
    message: rejection.message,
    rawResponses,
    prompt,
  };
}

/**
 * Rejette un draft dont un champ visible n'est pas écrit en alphabet latin.
 *
 * Placé APRÈS la validation de schéma et AVANT la mesure de reprise littérale,
 * dans cet ordre précis :
 *
 *  - après zod, parce qu'il n'y a rien à contrôler dans un champ qui n'existe
 *    pas ou qui n'est pas une chaîne ;
 *  - avant `verbatim.ts`, parce qu'un texte corrompu rend une mesure de reprise
 *    dénuée de sens — du chinois n'est copié d'aucun extrait français, son
 *    score est nul, et le journal annoncerait « reprise : 0 » sur le draft
 *    le plus abîmé du lot. Le premier garde-fou franchi doit être celui qui dit
 *    la vérité sur ce qui ne va pas.
 *
 * Le rejet emprunte le chemin commun : un `DraftRejected`, donc la retentative
 * existante, puis l'abandon de l'article si la seconde tentative est corrompue
 * elle aussi. Aucun traitement particulier — c'est exactement ce que fait
 * `verbatim.ts`, et pour la même raison : l'appelant compte des rejets, il n'a
 * pas à connaître leur nature.
 */
function assertLatinScript(llm: { title: string; body: string; question: string }, raw: string): void {
  const finding = findForeignScriptInDraft(llm);
  if (finding !== null) {
    throw new DraftRejected('foreign_script', describeForeignScript(finding), raw);
  }
}

/**
 * Rejette un corps qui recopie la source au-delà du seuil toléré.
 *
 * Placé APRÈS la validation de schéma et AVANT l'estampille : inutile de
 * mesurer une reprise littérale sur un draft qui n'est déjà pas conforme, et
 * hors de question d'estampiller un texte recopié.
 *
 * La mesure porte sur `title + excerpt` — toute la matière que le modèle a
 * reçue — et sur le seul `body`. Le titre produit n'est pas contrôlé : il est
 * court par nature, et le prompt lui impose déjà d'être reformulé. Limite
 * assumée, à revoir si un titre recopié apparaît en pratique.
 */
function assertNotExtractive(item: SourceItem, body: string, raw: string): void {
  const run = longestVerbatimRun(`${item.title} ${item.excerpt}`, body);
  if (run.score > MAX_VERBATIM_RUN) {
    throw new DraftRejected(
      'verbatim_copy',
      `Reprise littérale de ${run.score} mots ordinaires (${run.length} mots en tout) : « ${run.run} »`,
      raw,
    );
  }
}
