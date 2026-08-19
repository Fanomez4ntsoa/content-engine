import { describe, expect, it } from 'vitest';
import { buildPrompt, loadPromptTemplate, MISSING_EXCERPT, renderPrompt } from '../src/generation/prompt.js';
import { LPDP_ACTU, type PersonaProfile } from '../src/generation/persona.js';
import { BODY_MAX_LENGTH } from '../src/generation/draft.js';
import type { SourceItem } from '../src/sources/source-item.js';

const ITEM: SourceItem = {
  id: '6f7a1c2e-0d3b-5f8a-9c1d-2e3f4a5b6c7d',
  source: 'Frandroid',
  title: 'Le nouveau capteur photo de Sony arrive sur mobile',
  url: 'https://www.frandroid.com/capteur-sony?utm_source=rss',
  url_normalized: 'https://www.frandroid.com/capteur-sony',
  excerpt: "Sony annonce un capteur d'un pouce destiné aux smartphones haut de gamme.",
  published_at: '2026-08-19T06:00:00.000Z',
  discovered_at: '2026-08-19T08:00:00.000Z',
  hash: 'a'.repeat(64),
};

describe('renderPrompt', () => {
  it('substitue les variables', () => {
    expect(renderPrompt('Bonjour {{nom}}, {{nom}} !', { nom: 'Ada' })).toBe('Bonjour Ada, Ada !');
  });

  it('ARRÊTE tout si une variable reste non renseignée', () => {
    // Un `{{source_excerpt}}` littéral parvenu au modèle produirait un draft sur
    // un article fantôme — invisible dans la sortie, et payé d'une génération.
    expect(() => renderPrompt('Titre : {{titre}} / Extrait : {{extrait}}', { titre: 'x' })).toThrowError(
      /extrait/,
    );
  });
});

describe('buildPrompt', () => {
  const template = loadPromptTemplate();

  it('le template du dépôt se rend sans variable orpheline', () => {
    expect(() => buildPrompt(ITEM, LPDP_ACTU, template)).not.toThrow();
    expect(buildPrompt(ITEM, LPDP_ACTU, template)).not.toContain('{{');
  });

  it('donne au modèle le titre et l’extrait', () => {
    const prompt = buildPrompt(ITEM, LPDP_ACTU, template);
    expect(prompt).toContain(ITEM.title);
    expect(prompt).toContain(ITEM.excerpt);
  });


  it('N’EXPOSE PAS l’URL — le modèle ne doit écrire aucun lien', () => {
    const prompt = buildPrompt(ITEM, LPDP_ACTU, template);
    expect(prompt).not.toContain(ITEM.url);
    expect(prompt).not.toContain(ITEM.url_normalized);
  });

  it('interdit explicitement la copie littérale', () => {
    const prompt = buildPrompt(ITEM, LPDP_ACTU, template);
    expect(prompt).toMatch(/reformule, ne recopie pas/i);
  });

  it('borne le modèle aux faits de l’extrait', () => {
    const prompt = buildPrompt(ITEM, LPDP_ACTU, template);
    expect(prompt).toMatch(/ne peut contenir que ceux-là/);
    expect(prompt).toMatch(/interdit/);
  });

  it('présente le plafond de longueur comme un plafond, PAS comme une cible', () => {
    // C'est le correctif central de la broderie : une longueur à atteindre
    // pousse le modèle à inventer de quoi la remplir.
    const prompt = buildPrompt(ITEM, LPDP_ACTU, template);
    expect(prompt).toMatch(/est un \*\*plafond\*\*, pas un objectif/);
    expect(prompt).toMatch(/aucune longueur à atteindre/);
  });

  it('interdit de citer les consignes dans la réponse', () => {
    const prompt = buildPrompt(ITEM, LPDP_ACTU, template);
    expect(prompt).toMatch(/aucune d'elles ne doit apparaître dans ta réponse/);
  });

  it('le nom du média n’est transmis NULLE PART dans le prompt', () => {
    // Invariant structurel, pas une consigne : le modèle l'écrivait dans le
    // corps malgré l'interdiction, et le nommer pour l'interdire le rendait
    // plus disponible encore. Ce qu'il n'a jamais lu, il ne peut pas l'écrire.
    const prompt = buildPrompt(ITEM, LPDP_ACTU, template);
    expect(prompt).not.toContain(ITEM.source);
    expect(prompt).toMatch(/N'attribue le contenu à personne/);
  });

  it('borne la reprise littérale par un seuil vérifiable', () => {
    const prompt = buildPrompt(ITEM, LPDP_ACTU, template);
    expect(prompt).toMatch(/cinq mots consécutifs/);
  });

  it('demande une question ouverte et le français', () => {
    const prompt = buildPrompt(ITEM, LPDP_ACTU, template);
    expect(prompt).toMatch(/question ouverte/i);
    expect(prompt).toMatch(/français/i);
  });

  it('transmet les plafonds de longueur au modèle', () => {
    expect(buildPrompt(ITEM, LPDP_ACTU, template)).toContain(String(BODY_MAX_LENGTH));
  });

  it('signale un extrait absent au lieu de laisser un vide', () => {
    const prompt = buildPrompt({ ...ITEM, excerpt: '   ' }, LPDP_ACTU, template);
    expect(prompt).toContain(MISSING_EXCERPT);
  });

  it('le profil est un PARAMÈTRE : changer de persona change le prompt', () => {
    const autre: PersonaProfile = {
      slug: 'lpdp-bonplans',
      displayName: 'LPDP Bons Plans',
      contentType: 'news',
      tone: 'enjoué et direct',
      topics: ['promotions'],
      styleRules: ['Aller droit au prix.'],
    };
    const prompt = buildPrompt(ITEM, autre, template);
    expect(prompt).toContain('LPDP Bons Plans');
    expect(prompt).toContain('enjoué et direct');
    expect(prompt).toContain('Aller droit au prix.');
    expect(prompt).not.toContain(LPDP_ACTU.tone);
  });
});
