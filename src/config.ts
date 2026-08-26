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

/**
 * Configuration de la banque d'images (Visuel Lot 3b).
 *
 * SÉPARÉE des deux autres, pour la même raison qu'`OllamaConfig` : chercher une
 * illustration ne contacte ni le Gateway ni le LLM. Exiger `AUTOMATION_SECRET`
 * pour interroger Pexels lierait deux choses que rien ne lie.
 */
export interface PexelsConfig {
  /** Base de l'API Pexels, sans slash final. */
  baseUrl: string;
  /** Clé API. En-tête `Authorization`, jamais dans une URL ni un journal. */
  apiKey: string;
  /** Timeout HTTP en millisecondes. */
  timeoutMs: number;
  /** Photos demandées par recherche — dans lesquelles une seule sera retenue. */
  perPage: number;
}

/**
 * Court et assumé, à l'inverse d'Ollama : Pexels est un CDN qui répond en
 * quelques centaines de millisecondes, et une illustration est un ORNEMENT.
 * Faire attendre le pipeline une demi-minute pour une photo serait un mauvais
 * échange — au-delà de ce délai, le post part sans image et c'est très bien.
 */
const DEFAULT_PEXELS_TIMEOUT_MS = 8_000;

/**
 * 15 photos par recherche.
 *
 * Assez pour que deux articles de la même persona n'aient pas la même image le
 * même jour (`illustrate.ts` en choisit une d'après l'article) ; pas au point de
 * descendre dans la queue de pertinence, où les résultats s'éloignent du sujet.
 */
const DEFAULT_PEXELS_PER_PAGE = 15;

/**
 * Charge la configuration Pexels, ou rend `null` si aucune clé n'est fournie.
 *
 * `null` PLUTÔT QU'UNE ERREUR, et c'est le seul chargeur du dépôt qui se permet
 * cela : l'illustration est optionnelle par construction (contrat §8bis.3), donc
 * un `.env` sans clé doit produire des posts sans image, pas un pipeline mort.
 *
 * Ce n'est pas pour autant un défaut silencieux — ce que CLAUDE.md D.17 proscrit :
 * l'appelant ANNONCE l'absence de clé au démarrage, en toutes lettres. Le
 * silence serait de découvrir trois semaines plus tard que le feed n'a jamais
 * eu d'images parce qu'une variable manquait.
 */
export function loadPexelsConfig(env: NodeJS.ProcessEnv = process.env): PexelsConfig | null {
  const apiKey = env['PEXELS_API_KEY']?.trim();
  if (!apiKey) return null;

  return {
    baseUrl: (env['PEXELS_URL']?.trim() || 'https://api.pexels.com').replace(/\/+$/, ''),
    apiKey,
    timeoutMs: positiveNumber(env, 'PEXELS_TIMEOUT_MS', DEFAULT_PEXELS_TIMEOUT_MS),
    perPage: positiveNumber(env, 'PEXELS_PER_PAGE', DEFAULT_PEXELS_PER_PAGE),
  };
}
