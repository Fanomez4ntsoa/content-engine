import type { ContentType } from './draft.js';

/**
 * Profil éditorial d'une persona.
 *
 * DÉCISION D'ARCHITECTURE (SESSION.md, « Personas éditoriales ») : la génération
 * est pensée « PersonaProfile → draft », jamais « ton codé en dur ». Le CE-Lot 4
 * passera d'autres profils à la MÊME fonction — aucune refonte à prévoir.
 *
 * Ce que ce lot ne fait PAS : construire 10-15 personas, ni la moindre
 * interaction entre elles (zone en tension avec le contrat §10, explicitement
 * exclue du premier test). L'abstraction existe, les données restent minimales :
 * un seul profil.
 */
export interface PersonaProfile {
  /** Slug, aligné sur `AUTOMATION_AGENT_SLUG` côté Gateway. Estampillé dans le draft. */
  slug: string;
  /** Nom lisible, tel qu'il apparaît dans le prompt. */
  displayName: string;
  /** Type de contenu que cette persona produit. */
  contentType: ContentType;
  /** Le ton, en une phrase. Injecté tel quel dans le prompt. */
  tone: string;
  /** Sujets de prédilection — oriente l'angle, pas le filtrage (CE-Lot 4). */
  topics: string[];
  /** Consignes de style, une par ligne dans le prompt. */
  styleRules: string[];
}

/**
 * La seule persona de ce lot : l'équivalent du compte `lpdp-actu`.
 * Ton informatif, neutre, technique — le socle avant d'en différencier d'autres.
 */
export const LPDP_ACTU: PersonaProfile = {
  slug: 'lpdp-actu',
  displayName: 'LPDP Actu',
  contentType: 'news',
  tone: "informatif et neutre, factuel, distancié — celui d'une brève de rédaction, sans emphase",
  topics: [
    'smartphones et mobilité',
    'accessoires et périphériques',
    'télécoms et forfaits',
    'applications et services',
    'tech grand public',
  ],
  styleRules: [
    'Phrases courtes. Un sigle technique est explicité à sa première apparition.',
    "Aucun avis personnel, aucun conseil d'achat, aucune promesse de performance.",
    'Pas de superlatif publicitaire (« révolutionnaire », « incontournable », « à ne pas manquer »).',
    "Ce qui relève de l'annonce ou de la rumeur est présenté comme tel, jamais comme un fait acquis.",
  ],
};
