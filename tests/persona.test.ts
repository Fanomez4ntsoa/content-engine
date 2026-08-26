import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHouseStyleRules, loadPersonas, PersonaSchema, type Persona } from '../src/editorial/persona.js';

const VALID: Persona = {
  slug: 'lpdp-test',
  display_name: 'Persona de test',
  editorial_identity: 'Une identité éditoriale.',
  tone: 'un ton',
  preferred_format: 'une forme',
  interests: [{ term: 'smartphone', weight: 1 }],
  image_keywords: ['flagship smartphone'],
  frequency: null,
  allowed_groups: [],
  behavior: null,
};

const HOUSE_RULES = ['Phrases courtes.'];
const FALLBACK = ['smartphone'];

function writeConfig(payload: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'personas-'));
  const path = join(dir, 'personas.json');
  writeFileSync(path, JSON.stringify(payload), 'utf8');
  return path;
}

describe('PersonaSchema', () => {
  it('accepte une persona complète', () => {
    expect(PersonaSchema.parse(VALID)).toEqual(VALID);
  });

  it('refuse un slug qui ne serait pas un agent_slug valide', () => {
    expect(PersonaSchema.safeParse({ ...VALID, slug: 'LPDP Test' }).success).toBe(false);
  });

  it('refuse une persona sans centre d’intérêt : elle ne pourrait rien gagner', () => {
    expect(PersonaSchema.safeParse({ ...VALID, interests: [] }).success).toBe(false);
  });

  it('refuse un poids nul ou négatif', () => {
    expect(PersonaSchema.safeParse({ ...VALID, interests: [{ term: 'a', weight: 0 }] }).success).toBe(false);
  });

  it('refuse un champ inconnu plutôt que de l’ignorer', () => {
    expect(PersonaSchema.safeParse({ ...VALID, topics: ['x'] }).success).toBe(false);
  });

  // Les trois champs de la forme cible qui ne sont PAS lus par ce lot : les
  // remplir doit échouer bruyamment, pas rester sans effet.
  it('refuse un `frequency` rempli — le champ n’est lu qu’au CE-Lot 5', () => {
    expect(PersonaSchema.safeParse({ ...VALID, frequency: '2/jour' }).success).toBe(false);
  });

  it('refuse un `allowed_groups` non vide — les interactions sont hors périmètre', () => {
    expect(PersonaSchema.safeParse({ ...VALID, allowed_groups: ['smartphones'] }).success).toBe(false);
  });

  it('refuse un `behavior` rempli — les interactions sont hors périmètre', () => {
    expect(PersonaSchema.safeParse({ ...VALID, behavior: { replies: true } }).success).toBe(false);
  });
});

describe('loadPersonas', () => {
  it('charge une configuration valide', () => {
    const path = writeConfig({ house_style_rules: HOUSE_RULES, image_fallback_keywords: FALLBACK, personas: [VALID] });
    expect(loadPersonas(path)).toEqual([VALID]);
  });

  it('refuse deux personas de même slug', () => {
    const path = writeConfig({ house_style_rules: HOUSE_RULES, image_fallback_keywords: FALLBACK, personas: [VALID, { ...VALID, display_name: 'Autre' }] });
    expect(() => loadPersonas(path)).toThrow(/même slug/);
  });

  it('refuse un fichier sans règles de style communes : elles finissent dans le prompt', () => {
    const path = writeConfig({ image_fallback_keywords: FALLBACK, personas: [VALID] });
    expect(() => loadPersonas(path)).toThrow(/invalide/);
  });

  it('lève un message clair sur un fichier absent', () => {
    expect(() => loadPersonas('/introuvable/personas.json')).toThrow(/introuvable/);
  });

  it('lève un message clair sur un JSON invalide', () => {
    const dir = mkdtempSync(join(tmpdir(), 'personas-'));
    const path = join(dir, 'personas.json');
    writeFileSync(path, '{ pas du json', 'utf8');
    expect(() => loadPersonas(path)).toThrow(/illisible/);
  });
});

describe('config/personas.json — la vraie configuration', () => {
  const personas = loadPersonas();

  it('charge et valide', () => {
    expect(personas.length).toBeGreaterThanOrEqual(3);
  });

  it('n’active aucun des trois champs réservés aux lots suivants', () => {
    for (const persona of personas) {
      expect(persona.frequency).toBeNull();
      expect(persona.behavior).toBeNull();
      expect(persona.allowed_groups).toEqual([]);
    }
  });

  it('porte des règles de style communes, non vides', () => {
    expect(loadHouseStyleRules().length).toBeGreaterThan(0);
  });

  it('ne porte aucune longueur chiffrée dans `preferred_format` (CLAUDE.md D.7)', () => {
    // Une cible de longueur fabrique de l'invention : le modèle brode pour
    // remplir. Ce champ décrit une forme, jamais un nombre de caractères.
    for (const persona of personas) {
      expect(persona.preferred_format).not.toMatch(/\d+\s*(caract|signes|mots)/i);
    }
  });
});
