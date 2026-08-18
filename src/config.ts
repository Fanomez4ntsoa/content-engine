import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export interface EngineConfig {
  /** Base du Gateway, chemin de version inclus, sans slash final. */
  gatewayUrl: string;
  /** Secret HMAC partagé avec Laravel. */
  secret: string;
  /** Slug de l'agent, whitelisté côté Gateway. */
  agentSlug: string;
  /** Timeout HTTP en millisecondes. */
  timeoutMs: number;
}

/** Charge `.env` s'il existe (API native Node >= 20.12, aucune dépendance). */
export function loadDotEnv(path = resolve(process.cwd(), '.env')): void {
  if (existsSync(path)) {
    process.loadEnvFile(path);
  }
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(
      `Variable d'environnement manquante : ${name}. ` +
        'Copie `.env.example` en `.env` et renseigne-la.',
    );
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): EngineConfig {
  const gatewayUrl = required(env, 'GATEWAY_URL').replace(/\/+$/, '');

  const rawTimeout = env['GATEWAY_TIMEOUT_MS']?.trim();
  const timeoutMs = rawTimeout ? Number(rawTimeout) : 10_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`GATEWAY_TIMEOUT_MS invalide : ${rawTimeout}`);
  }

  return {
    gatewayUrl,
    secret: required(env, 'AUTOMATION_SECRET'),
    agentSlug: required(env, 'AUTOMATION_AGENT_SLUG'),
    timeoutMs,
  };
}
