import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

/**
 * Réglages d'orchestration du CE-Lot 4b — en configuration, pas en dur.
 *
 * Ce fichier est séparé de `config/scoring.json` à dessein : le scoring dit ce
 * qui est PERTINENT, le pipeline dit combien on en publie et à quel prix en
 * temps de GPU. Ce sont deux décisions indépendantes, qui se règlent
 * séparément.
 */

export const PipelineConfigSchema = z
  .object({
    _comment: z.string().optional(),
    /**
     * Plafond de génération par exécution.
     *
     * Il DOUBLE le plafond dur du Gateway (contrat §7, `daily_cap = 5`) au lieu
     * de s'y substituer : le Gateway compte des posts déposés, nous comptons des
     * drafts produits. Le nôtre existe pour ne pas brûler du GPU sur des drafts
     * qui se feraient refuser en 429 de toute façon.
     */
    generation_cap: z.number().int().positive(),
    /**
     * Budget total de générations pour une exécution, rejets compris.
     *
     * Sans lui, une cause systématique (prompt cassé, mauvais modèle) ferait
     * défiler toute la base en tentatives ratées. Voir `run.ts` pour le calibrage.
     */
    max_generation_attempts: z.number().int().positive(),
    /**
     * Nombre maximal de publications par persona et par exécution.
     *
     * LIMITE FERME, jamais relâchée. Une place qu'une persona ne peut pas
     * pourvoir reste vide plutôt que d'aller à une autre — voir l'arbitrage
     * détaillé dans `run.ts`.
     *
     * Le mettre à `generation_cap` ou au-delà revient à le désactiver.
     */
    max_per_persona: z.number().int().positive(),
    /*
     * `attribution_format` a été RETIRÉ au passage en contrat v2.
     *
     * Il composait la ligne « Source : {source_name} — {source_url} » collée en
     * fin de corps, du temps où le contrat v1 faisait porter l'attribution
     * visible sur le `body` (§8.1). Depuis la v2, l'attribution voyage en champ
     * structuré et la plateforme la rend elle-même en lien cliquable : ce
     * format n'a plus rien à formater.
     *
     * `.strict()` ci-dessous fait échouer bruyamment un `config/pipeline.json`
     * qui l'aurait gardé — c'est voulu : un format resté en configuration
     * laisserait croire qu'une attribution est encore composée quelque part.
     */
    privacy: z.enum(['public', 'friends', 'private']),
    /** `source.license` du contrat : déclaratif, tracé côté serveur. */
    source_license: z.string().min(1),
  })
  .strict()
  .refine((c) => c.max_generation_attempts >= c.generation_cap, {
    message: 'max_generation_attempts doit être au moins égal à generation_cap, sinon le plafond est inatteignable.',
  });

export type PipelineConfig = z.infer<typeof PipelineConfigSchema>;

export const DEFAULT_PIPELINE_PATH = resolve(process.cwd(), 'config/pipeline.json');

export function loadPipelineConfig(path = DEFAULT_PIPELINE_PATH): PipelineConfig {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`Configuration du pipeline introuvable : ${path}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (cause) {
    throw new Error(`Configuration du pipeline illisible (JSON invalide) : ${path} — ${(cause as Error).message}`);
  }

  const result = PipelineConfigSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`Configuration du pipeline invalide : ${path}\n${result.error.message}`);
  }
  return result.data;
}
