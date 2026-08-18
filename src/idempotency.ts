import { createHash } from 'node:crypto';

/**
 * Clé d'idempotence STABLE PAR CONTENU.
 *
 * Le Gateway exige un UUID dans l'en-tête `Idempotency-Key`, et il doit être
 * identique entre deux tentatives d'envoi du MÊME contenu (sinon un réessai
 * après timeout réseau créerait un doublon). On ne peut donc pas utiliser
 * `randomUUID()` : la clé est DÉRIVÉE du contenu.
 *
 * Méthode : UUID version 5 (RFC 4122) = SHA-1( namespace || nom ), avec
 *   - namespace : un UUID figé, propre au Content Engine (constante ci-dessous) ;
 *   - nom       : le rawBody, c.-à-d. la chaîne JSON exacte envoyée au Gateway.
 *
 * Propriétés obtenues :
 *   - même rawBody      -> même clé (rejeu idempotent : le Gateway renvoie 200) ;
 *   - rawBody différent -> clé différente (nouveau contenu : 201) ;
 *   - format UUID valide, donc accepté par la validation du Gateway ;
 *   - pas d'état à persister : la clé se recalcule à l'identique à tout moment.
 *
 * Note : la clé dépend de la sérialisation exacte (ordre des champs inclus).
 * On dérive donc la clé du rawBody déjà sérialisé, celui-là même qui est signé
 * et envoyé — une seule sérialisation pour les trois usages.
 */

/** Namespace UUID figé du Content Engine. Ne jamais le changer : les clés changeraient. */
export const CONTENT_ENGINE_NAMESPACE = 'fe3b9301-f253-46d8-8490-b548833b1988';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidToBytes(uuid: string): Buffer {
  if (!UUID_RE.test(uuid)) {
    throw new Error(`Namespace UUID invalide : ${uuid}`);
  }
  return Buffer.from(uuid.replace(/-/g, ''), 'hex');
}

function bytesToUuid(bytes: Buffer): string {
  const hex = bytes.subarray(0, 16).toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/** UUID v5 (SHA-1, name-based) conforme RFC 4122. */
export function uuidV5(name: string, namespace: string = CONTENT_ENGINE_NAMESPACE): string {
  const hash = createHash('sha1')
    .update(uuidToBytes(namespace))
    .update(Buffer.from(name, 'utf8'))
    .digest();

  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50; // version 5
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // variant RFC 4122
  return bytesToUuid(bytes);
}

/** Clé `Idempotency-Key` pour un corps de requête donné. */
export function idempotencyKeyForBody(rawBody: string): string {
  return uuidV5(rawBody);
}
