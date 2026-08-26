import { z } from 'zod';

/**
 * Contrat de l'Automation Gateway — version 1 (texte seul).
 * Source de vérité de l'interface entre le Content Engine et Laravel.
 * Toute divergence ici se paie en 401/422 côté Gateway.
 *
 * RÉVISION du 2026-08-25 (contrat §8) : `source.{publisher,url}` est désormais
 * validé, persisté et affiché en lien cliquable sous le post, là où il n'était
 * que journalisé. Ajout rétro-compatible — le champ existait déjà, il reste
 * optionnel — donc **même endpoint `/automation/v1`** : le contrat n'a aucun
 * mécanisme pour signaler une version (ni en-tête, ni champ), seul le préfixe
 * d'URL en tient lieu, et le changer pour un champ préexistant ne servirait
 * qu'à faire diverger deux configurations.
 *
 * RÉVISION du 2026-08-26 (contrat §8bis) : `image.{url,photographer}` ouvre une
 * ILLUSTRATION optionnelle, téléchargée puis ré-hébergée par le serveur. Même
 * raisonnement, même endpoint : le champ était absent donc ignoré, aucun payload
 * existant ne change de comportement. ⚠️ `image` n'est PAS `media` : `media`
 * reste interdit (§10, images de PRESSE, risque de contrefaçon), `image` n'admet
 * qu'une banque libre de droits et impose l'attribution. Les fusionner rouvrirait
 * `media` en douce.
 *
 * ⚠️ Corollaire (contrat §8.4, et §8bis.5 à l'identique) : `contract_version` vaut
 * `v1` avant comme après ces révisions. Un Gateway à jour et un Gateway antérieur,
 * qui jette purement et simplement les champs qu'il ne connaît pas, sont donc
 * INDISCERNABLES par l'API. Les deux révisions n'y risquent pourtant pas la même
 * chose :
 *  - `source` — GRAVE. Le corps ne porte plus l'attribution, donc un dépôt sur un
 *    Gateway antérieur publierait un contenu repris sans aucune source ;
 *  - `image` — BÉNIN. Le post paraît sans illustration, et rien n'est perdu :
 *    le texte est le contenu, l'image un ornement (§8bis.3).
 * Dans les deux cas, c'est l'ORDRE DE DÉPLOIEMENT qui protège — Laravel d'abord —
 * et lui seul.
 */
/** ISO 8601 avec offset explicite obligatoire (`+02:00`, `-05:00` ou `Z`). */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Attribution de source (contrat §8.2).
 *
 * Les bornes reprennent CELLES DU GATEWAY v2, pour échouer ici — localement,
 * avec un message lisible — plutôt qu'en 422 après un aller-retour réseau et
 * une génération LLM déjà payée :
 *  - `url` en `https` STRICT. `http://` est refusé côté Gateway depuis la
 *    révision §8, et `z.string().url()` seul l'accepterait, tout comme
 *    `javascript:` ou `data:`.
 *  - `publisher` borné à 100 caractères, la taille de la colonne.
 *
 * `publisher` et `url` sont solidaires par construction : tous deux requis dans
 * l'objet, donc un `source` partiel ne se compose même pas.
 */
export const SourceSchema = z
  .object({
    url: z
      .string()
      .url()
      .refine((u) => u.startsWith('https://'), {
        message: "source.url doit être une URL https:// — le Gateway v2 refuse tout autre schéma (contrat §8.2).",
      })
      .refine((u) => u.length <= 2048, { message: 'source.url dépasse 2048 caractères.' }),
    publisher: z.string().min(1).max(100),
    license: z.string().min(1),
  })
  .strict();

/**
 * Hôte du CDN Pexels — le SEUL que le Gateway accepte (contrat §8bis.2).
 *
 * Établi empiriquement côté Laravel sur 248 photos réelles et 1984 URLs
 * couvrant les 8 variantes `src.*` : 100 % sur cet hôte. `www.pexels.com` et
 * `api.pexels.com` apparaissent dans les réponses de l'API mais ne servent
 * aucune image (page photo, profil, pagination) — les autoriser n'ouvrirait
 * rien d'utile et élargirait la surface.
 */
export const PEXELS_IMAGE_HOST = 'images.pexels.com';

/**
 * Illustration (contrat §8bis).
 *
 * Comme pour `SourceSchema`, les bornes reprennent CELLES DU GATEWAY, pour
 * échouer ici — localement, avec un message lisible — plutôt qu'en 422 après un
 * aller-retour réseau. Une borne de plus qu'ailleurs, et c'est la plus
 * importante : **l'hôte**.
 *
 * ⚠️ LA RÈGLE ABSOLUE DU LOT : jamais l'image de l'article source. Reproduire
 * l'illustration d'un éditeur de presse est exactement le risque de contrefaçon
 * qui a fait fermer `media` (§8bis.0). Le Gateway ne nous fait pas confiance et
 * refuse tout hôte hors liste blanche — mais un refus côté serveur est SILENCIEUX
 * (le post part sans image, §8bis.3). Ce schéma est donc le seul endroit où une
 * URL d'article se ferait remarquer, et il le fait bruyamment.
 *
 * L'hôte est comparé À L'IDENTIQUE, jamais par suffixe : `*.pexels.com`
 * accepterait un sous-domaine détourné, et `https://images.pexels.com@evil.tld`
 * a pour hôte RÉEL `evil.tld` — que `new URL()` donne correctement, là où un
 * `startsWith` sur la chaîne se ferait berner.
 *
 * `url` et `photographer` sont solidaires par construction : tous deux requis
 * dans l'objet. Une image sans crédit n'est pas affichable (licence Pexels), un
 * crédit sans image n'affiche rien — et le Gateway répondrait 422.
 */
export const ImageSchema = z
  .object({
    url: z
      .string()
      .url()
      .refine((u) => u.startsWith('https://'), {
        message: 'image.url doit être une URL https:// (contrat §8bis.1).',
      })
      .refine(
        (u) => {
          try {
            return new URL(u).hostname.toLowerCase() === PEXELS_IMAGE_HOST;
          } catch {
            return false;
          }
        },
        {
          message:
            `image.url doit pointer vers ${PEXELS_IMAGE_HOST} — jamais l'illustration de l'article source ` +
            '(contrat §8bis.0). Le Gateway la refuserait EN SILENCE : le post partirait sans image.',
        },
      )
      .refine((u) => u.length <= 2048, { message: 'image.url dépasse 2048 caractères.' }),
    photographer: z.string().min(1).max(100),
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
    image: ImageSchema.optional(),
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
  if (checked.image !== undefined) payload['image'] = checked.image;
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
    /**
     * ⚠️ Vaut `v1` avant comme après la révision §8 : ce champ ne dit PAS si le
     * serveur persiste la source. Voir l'en-tête de ce fichier.
     */
    contract_version: z.union([z.string(), z.number()]),
  })
  .passthrough();

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
