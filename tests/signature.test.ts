import { describe, expect, it } from 'vitest';
import {
  computeSignature,
  currentTimestamp,
  signatureHeader,
  verifySignatureHeader,
} from '../src/signature.js';

/**
 * Vecteurs de référence produits hors du code testé, avec openssl :
 *
 *   printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -r
 *
 * Ils figent le contrat : si l'un d'eux casse, la signature a changé de forme
 * et le Gateway répondra 401.
 */
const SECRET = 'test-secret-do-not-use';
const TIMESTAMP = 1755500000;

describe('computeSignature', () => {
  it('reproduit le vecteur openssl pour un corps JSON', () => {
    const rawBody = '{"agent_slug":"lpdp-actu","type":"post","body":"Bonjour le monde"}';
    expect(computeSignature(TIMESTAMP, rawBody, SECRET)).toBe(
      'd3c8a76ed14f1a51e1ef6d3dd8bf60008794c469416b50d2c014095249a0a329',
    );
  });

  it('reproduit le vecteur openssl pour un corps vide (GET /health)', () => {
    expect(computeSignature(TIMESTAMP, '', SECRET)).toBe(
      '856fd6dbd721b9ccf9e728f94b5e87393fbd8950a9c2dbfb594353c0721cc693',
    );
  });

  it('signe les caractères non-ASCII en UTF-8', () => {
    expect(computeSignature(TIMESTAMP, '{"body":"Café à Paris — coût élevé"}', SECRET)).toBe(
      'e6fb52ad3162599f03e2ac7301dac486b086d540506f7451968ec59aa0469f46',
    );
  });

  it('est déterministe', () => {
    const a = computeSignature(TIMESTAMP, '{"x":1}', SECRET);
    const b = computeSignature(TIMESTAMP, '{"x":1}', SECRET);
    expect(a).toBe(b);
  });

  it('traite le timestamp numérique et sa forme texte à l’identique', () => {
    expect(computeSignature(TIMESTAMP, '{"x":1}', SECRET)).toBe(
      computeSignature(String(TIMESTAMP), '{"x":1}', SECRET),
    );
  });

  it('change si le timestamp change', () => {
    expect(computeSignature(TIMESTAMP, '{"x":1}', SECRET)).not.toBe(
      computeSignature(TIMESTAMP + 1, '{"x":1}', SECRET),
    );
  });

  it('change au moindre octet de différence dans le corps', () => {
    expect(computeSignature(TIMESTAMP, '{"x":1}', SECRET)).not.toBe(
      computeSignature(TIMESTAMP, '{"x": 1}', SECRET),
    );
  });

  it('change si le secret change', () => {
    expect(computeSignature(TIMESTAMP, '{"x":1}', SECRET)).not.toBe(
      computeSignature(TIMESTAMP, '{"x":1}', SECRET + 'x'),
    );
  });

  it('refuse un secret vide', () => {
    expect(() => computeSignature(TIMESTAMP, '{}', '')).toThrow(/AUTOMATION_SECRET/);
  });
});

describe('signatureHeader', () => {
  it('préfixe la signature par sha256=', () => {
    const header = signatureHeader(TIMESTAMP, '{"x":1}', SECRET);
    expect(header).toBe(`sha256=${computeSignature(TIMESTAMP, '{"x":1}', SECRET)}`);
    expect(header).toMatch(/^sha256=[0-9a-f]{64}$/);
  });

  it('se vérifie lui-même et rejette une altération', () => {
    const header = signatureHeader(TIMESTAMP, '{"x":1}', SECRET);
    expect(verifySignatureHeader(header, TIMESTAMP, '{"x":1}', SECRET)).toBe(true);
    expect(verifySignatureHeader(header, TIMESTAMP, '{"x":2}', SECRET)).toBe(false);
    expect(verifySignatureHeader(header, TIMESTAMP + 1, '{"x":1}', SECRET)).toBe(false);
  });
});

describe('currentTimestamp', () => {
  it('renvoie des secondes Unix, pas des millisecondes', () => {
    const ts = currentTimestamp();
    expect(Number.isInteger(ts)).toBe(true);
    // ~1.7e9 en secondes contre ~1.7e12 en millisecondes.
    expect(ts).toBeGreaterThan(1_700_000_000);
    expect(ts).toBeLessThan(10_000_000_000);
    expect(Math.abs(ts - Date.now() / 1000)).toBeLessThan(2);
  });
});
