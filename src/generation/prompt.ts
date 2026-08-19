import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SourceItem } from '../sources/source-item.js';
import type { PersonaProfile } from './persona.js';
import { BODY_MAX_LENGTH, QUESTION_MAX_LENGTH, TITLE_MAX_LENGTH } from './draft.js';

/**
 * Le prompt vit dans un fichier, pas dans le code.
 *
 * C'est là que se joue la qualité de la génération : l'itérer doit être un geste
 * d'édition de texte, relisible dans un `git diff`, pas une modification de
 * TypeScript. Même raisonnement que `config/feeds.json` au CE-Lot 2.
 */
export const DEFAULT_PROMPT_PATH = resolve(process.cwd(), 'prompts/draft-fr.md');

export function loadPromptTemplate(path = DEFAULT_PROMPT_PATH): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    throw new Error(`Template de prompt introuvable : ${path}`);
  }
}

/**
 * Substitue les `{{variables}}` du template.
 *
 * Toute variable non substituée arrête la construction. Laisser filer un
 * `{{source_excerpt}}` littéral jusqu'au modèle produirait un draft sur un
 * article fantôme : l'erreur serait invisible dans la sortie, et coûterait une
 * génération complète avant qu'on la remarque.
 */
export function renderPrompt(template: string, vars: Record<string, string>): string {
  const rendered = template.replace(/\{\{(\w+)\}\}/g, (match, name: string) => vars[name] ?? match);

  const leftovers = [...rendered.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);
  if (leftovers.length > 0) {
    throw new Error(`Variables de prompt non renseignées : ${[...new Set(leftovers)].join(', ')}`);
  }
  return rendered;
}

/**
 * Le nom du média d'origine n'est PAS transmis au modèle.
 *
 * Il l'écrivait dans le corps (« l'article de Frandroid examine… ») malgré une
 * interdiction explicite — et la nommer pour l'interdire ne faisait que la
 * rendre plus disponible. Le modèle n'a aucun usage légitime de ce nom :
 * l'attribution de source du contrat §8 est composée mécaniquement au CE-Lot 4
 * à partir de `source_name` et `source_url`, qui sont des faits de la collecte.
 * Ce qu'un modèle n'a jamais lu, il ne peut pas l'écrire.
 */

/** Marqueur explicite plutôt qu'un vide : le modèle doit VOIR qu'il n'a rien reçu. */
export const MISSING_EXCERPT = '(aucun extrait fourni par le flux)';

export function buildPrompt(item: SourceItem, persona: PersonaProfile, template: string): string {
  const excerpt = item.excerpt.trim();

  return renderPrompt(template, {
    persona_name: persona.displayName,
    persona_tone: persona.tone,
    persona_topics: persona.topics.map((topic) => `- ${topic}`).join('\n'),
    persona_style_rules: persona.styleRules.map((rule) => `- ${rule}`).join('\n'),
    source_title: item.title,
    source_excerpt: excerpt.length > 0 ? excerpt : MISSING_EXCERPT,
    title_max: String(TITLE_MAX_LENGTH),
    body_max: String(BODY_MAX_LENGTH),
    question_max: String(QUESTION_MAX_LENGTH),
  });
}
