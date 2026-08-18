import { z } from 'zod';

/**
 * Contrat de l'Automation Gateway — version 1 (texte seul).
 * Source de vérité de l'interface entre le Content Engine et Laravel.
 * Toute divergence ici se paie en 401/422 côté Gateway.
 */

/** ISO 8601 avec offset explicite obligatoire (`+02:00`, `-05:00` ou `Z`). */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export const SourceSchema = z
  .object({
    url: z.string().url(),
    publisher: z.string().min(1),
    license: z.string().min(1),
  })
  .strict();

export const MetaSchema = z.record(z.string(), z.unknown());

/**
 * Rattachement optionnel à une fiche produit/prestation.
 * ⚠️ Aucune contrainte FK côté Gateway : un `id` inexistant est accepté
 * silencieusement et s'affichera comme `linked_item: null`. La validité de
 * l'`id` est à la charge du Content Engine.
 */
export const LinkSchema = z
  .object({
    type: z.enum(['product', 'prestation']),
    id: z.number().int(),
  })
  .strict();

/**
 * Payload POST /posts. `.strict()` est délibéré : il fait échouer localement,
 * avec un message clair, tout champ hors contrat — `media` en particulier, que
 * la v1 interdit et que le Gateway sanctionnerait d'un 422.
 */
export const PostPayloadSchema = z
  .object({
    agent_slug: z.string().min(1),
    type: z.literal('post'),
    body: z.string().min(1).max(5000),
    privacy: z.enum(['public', 'friends', 'private']).optional(),
    scheduled_at: z.string().regex(ISO_WITH_OFFSET, 'scheduled_at exige un offset explicite (ex. 2026-08-20T09:00:00+02:00)').optional(),
    link: LinkSchema.optional(),
    source: SourceSchema.optional(),
    meta: MetaSchema.optional(),
  })
  .strict();

export type PostPayload = z.infer<typeof PostPayloadSchema>;

/**
 * Ce que l'appelant fournit : `agent_slug` et `type` sont posés par le client.
 * `.strict()` fait échouer tout champ hors contrat — notamment `media`, que la
 * v1 interdit. Le rejet est bruyant à dessein : un média silencieusement écarté
 * laisserait croire qu'il a été publié.
 */
export const PostInputSchema = PostPayloadSchema.omit({ agent_slug: true, type: true })
  .extend({ agent_slug: z.string().min(1).optional() })
  .strict();

export type PostInput = z.infer<typeof PostInputSchema>;

/**
 * Construit le payload dans un ordre de clés fixe (celui du contrat) et sans
 * champs `undefined`. L'ordre compte : la clé d'idempotence dérive du rawBody,
 * donc deux payloads identiques doivent produire des octets identiques.
 */
export function buildPostPayload(input: PostInput, defaultAgentSlug: string): PostPayload {
  if (input !== null && typeof input === 'object' && 'media' in input) {
    throw new Error("`media` est interdit par le contrat v1 : le Gateway répondrait 422.");
  }
  const checked = PostInputSchema.parse(input);

  const payload: Record<string, unknown> = {
    agent_slug: checked.agent_slug ?? defaultAgentSlug,
    type: 'post',
    body: checked.body,
  };
  if (checked.privacy !== undefined) payload['privacy'] = checked.privacy;
  if (checked.scheduled_at !== undefined) payload['scheduled_at'] = checked.scheduled_at;
  if (checked.link !== undefined) payload['link'] = checked.link;
  if (checked.source !== undefined) payload['source'] = checked.source;
  if (checked.meta !== undefined) payload['meta'] = checked.meta;

  return PostPayloadSchema.parse(payload);
}

/** Réponse 201 (créé) et 200 (rejeu idempotent). `passthrough` : on ne casse pas si le Gateway enrichit. */
export const PostResponseSchema = z
  .object({
    post_id: z.union([z.number(), z.string()]),
    status: z.string(),
    /** Renvoyé normalisé en UTC (suffixe `Z`) par le Gateway, ou null. */
    scheduled_at: z.string().nullable(),
    duplicate: z.boolean(),
  })
  .passthrough();

export type PostResponse = z.infer<typeof PostResponseSchema>;

export const HealthResponseSchema = z
  .object({
    automation_enabled: z.boolean(),
    daily_cap: z.number(),
    count_today: z.number(),
    remaining_today: z.number(),
    server_time_utc: z.string(),
    contract_version: z.union([z.string(), z.number()]),
  })
  .passthrough();

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
