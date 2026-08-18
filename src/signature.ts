import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Signature HMAC-SHA256 attendue par l'Automation Gateway.
 *
 * Contrat (figé côté Gateway) :
 *   message   = timestamp + "." + rawBody
 *   signature = hex( HMAC_SHA256( secret, message ) )
 *   header    = "sha256=" + signature
 *
 * `rawBody` DOIT être exactement la chaîne d'octets envoyée dans le corps HTTP.
 * Pour une requête sans corps (GET /health), rawBody est la chaîne vide.
 *
 * Équivalent TypeScript du script `automation-sign.sh` du Gateway.
 */

export const SIGNATURE_PREFIX = 'sha256=';

/** Horodatage Unix en SECONDES (pas millisecondes), UTC. */
export function currentTimestamp(): number {
  return Math.floor(Date.now() / 1000);
}

/** Signature hexadécimale nue, sans le préfixe `sha256=`. */
export function computeSignature(timestamp: number | string, rawBody: string, secret: string): string {
  if (secret.length === 0) {
    throw new Error('AUTOMATION_SECRET est vide : impossible de signer la requête.');
  }
  const message = `${timestamp}.${rawBody}`;
  return createHmac('sha256', secret).update(message, 'utf8').digest('hex');
}

/** Valeur complète de l'en-tête `X-Automation-Signature`. */
export function signatureHeader(timestamp: number | string, rawBody: string, secret: string): string {
  return SIGNATURE_PREFIX + computeSignature(timestamp, rawBody, secret);
}

/**
 * Vérification à temps constant — sert aux tests et au débogage local ;
 * le Gateway fait la vérification qui fait foi.
 */
export function verifySignatureHeader(
  header: string,
  timestamp: number | string,
  rawBody: string,
  secret: string,
): boolean {
  const expected = Buffer.from(signatureHeader(timestamp, rawBody, secret), 'utf8');
  const received = Buffer.from(header, 'utf8');
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}
