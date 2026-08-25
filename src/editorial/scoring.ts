import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { findOffScope, type ScopeFinding } from './scope.js';
import type { Persona } from './persona.js';
import type { SourceItem } from '../sources/source-item.js';

/**
 * Scoring de pertinence d'un article POUR UNE PERSONA.
 *
 * PRINCIPE : un article n'est pas pertinent dans l'absolu, il l'est pour
 * quelqu'un. « Fairphone 6+ » est excellent pour la persona réparation et sans
 * intérêt pour la persona haut de gamme — un score unique par article ne saurait
 * pas dire ça.
 *
 * DÉTERMINISTE ET EN CODE. Aucun LLM n'est appelé ici, et ce n'est pas un détail
 * d'implémentation : `SESSION.md` documente que le `confidence` rendu par le
 * modèle vaut 0,8 sur absolument tous les articles, y compris hors sujet. Une
 * machine qui s'auto-évalue mal ne peut pas être son propre filtre.
 *
 * Le score final est le PRODUIT de deux composantes, chacune dans [0, 1] :
 *
 *     score = match(centres d'intérêt) × freshness(published_at)
 *
 * Produit et non somme pondérée : un article parfaitement dans le sujet mais
 * vieux d'une semaine ne doit PAS être publié. Avec une somme, le sujet seul
 * suffirait à le faire passer ; avec un produit, la fraîcheur peut annuler.
 */

export const ScoringConfigSchema = z
  .object({
    _comment: z.string().optional(),
    /**
     * Poids du titre par rapport à l'extrait. Le titre est ce que la rédaction a
     * choisi comme sujet ; l'extrait mentionne beaucoup de choses en passant.
     */
    title_weight: z.number().positive(),
    excerpt_weight: z.number().positive(),
    /**
     * Point de demi-saturation de `raw → match` : match = raw / (raw + half_point).
     * Rendements décroissants — l'écart entre 1 et 3 signaux compte, celui entre
     * 9 et 12 non. Aucune falaise, et un signal isolé ne peut jamais suffire.
     */
    half_point: z.number().positive(),
    /** En deçà, l'article est frais à plein (freshness = 1). */
    fresh_hours: z.number().positive(),
    /** Au-delà, freshness = 0 : l'article ne peut plus passer, quel que soit son sujet. */
    max_age_hours: z.number().positive(),
    /** Fraîcheur attribuée quand `published_at` est nul — voir `freshness()`. */
    undated_freshness: z.number().min(0).max(1),
    /** Score minimal pour qu'une persona ait le droit de publier l'article. */
    threshold: z.number().min(0).max(1),
    /**
     * Vocabulaire du domaine, COMMUN aux personas. Un article qui ne contient
     * aucun de ces termes n'est le sujet de personne : la plateforme parle de
     * téléphones. C'est ce qui écarte le cinéma, le sport, l'automobile et
     * l'espace sans avoir à les énumérer persona par persona.
     */
    domain_terms: z.array(z.string().min(2)).min(1),
    /**
     * Correctif 3 — LE PÉRIMÈTRE. Marqueurs qui désignent un objet qui n'est
     * PAS un téléphone (ordinateurs portables). Ils s'AJOUTENT à
     * `domain_terms`, ils ne le remplacent pas : la liste blanche dit de quoi
     * on parle, celle-ci retire les cas où l'objet nommé n'en est pas un.
     *
     * Voir `scope.ts` pour la règle et pour ce qu'il ne faut surtout pas y
     * mettre — « portable » seul (c'est un téléphone en français) et
     * « tablette » (trop proche du mobile). Une liste vide désactive la règle.
     */
    off_scope_terms: z.array(z.string().min(2)),
  })
  .strict()
  .refine((c) => c.max_age_hours > c.fresh_hours, {
    message: 'max_age_hours doit être strictement supérieur à fresh_hours.',
  });

export type ScoringConfig = z.infer<typeof ScoringConfigSchema>;

export const DEFAULT_SCORING_PATH = resolve(process.cwd(), 'config/scoring.json');

export function loadScoringConfig(path = DEFAULT_SCORING_PATH): ScoringConfig {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`Configuration du scoring introuvable : ${path}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new Error(`Configuration du scoring illisible (JSON invalide) : ${path} — ${(cause as Error).message}`);
  }

  const result = ScoringConfigSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`Configuration du scoring invalide : ${path}\n${result.error.message}`);
  }
  return result.data;
}

/**
 * Réduit un texte à une suite de mots comparables, encadrée d'espaces.
 *
 * Accents retirés (`réparé` → `repare`), casse repliée, tout ce qui n'est ni
 * lettre ni chiffre devient un séparateur — `l'IA` donne ` l ia `, `192.168.1.1`
 * donne ` 192 168 1 1 `. Les espaces aux extrémités permettent de chercher un
 * terme entier sans expression rationnelle à rallonge.
 */
export function normalizeText(raw: string): string {
  const folded = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return folded === '' ? ' ' : ` ${folded} `;
}

/**
 * Le terme apparaît-il comme mot entier dans le texte normalisé ?
 *
 * Le pluriel français simple est toléré (`smartphone` trouve `smartphones`,
 * `bijou` trouverait `bijoux`) parce que l'alternative — écrire chaque forme
 * dans la configuration — double la liste sans rien apprendre. AUCUNE
 * dérivation au-delà : `réparation` ne trouve pas `réparable`. La morphologie
 * est de la donnée, elle se déclare dans `config/personas.json` ; le code ne
 * devine pas.
 */
export function containsTerm(normalizedText: string, term: string): boolean {
  const needle = normalizeText(term).trim();
  if (needle === '') return false;
  return new RegExp(` ${needle}(s|x)? `).test(normalizedText);
}

export interface TermHit {
  term: string;
  weight: number;
  in_title: boolean;
  in_excerpt: boolean;
  /** Points apportés au score brut par ce terme. */
  points: number;
}

export interface PersonaScore {
  persona: string;
  /** Correspondance aux centres d'intérêt, dans [0, 1[. */
  match: number;
  /** Fraîcheur, dans [0, 1]. */
  freshness: number;
  /** `match × freshness`. */
  score: number;
  /** Somme pondérée des termes trouvés, avant saturation. */
  raw: number;
  hits: TermHit[];
  /** Âge en heures à l'instant du scoring, ou `null` si l'article n'est pas daté. */
  age_hours: number | null;
  /** `false` quand l'article ne contient aucun terme du domaine : le score est alors nul. */
  in_domain: boolean;
  /**
   * Renseigné quand l'article est hors périmètre (Correctif 3) : le score est
   * alors nul, quel que soit le sujet et quelle que soit la fraîcheur.
   *
   * DISTINCT de `in_domain`. L'article du Galaxy Book6 Edge est dans le domaine
   * — il nomme « Galaxy », qui est bien un mot de `domain_terms` — et pourtant
   * hors périmètre : l'objet nommé est un ordinateur. Confondre les deux
   * rendrait le motif de rejet illisible.
   */
  off_scope: ScopeFinding | null;
}

/** L'article contient-il au moins un mot du domaine ? */
export function inDomain(item: SourceItem, config: ScoringConfig): boolean {
  const text = normalizeText(`${item.title} ${item.excerpt}`);
  return config.domain_terms.some((term) => containsTerm(text, term));
}

/** Âge en heures, borné à zéro : un flux qui date un article dans le futur ne gagne rien. */
export function ageInHours(publishedAt: string | null, now: Date): number | null {
  if (publishedAt === null) return null;
  const published = new Date(publishedAt);
  if (Number.isNaN(published.getTime())) return null;
  return Math.max(0, (now.getTime() - published.getTime()) / 3_600_000);
}

/**
 * Décroissance de la fraîcheur : 1 jusqu'à `fresh_hours`, puis linéaire
 * jusqu'à 0 à `max_age_hours`.
 *
 * `published_at = null` → `undated_freshness`, une valeur médiane fixe.
 * Ni 1 ni 0, et surtout PAS un repli sur `discovered_at` : cette date dit quand
 * NOUS avons vu l'article, pas quand il a été publié — un flux qui ressert une
 * archive de 2023 passerait pour une actualité du jour. Une constante dit ce
 * qu'elle est : âge inconnu. L'article devra compenser sur le sujet pour passer
 * le seuil ; un sujet tiède ne suffira pas.
 */
export function freshness(ageHours: number | null, config: ScoringConfig): number {
  if (ageHours === null) return config.undated_freshness;
  if (ageHours <= config.fresh_hours) return 1;
  if (ageHours >= config.max_age_hours) return 0;
  return (config.max_age_hours - ageHours) / (config.max_age_hours - config.fresh_hours);
}

/** Score d'un article pour UNE persona. Fonction pure : mêmes entrées, même sortie. */
export function scoreItem(
  item: SourceItem,
  persona: Persona,
  config: ScoringConfig,
  now: Date,
): PersonaScore {
  const title = normalizeText(item.title);
  const excerpt = normalizeText(item.excerpt);
  const ageHours = ageInHours(item.published_at, now);
  const fresh = freshness(ageHours, config);
  const domain = inDomain(item, config);
  // Le périmètre se contrôle AVANT de compter les centres d'intérêt : sur un
  // article d'ordinateur, ce compte n'aurait aucun sens — le vocabulaire est le
  // même que celui d'un téléphone (OLED, Snapdragon, autonomie), et c'est
  // précisément pour cela qu'aucune pondération ne pouvait le trier.
  const offScope = findOffScope(item.title, item.excerpt, config);

  const hits: TermHit[] = [];
  let raw = 0;

  if (domain && offScope === null) {
    for (const interest of persona.interests) {
      const inTitle = containsTerm(title, interest.term);
      const inExcerpt = containsTerm(excerpt, interest.term);
      if (!inTitle && !inExcerpt) continue;

      // Présence par champ, jamais nombre d'occurrences : un terme répété cinq
      // fois dans un extrait ne rend pas l'article cinq fois plus pertinent, et
      // compter les occurrences récompenserait le bourrage de mots-clés.
      const points =
        interest.weight *
        ((inTitle ? config.title_weight : 0) + (inExcerpt ? config.excerpt_weight : 0));
      raw += points;
      hits.push({ term: interest.term, weight: interest.weight, in_title: inTitle, in_excerpt: inExcerpt, points });
    }
  }

  const match = raw === 0 ? 0 : raw / (raw + config.half_point);

  return {
    persona: persona.slug,
    match,
    freshness: fresh,
    score: match * fresh,
    raw,
    hits,
    age_hours: ageHours,
    in_domain: domain,
    off_scope: offScope,
  };
}
