import type { Persona } from '../editorial/persona.js';
import type { PersonaProfile } from '../generation/persona.js';

/**
 * Persona de scoring (CE-Lot 4a) → PersonaProfile de génération (CE-Lot 3).
 *
 * C'EST LE POINT DE JOINTURE DU PIPELINE. Le profil passé au générateur doit
 * être celui de la persona qui a GAGNÉ le scoring de cet article — jamais une
 * persona par défaut, jamais la première de la liste. Sans ce lien, le pipeline
 * trierait pour rien : un article de réparation serait rédigé sur le ton du
 * haut de gamme, et le tri du 4a ne servirait qu'à choisir quels articles
 * passer, pas qui les écrit.
 *
 * ⚠️ `interests` N'EST PAS TRANSMIS AU MODÈLE, et c'est délibéré. Ce sont des
 * clés de scoring — normalisées, sans accents, parfois tronquées
 * (« reparabilite », « ecran casse »). Les servir au prompt comme « sujets de
 * prédilection » reviendrait à demander au modèle de les recaser dans son
 * texte : on fabriquerait du bourrage de mots-clés à partir d'un outil de
 * mesure. Ce que le modèle reçoit, c'est `editorial_identity`, écrite pour être
 * lue.
 */
export function toPersonaProfile(persona: Persona, houseStyleRules: string[]): PersonaProfile {
  return {
    slug: persona.slug,
    // Seule valeur du contrat de contenu en v1 ; le champ existe pour le jour
    // où une persona produira autre chose qu'une brève.
    contentType: 'news',
    displayName: persona.display_name,
    tone: persona.tone,
    topics: [persona.editorial_identity],
    // Les lignes rouges communes d'abord, la forme propre à la persona ensuite :
    // une persona ne peut pas assouplir une règle de maison en la contredisant
    // plus bas, l'ordre de lecture met la contrainte avant le style.
    styleRules: [...houseStyleRules, `Format attendu : ${persona.preferred_format}`],
  };
}
