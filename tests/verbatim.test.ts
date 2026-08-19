import { describe, expect, it } from 'vitest';
import {
  irreducibleWords,
  isTooExtractive,
  longestVerbatimRun,
  MAX_VERBATIM_RUN,
} from '../src/generation/verbatim.js';

// Matière réelle, tirée de la collecte du 2026-08-18.
const SOURCE_APPLE =
  'Apple fait fuiter ses propres secrets : iPhone pliant, AirPods à caméra… une tonne de références ont été ' +
  'découvertes dans macOS. À quelques semaines de sa keynote de rentrée, Apple a vendu la mèche toute seule. ' +
  "En distribuant la version quasi finale de macOS 26.7, Apple a oublié de masquer des dizaines de références " +
  'à des appareils encore secrets.';

const SOURCE_XIAOMI =
  "Bon plan – Le purificateur d'air Xiaomi Smart Air Purifier 4 Compact à 71,90 €. " +
  "Le purificateur d'air Xiaomi Smart Air Purifier 4 Compact passe";

describe('longestVerbatimRun', () => {
  it('mesure une phrase recopiée telle quelle', () => {
    const body = 'Apple a oublié de masquer des dizaines de références à des appareils encore secrets dans macOS 26.7.';
    const run = longestVerbatimRun(SOURCE_APPLE, body);
    expect(run.score).toBeGreaterThan(MAX_VERBATIM_RUN);
    expect(run.run).toContain('oublié de masquer des dizaines');
  });

  it('laisse passer une vraie reformulation', () => {
    const body =
      "Une version de macOS diffusée avant la keynote laissait voir des mentions d'appareils inédits, " +
      "parmi lesquels un téléphone pliable et des écouteurs munis d'un objectif.";
    expect(longestVerbatimRun(SOURCE_APPLE, body).score).toBeLessThanOrEqual(MAX_VERBATIM_RUN);
  });

  it('un nom de produit long ne déclenche PAS le rejet à lui seul', () => {
    // Dix mots repris d'affilée, mais six sont le nom du produit : il n'existe
    // aucune façon d'en parler sans les écrire.
    const body = "Le purificateur d'air Xiaomi Smart Air Purifier 4 Compact voit son tarif reculer.";
    const run = longestVerbatimRun(SOURCE_XIAOMI, body);
    expect(run.length).toBeGreaterThanOrEqual(9);
    expect(run.score).toBeLessThanOrEqual(2);
    expect(isTooExtractive(SOURCE_XIAOMI, body)).toBe(false);
  });

  it('la casse et les accents ne masquent pas une recopie', () => {
    const source = 'Le constructeur annonce une charge beaucoup plus rapide pour ses futurs modèles vendus';
    const body = 'LE CONSTRUCTEUR ANNONCE UNE CHARGE BEAUCOUP PLUS RAPIDE POUR SES FUTURS MODELES VENDUS';
    expect(isTooExtractive(source, body)).toBe(true);
  });

  it("l'apostrophe sépare les mots — « d'Avengers » compte pour deux", () => {
    const source = "Il ne reste plus que quatre mois avant la sortie en salles d'Avengers au cinéma";
    const body = "Il ne reste que quatre mois avant la sortie en salles d'Avengers.";
    const run = longestVerbatimRun(source, body);
    expect(run.score).toBeGreaterThan(MAX_VERBATIM_RUN);
  });

  it('ne compte pas la suite la plus LONGUE, mais la plus recopiée', () => {
    // Une enfilade de noms propres ne doit jamais l'emporter sur de la prose.
    const source = 'Samsung Galaxy S27 Ultra Pixel Google Nexus One Two Three. il faudra sans doute patienter encore un peu';
    const body =
      'Samsung Galaxy S27 Ultra Pixel Google Nexus One Two Three : il faudra sans doute patienter encore un peu.';
    const run = longestVerbatimRun(source, body);
    expect(run.run).toContain('il faudra sans doute patienter');
  });

  it('rend un score nul quand rien n’est commun', () => {
    expect(longestVerbatimRun('bonjour tout le monde', 'rien de tel ici').score).toBe(0);
  });

  it('supporte un corps vide sans casser', () => {
    expect(longestVerbatimRun(SOURCE_APPLE, '').score).toBe(0);
    expect(longestVerbatimRun('', 'un texte quelconque').score).toBe(0);
  });
});

describe('irreducibleWords', () => {
  it('retient les noms propres et les porteurs de chiffres', () => {
    const set = irreducibleWords("Le Xiaomi Smart Air Purifier 4 Compact à 71,90 €");
    expect(set.has('xiaomi')).toBe(true);
    expect(set.has('purifier')).toBe(true);
    expect(set.has('4')).toBe(true);
    expect(set.has('purificateur')).toBe(false);
  });
});

describe('MAX_VERBATIM_RUN', () => {
  it('vaut 7 — calé dans le creux entre reformulations (≤5) et recopies (≥8)', () => {
    expect(MAX_VERBATIM_RUN).toBe(7);
  });
});
