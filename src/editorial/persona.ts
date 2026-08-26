import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

/**
 * Une persona éditoriale — en CONFIGURATION, jamais en dur dans le scoring.
 *
 * La forme suit celle du §7 de `docs/lpdp-personas-virtuelles-animation-communaute.md`
 * (identité éditoriale, ton, centres d'intérêt, fréquence, formats, groupes,
 * comportement). Elle est écrite ENTIÈRE dès maintenant pour que l'ajout d'une
 * persona reste une édition JSON, mais tous ses champs ne sont pas actifs :
 *
 * | Champ                | CE-Lot 4a                                            |
 * |----------------------|------------------------------------------------------|
 * | `interests`          | **actif** — c'est le cœur du scoring                 |
 * | `image_keywords`     | **actif** — Visuel 3b, recherche d'illustration       |
 * | `slug`               | actif — identifie la persona, sera l'`agent_slug`     |
 * | `display_name`       | actif — affichage seulement                           |
 * | `editorial_identity` | actif — affichage seulement                           |
 * | `tone`               | déclaré — consommé au CE-Lot 4b (prompt)             |
 * | `preferred_format`   | déclaré — consommé au CE-Lot 4b (prompt)             |
 * | `frequency`          | **inutilisé** — appartient au scheduling (CE-Lot 5)  |
 * | `allowed_groups`     | **inutilisé** — appartient aux interactions           |
 * | `behavior`           | **inutilisé** — appartient aux interactions           |
 *
 * Les trois champs inutilisés sont contraints à `null` / `[]` par le schéma.
 * Un champ mort qui accepte une valeur est un piège : quelqu'un le remplit, rien
 * ne se passe, et personne ne s'en aperçoit. Ici le chargement ÉCHOUE, avec le
 * lot où le champ sera lu.
 */

/**
 * Un centre d'intérêt : un terme et son poids.
 *
 * Le poids dit à quel point le terme IDENTIFIE la persona, pas à quel point il
 * est fréquent. « reconditionné » vaut plus que « batterie » pour la persona
 * réparation : le premier ne parle que d'elle, le second appartient à tout le
 * monde.
 */
export const InterestSchema = z
  .object({
    term: z.string().min(2),
    weight: z.number().positive().max(5),
  })
  .strict();

export type Interest = z.infer<typeof InterestSchema>;

const unusedList = (field: string, lot: string) =>
  z
    .array(z.string())
    .refine((v) => v.length === 0, {
      message: `« ${field} » n'est pas encore lu (${lot}) : le laisser vide plutôt que de le remplir sans effet.`,
    });

const unusedValue = (field: string, lot: string) =>
  z.null({
    invalid_type_error: `« ${field} » n'est pas encore lu (${lot}) : le laisser à null plutôt que de le remplir sans effet.`,
  });

export const PersonaSchema = z
  .object({
    /** Slug d'agent envoyé au Gateway. À whitelister côté Laravel avant tout envoi (CE-Lot 4c). */
    slug: z.string().regex(/^[a-z0-9-]+$/),
    /** Prénom + nom affichés dans le feed. La mention « persona virtuelle » est portée par le profil Laravel. */
    display_name: z.string().min(1),
    /** Ce que cette persona couvre, en une phrase. */
    editorial_identity: z.string().min(1),
    /** Ton et style, injectés dans le prompt au CE-Lot 4b. */
    tone: z.string().min(1),
    /** Centres d'intérêt pondérés — le seul champ que le scoring lit. */
    interests: z.array(InterestSchema).min(1),
    /**
     * Format de publication, en toutes lettres.
     *
     * PAS DE LONGUEUR CHIFFRÉE ICI. `CLAUDE.md` D.7 : une cible de longueur dans
     * le prompt fabrique de l'invention — le modèle brode pour remplir. Ce champ
     * décrit une forme, jamais un nombre de caractères à atteindre.
     */
    preferred_format: z.string().min(1),
    /**
     * Mots-clés de recherche d'ILLUSTRATION (Visuel Lot 3b). Rien à voir avec
     * `interests`, et surtout pas les mêmes valeurs.
     *
     * ⚠️ NE JAMAIS FUSIONNER LES DEUX LISTES. `interests` sert à MESURER : termes
     * normalisés, sans accents, parfois tronqués (« reparabilite », « ecran
     * casse »). Ceux-ci partent tels quels à une API de banque d'images qui
     * indexe des légendes de photos. « reparabilite » n'y décrit aucune photo,
     * et « ecran casse » sans accent non plus.
     *
     * Ils ne touchent PAS non plus au prompt — c'est la règle de D.13 dans
     * l'autre sens : ce qui sert à chercher une image ne décrit pas un sujet de
     * rédaction. `toPersonaProfile()` ne les transmet pas, un test le verrouille.
     *
     * En ANGLAIS, et c'est une mesure, pas un goût. Comparé sur l'API réelle le
     * 2026-08-26 : « smartphone repair » → 8000 résultats, les 8 premiers sur des
     * téléphones ; « réparation téléphone » → 1507 résultats, et un panorama des
     * toits de Nice en première position. Pexels indexe ses légendes en anglais ;
     * une requête française passe par une traduction approximative et un fonds
     * cinq fois plus petit. Le contenu du post reste évidemment en français.
     *
     * Chaque mot-clé doit porter LE NOM DE L'OBJET (« smartphone », « phone »).
     * Même leçon qu'en D.11 et D.20 : mesuré le même jour, « repair shop » rend
     * un GARAGE AUTOMOBILE, et « technology » des tablettes. C'est le nom du
     * mobile qui ancre la recherche, pas le thème.
     *
     * Une liste VIDE est permise, et se lit « générique seulement » : la clé,
     * elle, reste obligatoire — une persona qui l'omet serait illustrée au
     * hasard du repli sans que personne l'ait décidé.
     */
    image_keywords: z.array(z.string().min(2)),
    frequency: unusedValue('frequency', 'CE-Lot 5 — scheduling'),
    allowed_groups: unusedList('allowed_groups', 'interactions, hors périmètre'),
    behavior: unusedValue('behavior', 'interactions, hors périmètre'),
  })
  .strict();

export type Persona = z.infer<typeof PersonaSchema>;

/**
 * Les règles de style COMMUNES à toutes les personas.
 *
 * Elles ne décrivent pas un caractère mais des lignes rouges : pas d'avis
 * personnel, pas de conseil d'achat, une rumeur présentée comme telle. Le doc
 * personas (§16) en fait une condition de la confiance, la plateforme étant
 * reliée à une marketplace — ce n'est donc pas à chaque persona de les
 * redéclarer, ni de pouvoir les oublier.
 *
 * Elles vivent en configuration parce qu'elles finissent DANS LE PROMPT :
 * même raisonnement que `prompts/draft-fr.md` (CLAUDE.md D.7), les itérer doit
 * être un geste d'édition de texte.
 */
const PersonasFileSchema = z
  .object({
    _comment: z.string().optional(),
    /** Le pourquoi des mots-clés d'image, à côté des mots-clés eux-mêmes. */
    _comment_image: z.string().optional(),
    house_style_rules: z.array(z.string().min(1)).min(1),
    /**
     * Le REPLI d'illustration, commun à toutes les personas (Visuel Lot 3b).
     *
     * Ici et pas dans `config/pipeline.json` : tous les mots-clés d'image se
     * règlent alors dans UN seul fichier, celui-là. Même raisonnement que
     * `house_style_rules`, qui n'appartient à aucune persona en particulier mais
     * n'a de sens qu'à côté d'elles.
     *
     * `.min(1)` : sans repli, une persona à `image_keywords` vide n'aurait
     * aucune recherche à faire. Le champ est le dernier filet, il ne peut pas
     * être vide lui-même.
     */
    image_fallback_keywords: z.array(z.string().min(2)).min(1),
    personas: z.array(PersonaSchema).min(1),
  })
  .strict();

export const DEFAULT_PERSONAS_PATH = resolve(process.cwd(), 'config/personas.json');

export interface PersonasFile {
  personas: Persona[];
  houseStyleRules: string[];
  /** Mots-clés d'illustration de repli, communs à toutes les personas. */
  imageFallbackKeywords: string[];
}

/** Charge et VALIDE les personas. Même idiome que `loadFeeds()`. */
export function loadPersonas(path = DEFAULT_PERSONAS_PATH): Persona[] {
  return loadPersonasFile(path).personas;
}

/** Les règles de style communes, telles qu'elles partiront dans le prompt (CE-Lot 4b). */
export function loadHouseStyleRules(path = DEFAULT_PERSONAS_PATH): string[] {
  return loadPersonasFile(path).houseStyleRules;
}

export function loadPersonasFile(path = DEFAULT_PERSONAS_PATH): PersonasFile {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`Configuration des personas introuvable : ${path}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new Error(`Configuration des personas illisible (JSON invalide) : ${path} — ${(cause as Error).message}`);
  }

  const result = PersonasFileSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`Configuration des personas invalide : ${path}\n${result.error.message}`);
  }

  const personas = result.data.personas;
  const slugs = new Set(personas.map((p) => p.slug));
  if (slugs.size !== personas.length) {
    // Deux personas de même slug posteraient sous le même compte : l'attribution
    // de l'option A deviendrait ininterprétable.
    throw new Error(`Configuration des personas invalide : deux personas partagent le même slug (${path}).`);
  }

  return {
    personas,
    houseStyleRules: result.data.house_style_rules,
    imageFallbackKeywords: result.data.image_fallback_keywords,
  };
}
