import { describe, expect, it, vi } from 'vitest';
import { OllamaClient, type FetchLike } from '../src/generation/ollama-client.js';
import { loadOllamaConfig, type OllamaConfig } from '../src/config.js';

const CONFIG: OllamaConfig = {
  baseUrl: 'http://127.0.0.1:11434',
  model: 'qwen2.5:7b-instruct-q5_K_M',
  timeoutMs: 120_000,
  numCtx: 4096,
  temperature: 0.4,
};

function respond(status: number, body: unknown): FetchLike {
  return vi.fn(async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

const ENVELOPE = {
  model: 'qwen2.5:7b-instruct-q5_K_M',
  created_at: '2026-08-19T10:00:00.000Z',
  response: '{"title":"t"}',
  done: true,
  done_reason: 'stop',
  total_duration: 14_500_000_000,
  eval_count: 240,
};

describe('OllamaClient.complete', () => {
  it('poste un payload non streamé, avec le modèle et les options de config', async () => {
    const fetchImpl = respond(200, ENVELOPE);
    await new OllamaClient(CONFIG, { fetchImpl }).complete({ prompt: 'bonjour' });

    const [url, init] = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:11434/api/generate');
    const payload = JSON.parse(init.body as string) as Record<string, unknown>;
    // `stream: false` est impératif : en streaming Ollama répond par une suite
    // de lignes JSON, et la lecture du corps échouerait sur la deuxième.
    expect(payload['stream']).toBe(false);
    expect(payload['model']).toBe('qwen2.5:7b-instruct-q5_K_M');
    expect(payload['options']).toEqual({ temperature: 0.4, num_ctx: 4096 });
  });

  it('transmet le JSON Schema tel quel dans `format`', async () => {
    const fetchImpl = respond(200, ENVELOPE);
    const schema = { type: 'object', properties: { title: { type: 'string' } } };
    await new OllamaClient(CONFIG, { fetchImpl }).complete({ prompt: 'x', format: schema });

    const [, init] = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect((JSON.parse(init.body as string) as Record<string, unknown>)['format']).toEqual(schema);
  });

  it('omet `format` quand aucun schéma n’est fourni', async () => {
    const fetchImpl = respond(200, ENVELOPE);
    await new OllamaClient(CONFIG, { fetchImpl }).complete({ prompt: 'x' });
    const [, init] = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).not.toHaveProperty('format');
  });

  it('rend la réponse brute et convertit les nanosecondes en millisecondes', async () => {
    const result = await new OllamaClient(CONFIG, { fetchImpl: respond(200, ENVELOPE) }).complete({ prompt: 'x' });
    expect(result.response).toBe('{"title":"t"}');
    expect(result.model).toBe('qwen2.5:7b-instruct-q5_K_M');
    expect(result.doneReason).toBe('stop');
    expect(result.durationMs).toBe(14_500);
    expect(result.evalCount).toBe(240);
  });

  it('remonte `done_reason: "length"` — le diagnostic d’une réponse tronquée', async () => {
    const result = await new OllamaClient(CONFIG, {
      fetchImpl: respond(200, { ...ENVELOPE, done_reason: 'length' }),
    }).complete({ prompt: 'x' });
    expect(result.doneReason).toBe('length');
  });

  it('traduit un 404 en « modèle non téléchargé », avec la commande à lancer', async () => {
    const client = new OllamaClient(CONFIG, { fetchImpl: respond(404, { error: 'model not found' }) });
    await expect(client.complete({ prompt: 'x' })).rejects.toMatchObject({ code: 'model_not_found' });
    await expect(client.complete({ prompt: 'x' })).rejects.toThrowError(
      /ollama pull qwen2\.5:7b-instruct-q5_K_M/,
    );
  });

  it('ne prend JAMAIS un 500 pour un succès', async () => {
    const client = new OllamaClient(CONFIG, { fetchImpl: respond(500, { error: 'boom' }) });
    await expect(client.complete({ prompt: 'x' })).rejects.toMatchObject({ code: 'http_error', status: 500 });
  });

  it('signale un service injoignable sans se taire', async () => {
    const fetchImpl: FetchLike = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const client = new OllamaClient(CONFIG, { fetchImpl });
    await expect(client.complete({ prompt: 'x' })).rejects.toMatchObject({ code: 'network_error' });
  });

  it('refuse une enveloppe 200 hors format', async () => {
    const client = new OllamaClient(CONFIG, { fetchImpl: respond(200, { rien: 'du tout' }) });
    await expect(client.complete({ prompt: 'x' })).rejects.toMatchObject({ code: 'malformed_envelope' });
  });
});

describe('OllamaClient.listModels', () => {
  it('liste les modèles installés', async () => {
    const fetchImpl = respond(200, { models: [{ name: 'qwen2.5:7b-instruct-q5_K_M', size: 1 }] });
    expect(await new OllamaClient(CONFIG, { fetchImpl }).listModels()).toEqual(['qwen2.5:7b-instruct-q5_K_M']);
  });
});

describe('loadOllamaConfig', () => {
  it('exige OLLAMA_MODEL — pas de nom de modèle par défaut', () => {
    expect(() => loadOllamaConfig({})).toThrowError(/OLLAMA_MODEL/);
  });

  it('applique les valeurs par défaut', () => {
    const config = loadOllamaConfig({ OLLAMA_MODEL: 'un-modele' });
    expect(config.baseUrl).toBe('http://127.0.0.1:11434');
    expect(config.timeoutMs).toBe(120_000);
    expect(config.numCtx).toBe(4096);
    expect(config.temperature).toBe(0.4);
  });

  it('une température nulle est acceptée, un timeout nul non', () => {
    // 0 est une température légitime ; un timeout de 0 est une erreur de saisie.
    expect(loadOllamaConfig({ OLLAMA_MODEL: 'm', OLLAMA_TEMPERATURE: '0' }).temperature).toBe(0);
    expect(() => loadOllamaConfig({ OLLAMA_MODEL: 'm', OLLAMA_TIMEOUT_MS: '0' })).toThrowError(/OLLAMA_TIMEOUT_MS/);
  });

  it('retire le slash final de OLLAMA_URL', () => {
    expect(loadOllamaConfig({ OLLAMA_MODEL: 'm', OLLAMA_URL: 'http://ollama.local:11434/' }).baseUrl).toBe(
      'http://ollama.local:11434',
    );
  });

  it('refuse une valeur non numérique', () => {
    expect(() => loadOllamaConfig({ OLLAMA_MODEL: 'm', OLLAMA_NUM_CTX: 'beaucoup' })).toThrowError(/OLLAMA_NUM_CTX/);
    expect(() => loadOllamaConfig({ OLLAMA_MODEL: 'm', OLLAMA_TEMPERATURE: 'chaud' })).toThrowError(
      /OLLAMA_TEMPERATURE/,
    );
  });
});
