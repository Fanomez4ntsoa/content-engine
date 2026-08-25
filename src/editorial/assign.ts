import type { Persona } from './persona.js';
import type { PersonaScore, ScoringConfig } from './scoring.js';
import { scoreItem } from './scoring.js';
import type { SourceItem } from '../sources/source-item.js';

/**
 * Attribution d'un article à AU PLUS UNE persona — l'option A.
 *
 * Un article = une persona = un post au maximum. Deux personas qui publient le
 * même article sous deux plumes différentes, ce sont deux posts que le lecteur
 * lit comme un doublon — et deux places prises sur les cinq du `daily_cap`.
 *
 * Sous le seuil, l'article n'est attribué à personne : c'est là que le bruit des
 * flux généralistes (cinéma, sport, espace, automobile) est écarté.
 */

export type RejectionReason =
  /**
   * Correctif 3 — l'objet nommé n'est pas un téléphone (ordinateur portable).
   *
   * Motif SÉPARÉ de `out_of_domain`, et non un cas particulier : un article de
   * Galaxy Book est bien DANS le domaine (il nomme « Galaxy »), c'est son sujet
   * qui est hors périmètre. Les confondre ferait lire « ne parle pas de
   * téléphone » sur un article qui en parle beaucoup.
   */
  | 'off_scope'
  /** Aucun mot du domaine : l'article ne parle pas de téléphone. */
  | 'out_of_domain'
  /** Dans le domaine, mais aucune persona n'atteint le seuil. */
  | 'below_threshold'
  /** Trop vieux pour être publié, quel que soit le sujet. */
  | 'stale';

export interface Assignment {
  item: SourceItem;
  /** La persona gagnante, ou `null` si l'article est écarté. */
  winner: Persona | null;
  /** Le score de la gagnante, ou le meilleur score obtenu si l'article est écarté. */
  best: PersonaScore;
  /** Tous les scores, dans l'ordre de déclaration des personas. */
  scores: PersonaScore[];
  reason: RejectionReason | null;
}

/**
 * Départage : le meilleur score l'emporte.
 *
 * À égalité stricte, la persona déclarée EN PREMIER dans `config/personas.json`
 * gagne. Un départage arbitraire mais fixe vaut mieux qu'un ordre dépendant du
 * moteur de tri : le scoring doit être reproductible d'une exécution à l'autre.
 */
export function assign(
  item: SourceItem,
  personas: Persona[],
  config: ScoringConfig,
  now: Date,
): Assignment {
  const scores = personas.map((persona) => scoreItem(item, persona, config, now));

  let best = scores[0] as PersonaScore;
  for (const candidate of scores) {
    if (candidate.score > best.score) best = candidate;
  }

  if (best.score >= config.threshold) {
    const winner = personas.find((p) => p.slug === best.persona) as Persona;
    return { item, winner, best, scores, reason: null };
  }

  // Le périmètre d'abord : c'est le motif le plus fort — il dit que l'article
  // ne sera JAMAIS publiable, là où « sous le seuil » ou « trop vieux » ne
  // disent que « pas celui-ci, pas maintenant ».
  const reason: RejectionReason =
    best.off_scope !== null
      ? 'off_scope'
      : !best.in_domain
        ? 'out_of_domain'
        : best.freshness === 0
          ? 'stale'
          : 'below_threshold';

  return { item, winner: null, best, scores, reason };
}

export interface SortReport {
  assignments: Assignment[];
  /** Nombre d'articles attribués, par slug de persona. */
  byPersona: Map<string, Assignment[]>;
  /** Articles écartés, par motif. */
  rejected: Assignment[];
}

/** Trie un lot d'articles. Aucun effet de bord : ni base, ni LLM, ni réseau. */
export function sortItems(
  items: SourceItem[],
  personas: Persona[],
  config: ScoringConfig,
  now: Date,
): SortReport {
  const assignments = items.map((item) => assign(item, personas, config, now));
  const byPersona = new Map<string, Assignment[]>(personas.map((p) => [p.slug, []]));

  for (const assignment of assignments) {
    if (assignment.winner === null) continue;
    (byPersona.get(assignment.winner.slug) as Assignment[]).push(assignment);
  }

  // Les mieux notés d'abord : c'est dans cet ordre que le CE-Lot 4b puisera
  // pour remplir les places du `daily_cap`.
  for (const list of byPersona.values()) list.sort((a, b) => b.best.score - a.best.score);

  return {
    assignments,
    byPersona,
    rejected: assignments.filter((a) => a.winner === null),
  };
}
