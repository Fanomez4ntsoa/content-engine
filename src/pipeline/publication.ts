import { buildPostPayload, type PostInput, type PostPayload } from '../contract.js';
import { idempotencyKeyForBody } from '../idempotency.js';
import type { Draft } from '../generation/draft.js';
import type { Persona } from '../editorial/persona.js';
import type { SourceItem } from '../sources/source-item.js';
import type { PipelineConfig } from './settings.js';

/**
 * Draft (CE-Lot 3) → publication prête à déposer.
 *
 * Ce module ASSEMBLE, il n'envoie rien : le client Gateway n'est pas importé
 * ici, et ne le sera qu'au CE-Lot 4c.
 */

export interface Publication {
  item: SourceItem;
  persona: Persona;
  /** Score de pertinence qui a valu sa sélection à l'article. */
  score: number;
  draft: Draft;
  /** Corps publié, attribution comprise. C'est ce que le lecteur verra. */
  body: string;
  /** Entrée telle qu'elle sera passée à `depositPost()` au CE-Lot 4c. */
  input: PostInput;
  payload: PostPayload;
  /**
   * Le corps sérialisé UNE SEULE FOIS (CLAUDE.md C.2).
   *
   * C'est cette chaîne exacte qui devra être signée et envoyée. Elle est
   * conservée ici pour que le 4c n'ait rien à re-sérialiser, et pour qu'un test
   * puisse vérifier que le chemin du client Gateway reproduit les mêmes octets.
   */
  rawBody: string;
  idempotencyKey: string;
}

/**
 * Ligne d'attribution visible, exigée par le contrat §8.
 *
 * « Le Content Engine est responsable d'intégrer toute mention de source
 * lisible directement dans `body` » — ni dans `source`, ni dans `meta`, qui ne
 * sont que journalisés côté serveur. C'est le texte du post qui compte.
 *
 * Le modèle, lui, a l'interdiction d'écrire la moindre attribution (règle n°4
 * du prompt) et ne connaît même pas le nom du média (CLAUDE.md D.9) : la
 * mention est composée ICI, mécaniquement, à partir de faits de la collecte.
 */
export function attributionLine(item: SourceItem, config: PipelineConfig): string {
  return config.attribution_format
    .replaceAll('{source_name}', item.source)
    .replaceAll('{source_url}', item.url);
}

/**
 * Compose le corps publié : titre, texte, question, attribution.
 *
 * La question est publiée SÉPARÉE du corps parce que le prompt interdit au
 * modèle de la fondre dedans — c'est ce qui amorce la discussion, elle doit se
 * lire d'un coup d'œil en fin de post.
 */
export function composeBody(draft: Draft, item: SourceItem, config: PipelineConfig): string {
  return [draft.title, draft.body, draft.question, attributionLine(item, config)].join('\n\n');
}

export interface PublicationInput {
  item: SourceItem;
  persona: Persona;
  score: number;
  draft: Draft;
  config: PipelineConfig;
}

/** Assemble la publication. Aucun appel réseau, aucune écriture. */
export function assemblePublication({ item, persona, score, draft, config }: PublicationInput): Publication {
  const body = composeBody(draft, item, config);

  const input: PostInput = {
    // L'agent est celui de la persona GAGNANTE, pas celui du `.env` : c'est sous
    // son compte que le post paraîtra.
    agent_slug: persona.slug,
    body,
    privacy: config.privacy,
    source: {
      url: item.url,
      publisher: item.source,
      license: config.source_license,
    },
    meta: {
      source_item_id: item.id,
      persona: persona.slug,
      relevance_score: Number(score.toFixed(4)),
      model: draft.model,
      generated_at: draft.generated_at,
    },
  };

  // Exactement le chemin du client Gateway : même construction, même
  // sérialisation, même dérivation de clé. Un test verrouille l'égalité.
  const payload = buildPostPayload(input, persona.slug);
  const rawBody = JSON.stringify(payload);

  return {
    item,
    persona,
    score,
    draft,
    body,
    input,
    payload,
    rawBody,
    idempotencyKey: idempotencyKeyForBody(rawBody),
  };
}
