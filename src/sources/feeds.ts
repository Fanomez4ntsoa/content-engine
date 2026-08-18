import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

/**
 * Liste des flux — en configuration, jamais en dur dans le collecteur.
 * Ajouter une source doit être un geste d'édition JSON, pas une modification de code.
 */
export const FeedSchema = z
  .object({
    name: z.string().min(1),
    url: z.string().url(),
    /** Permet de retirer un flux du tour sans perdre son URL. */
    enabled: z.boolean().default(true),
  })
  .strict();

export type Feed = z.infer<typeof FeedSchema>;

const FeedsFileSchema = z
  .object({
    _comment: z.string().optional(),
    feeds: z.array(FeedSchema).min(1),
  })
  .strict();

export const DEFAULT_FEEDS_PATH = resolve(process.cwd(), 'config/feeds.json');

/**
 * Charge et VALIDE la configuration. Une URL malformée ou un nom manquant
 * arrête le chargement avec un message clair, plutôt que de produire un tour de
 * collecte silencieusement incomplet.
 */
export function loadFeeds(path = DEFAULT_FEEDS_PATH): Feed[] {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`Configuration des flux introuvable : ${path}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new Error(`Configuration des flux illisible (JSON invalide) : ${path} — ${(cause as Error).message}`);
  }

  const result = FeedsFileSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`Configuration des flux invalide : ${path}\n${result.error.message}`);
  }

  return result.data.feeds;
}

/** Flux effectivement collectés à cette exécution. */
export function enabledFeeds(feeds: Feed[]): Feed[] {
  return feeds.filter((feed) => feed.enabled);
}
