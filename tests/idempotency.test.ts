import { describe, expect, it } from 'vitest';
import {
  CONTENT_ENGINE_NAMESPACE,
  idempotencyKeyForBody,
  uuidV5,
} from '../src/idempotency.js';

const UUID_V5_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('uuidV5', () => {
  it('reproduit le vecteur canonique RFC 4122 (namespace DNS + "python.org")', () => {
    const DNS_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
    expect(uuidV5('python.org', DNS_NAMESPACE)).toBe('886313e1-3b8a-5372-9b90-0c9aee199e5d');
  });

  it('produit un UUID de version 5 et de variant RFC 4122', () => {
    expect(uuidV5('n’importe quoi')).toMatch(UUID_V5_RE);
  });

  it('refuse un namespace mal formé', () => {
    expect(() => uuidV5('x', 'pas-un-uuid')).toThrow(/Namespace UUID invalide/);
  });
});

describe('idempotencyKeyForBody', () => {
  const bodyA = '{"agent_slug":"lpdp-actu","type":"post","body":"Contenu A"}';
  const bodyB = '{"agent_slug":"lpdp-actu","type":"post","body":"Contenu B"}';

  it('donne un UUID valide', () => {
    expect(idempotencyKeyForBody(bodyA)).toMatch(UUID_V5_RE);
  });

  it('même contenu -> même clé (stable entre deux tentatives)', () => {
    expect(idempotencyKeyForBody(bodyA)).toBe(idempotencyKeyForBody(bodyA));
  });

  it('contenu différent -> clé différente', () => {
    expect(idempotencyKeyForBody(bodyA)).not.toBe(idempotencyKeyForBody(bodyB));
  });

  it('est sensible au moindre octet, espace compris', () => {
    expect(idempotencyKeyForBody('{"a":1}')).not.toBe(idempotencyKeyForBody('{"a": 1}'));
  });

  it('est figée dans le temps : le vecteur de référence ne doit pas bouger', () => {
    // Sentinelle : toute évolution du namespace ou de l'algorithme rendrait les
    // clés déjà envoyées au Gateway irretrouvables. Ce test doit casser bruyamment.
    expect(CONTENT_ENGINE_NAMESPACE).toBe('fe3b9301-f253-46d8-8490-b548833b1988');
    expect(idempotencyKeyForBody(bodyA)).toBe(uuidV5(bodyA, CONTENT_ENGINE_NAMESPACE));
  });
});
