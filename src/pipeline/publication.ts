import { buildPostPayload, type PostInput, type PostPayload } from '../contract.js';
import { idempotencyKeyForBody } from '../idempotency.js';
import type { Draft } from '../generation/draft.js';
import type { Persona } from '../editorial/persona.js';
import type { SourceItem } from '../sources/source-item.js';
import type { Illustration } from '../illustration/pexels.js';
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
  /**
   * Corps publié. C'est ce que le lecteur verra — SANS l'attribution, qui
   * voyage désormais en champ structuré (`input.source`) et que la plateforme
   * rend en lien cliquable sous le post.
   */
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
 * Compose le corps publié : titre, texte, question. RIEN D'AUTRE.
 *
 * ─── Ce que la révision §8 change ───────────────────────────────────────
 * Jusqu'ici, une quatrième ligne « Source : Frandroid — https://… » était
 * collée ici même, parce que le contrat faisait porter l'attribution visible
 * sur le `body`. Elle est RETIRÉE : l'attribution voyage désormais en champ
 * structuré (`source.publisher` + `source.url`) et la plateforme la rend en
 * lien cliquable sous le post. L'endpoint, lui, ne change pas.
 *
 * ⚠️ Ce retrait et l'envoi du champ structuré sont ATOMIQUES — ils doivent
 * rester dans le même changement :
 *  - retirer d'ici sans envoyer `source` → contenu repris SANS source ;
 *  - envoyer `source` sans retirer d'ici → attribution affichée DEUX FOIS.
 * Ne pas « réintroduire l'attribution au cas où » : ce serait le doublon.
 *
 * Et un pré-requis que rien ici ne peut vérifier : le Gateway doit déjà avoir
 * la révision. Sinon il répond 201 en jetant `source`, et le post paraît sans
 * aucune attribution. Voir CLAUDE.md D.21 — Laravel se déploie d'abord.
 *
 * La question reste SÉPARÉE du corps parce que le prompt interdit au modèle de
 * la fondre dedans — c'est ce qui amorce la discussion, elle doit se lire d'un
 * coup d'œil en fin de post.
 *
 * Le modèle, lui, garde l'interdiction d'écrire la moindre attribution (règle
 * n°4 du prompt) et ne connaît toujours pas le nom du média (CLAUDE.md D.9).
 * L'interdiction vaut plus que jamais : ce qu'il écrirait ferait doublon avec
 * le lien rendu par la plateforme.
 */
export function composeBody(draft: Draft): string {
  return [draft.title, draft.body, draft.question].join('\n\n');
}

export interface PublicationInput {
  item: SourceItem;
  persona: Persona;
  score: number;
  draft: Draft;
  config: PipelineConfig;
  /**
   * Illustration Pexels, ou son absence (Visuel Lot 3b, contrat §8bis).
   *
   * OPTIONNELLE de bout en bout : `null` ou omise assemble un payload sans le
   * champ `image`, parfaitement valide. Aucun post n'est jamais bloqué faute de
   * photo — le texte est le contenu, l'image un ornement (§8bis.3).
   */
  image?: Illustration | null;
}

/** Assemble la publication. Aucun appel réseau, aucune écriture. */
export function assemblePublication({ item, persona, score, draft, config, image }: PublicationInput): Publication {
  const body = composeBody(draft);

  const input: PostInput = {
    // L'agent est celui de la persona GAGNANTE, pas celui du `.env` : c'est sous
    // son compte que le post paraîtra.
    agent_slug: persona.slug,
    body,
    privacy: config.privacy,
    // Attribution structurée (contrat §8.2) — la SEULE porteuse de la source
    // depuis la v2. `publisher` et `url` viennent tels quels du SourceItem
    // collecté : ce sont des faits de la collecte, jamais une production du
    // modèle, qui n'a même pas connaissance du nom du média (CLAUDE.md D.9).
    source: {
      url: item.url,
      publisher: item.source,
      license: config.source_license,
    },
    ...(image === null || image === undefined
      ? {}
      : {
          // Illustration (contrat §8bis.1). `url` et `photographer` sont
          // SOLIDAIRES : le crédit est une obligation de la licence Pexels, et
          // la plateforme refuse d'afficher une image dont il manque. Ils
          // partent donc du même objet ou ne partent pas.
          //
          // ⚠️ Cette URL ne vient JAMAIS de l'article source (contrat §8bis.0) :
          // elle sort d'une recherche par mots-clés dans une banque libre de
          // droits. Reproduire l'image d'un éditeur de presse est le risque de
          // contrefaçon qui a fait fermer `media`. `ImageSchema` le verrouille
          // en exigeant l'hôte du CDN Pexels.
          image: { url: image.url, photographer: image.photographer },
        }),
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
