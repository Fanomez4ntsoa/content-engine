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

/**
 * Configuration du LLM local (CE-Lot 3).
 *
 * SÉPARÉE de `EngineConfig` à dessein : la génération ne contacte pas le
 * Gateway. Exiger `AUTOMATION_SECRET` pour lancer `npm run generate` lierait
 * deux lots que rien ne lie, et empêcherait de générer tant que le Laravel local
 * n'est pas configuré.
 */
export interface OllamaConfig {
  /** Base de l'API Ollama, sans slash final. */
  baseUrl: string;
  /** Nom du modèle, tag inclus. */
  model: string;
  /** Timeout HTTP en millisecondes. */
  timeoutMs: number;
  /** Fenêtre de contexte. Pèse directement sur la VRAM. */
  numCtx: number;
  /** Température d'échantillonnage. */
  temperature: number;
}

/**
 * Timeout large et assumé : sur une GTX 1080 Ti (Pascal, sans tensor cores), un
 * 7B quantifié génère à ~30-45 tokens/s, soit 10 à 25 s pour un draft — et le
 * TOUT PREMIER appel après un `ollama pull` paie en plus le chargement du modèle
 * en VRAM. Un timeout serré couperait une génération parfaitement légitime.
 */
const DEFAULT_OLLAMA_TIMEOUT_MS = 120_000;

/**
 * 4096 tokens suffisent : le prompt fait ~700 tokens (persona + extrait plafonné
 * à 500 caractères) et la réponse ~600. Monter ce chiffre coûte de la VRAM
 * (~56 Kio par token de contexte sur ce modèle) sans rien apporter ici.
 */
const DEFAULT_OLLAMA_NUM_CTX = 4096;

/**
 * Ni 0 ni 1. À 0 le modèle est déterministe — donc la retentative unique du
 * générateur retournerait mot pour mot la même sortie invalide, et ne servirait
 * à rien. Au-dessus de ~0,6, la reformulation dérive vers l'invention.
 */
const DEFAULT_OLLAMA_TEMPERATURE = 0.4;

function positiveNumber(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} invalide : ${raw}`);
  }
  return value;
}

export function loadOllamaConfig(env: NodeJS.ProcessEnv = process.env): OllamaConfig {
  const baseUrl = (env['OLLAMA_URL']?.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '');

  const temperatureRaw = env['OLLAMA_TEMPERATURE']?.trim();
  const temperature = temperatureRaw ? Number(temperatureRaw) : DEFAULT_OLLAMA_TEMPERATURE;
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
    throw new Error(`OLLAMA_TEMPERATURE invalide : ${temperatureRaw}`);
  }

  return {
    baseUrl,
    // Requis, sans valeur par défaut : un nom de modèle par défaut serait un nom
    // codé en dur qui ne dit pas son nom, et masquerait un `.env` incomplet.
    model: required(env, 'OLLAMA_MODEL'),
    timeoutMs: positiveNumber(env, 'OLLAMA_TIMEOUT_MS', DEFAULT_OLLAMA_TIMEOUT_MS),
    numCtx: positiveNumber(env, 'OLLAMA_NUM_CTX', DEFAULT_OLLAMA_NUM_CTX),
    temperature,
  };
}
