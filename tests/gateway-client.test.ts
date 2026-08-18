import { describe, expect, it } from 'vitest';
import { GatewayClient, type FetchLike } from '../src/gateway-client.js';
import { signatureHeader } from '../src/signature.js';
import { idempotencyKeyForBody } from '../src/idempotency.js';
import type { EngineConfig } from '../src/config.js';
import type { PostInput } from '../src/contract.js';

const CONFIG: EngineConfig = {
  gatewayUrl: 'https://gateway.test/automation/v1',
  secret: 'test-secret-do-not-use',
  agentSlug: 'lpdp-actu',
  timeoutMs: 1000,
};

const FIXED_TS = 1755500000;

const INPUT: PostInput = { body: 'Texte de la publication.', privacy: 'public' };

interface Call {
  url: string;
  init: RequestInit;
}

/** fetch mocké : enregistre les appels et rejoue les réponses fournies. */
function mockFetch(responses: Array<{ status: number; body?: unknown; text?: string }>): {
  fetchImpl: FetchLike;
  calls: Call[];
} {
  const calls: Call[] = [];
  let index = 0;
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const spec = responses[Math.min(index++, responses.length - 1)]!;
    const payload = spec.text ?? JSON.stringify(spec.body ?? {});
    return new Response(payload, {
      status: spec.status,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return { fetchImpl, calls };
}

function client(responses: Parameters<typeof mockFetch>[0]) {
  const { fetchImpl, calls } = mockFetch(responses);
  return { client: new GatewayClient(CONFIG, { fetchImpl, now: () => FIXED_TS }), calls };
}

const CREATED = {
  status: 201,
  body: { post_id: 42, status: 'pending_review', scheduled_at: null, duplicate: false },
};
const DUPLICATE = {
  status: 200,
  body: { post_id: 42, status: 'pending_review', scheduled_at: null, duplicate: true },
};

describe('depositPost — requête émise', () => {
  it('vise POST {base}/posts avec les en-têtes du contrat', async () => {
    const { client: c, calls } = client([CREATED]);
    await c.depositPost(INPUT);

    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe('https://gateway.test/automation/v1/posts');
    expect(init.method).toBe('POST');

    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['X-Automation-Timestamp']).toBe(String(FIXED_TS));
    expect(headers['X-Automation-Signature']).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('envoie une CHAÎNE comme corps, et signe exactement cette chaîne', async () => {
    const { client: c, calls } = client([CREATED]);
    await c.depositPost(INPUT);

    const { init } = calls[0]!;
    // Le corps transmis à fetch doit être la chaîne sérialisée, jamais l'objet.
    expect(typeof init.body).toBe('string');

    const rawBody = init.body as string;
    const headers = init.headers as Record<string, string>;
    // Re-signer le corps réellement transmis doit redonner l'en-tête envoyé.
    expect(headers['X-Automation-Signature']).toBe(
      signatureHeader(FIXED_TS, rawBody, CONFIG.secret),
    );
    // ...et la clé d'idempotence dérive de ce même corps.
    expect(headers['Idempotency-Key']).toBe(idempotencyKeyForBody(rawBody));
  });

  it('envoie un timestamp en secondes, jamais en millisecondes', async () => {
    const { fetchImpl, calls } = mockFetch([CREATED]);
    const c = new GatewayClient(CONFIG, { fetchImpl });
    await c.depositPost(INPUT);

    const ts = Number((calls[0]!.init.headers as Record<string, string>)['X-Automation-Timestamp']);
    expect(Math.abs(ts - Math.floor(Date.now() / 1000))).toBeLessThan(2);
  });

  it('complète agent_slug et type depuis la configuration', async () => {
    const { client: c, calls } = client([CREATED]);
    await c.depositPost(INPUT);

    expect(JSON.parse(calls[0]!.init.body as string)).toMatchObject({
      agent_slug: 'lpdp-actu',
      type: 'post',
      body: 'Texte de la publication.',
      privacy: 'public',
    });
  });

  it("n'émet jamais de champ media (interdit en v1)", async () => {
    const { client: c, calls } = client([CREATED]);
    const withMedia = { ...INPUT, media: ['https://exemple.test/image.jpg'] } as unknown as PostInput;

    await expect(c.depositPost(withMedia)).rejects.toThrow(/media/);
    expect(calls).toHaveLength(0); // rien n'est parti sur le réseau
  });

  it('refuse localement un body hors bornes 1–5000', async () => {
    const { client: c, calls } = client([CREATED]);
    await expect(c.depositPost({ body: '' })).rejects.toThrow();
    await expect(c.depositPost({ body: 'x'.repeat(5001) })).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it('refuse un scheduled_at sans offset explicite', async () => {
    const { client: c } = client([CREATED]);
    await expect(
      c.depositPost({ ...INPUT, scheduled_at: '2026-08-20T09:00:00' }),
    ).rejects.toThrow(/offset explicite/);
  });

  it('accepte un scheduled_at avec offset explicite', async () => {
    const { client: c, calls } = client([CREATED]);
    await c.depositPost({ ...INPUT, scheduled_at: '2026-08-20T09:00:00+02:00' });
    expect(JSON.parse(calls[0]!.init.body as string).scheduled_at).toBe('2026-08-20T09:00:00+02:00');
  });

  it('accepte privacy=friends et un link produit (contrat §4.1)', async () => {
    const { client: c, calls } = client([CREATED]);
    await c.depositPost({
      body: 'Texte.',
      privacy: 'friends',
      link: { type: 'product', id: 1234 },
    });
    expect(JSON.parse(calls[0]!.init.body as string)).toMatchObject({
      privacy: 'friends',
      link: { type: 'product', id: 1234 },
    });
  });

  it('refuse un link.type hors product|prestation', async () => {
    const { client: c } = client([CREATED]);
    await expect(
      c.depositPost({ body: 'Texte.', link: { type: 'article', id: 1 } } as unknown as PostInput),
    ).rejects.toThrow();
  });

  it('réutilise la clé fournie plutôt que d’en dériver une', async () => {
    const { client: c, calls } = client([DUPLICATE]);
    await c.depositPost(INPUT, '11111111-2222-5333-8444-555555555555');
    expect((calls[0]!.init.headers as Record<string, string>)['Idempotency-Key']).toBe(
      '11111111-2222-5333-8444-555555555555',
    );
  });

  it('dérive la même clé pour deux envois du même contenu', async () => {
    const { client: c, calls } = client([CREATED, DUPLICATE]);
    await c.depositPost(INPUT);
    await c.depositPost(INPUT);
    const [a, b] = calls.map((call) => (call.init.headers as Record<string, string>)['Idempotency-Key']);
    expect(a).toBe(b);
  });

  it('dérive une clé différente pour un contenu différent', async () => {
    const { client: c, calls } = client([CREATED, CREATED]);
    await c.depositPost(INPUT);
    await c.depositPost({ ...INPUT, body: 'Un autre texte.' });
    const [a, b] = calls.map((call) => (call.init.headers as Record<string, string>)['Idempotency-Key']);
    expect(a).not.toBe(b);
  });
});

describe('depositPost — lecture des codes de réponse', () => {
  it('201 -> created', async () => {
    const { client: c } = client([CREATED]);
    const out = await c.depositPost(INPUT);
    expect(out.kind).toBe('created');
    if (out.kind !== 'created') return;
    expect(out.status).toBe(201);
    expect(out.post.post_id).toBe(42);
    expect(out.post.duplicate).toBe(false);
  });

  it('200 -> duplicate', async () => {
    const { client: c } = client([DUPLICATE]);
    const out = await c.depositPost(INPUT);
    expect(out.kind).toBe('duplicate');
    if (out.kind !== 'duplicate') return;
    expect(out.status).toBe(200);
    expect(out.post.duplicate).toBe(true);
  });

  it.each([
    [400, 'missing_idempotency_key'],
    [401, 'unauthorized'],
    [403, 'unknown_agent'],
    [422, 'validation_failed'],
    [429, 'rate_limited'],
    [503, 'automation_disabled'],
  ])('%i -> %s, jamais un succès', async (status, code) => {
    const { client: c } = client([{ status, body: { message: 'nope' } }]);
    const out = await c.depositPost(INPUT);
    expect(out.kind).toBe('error');
    if (out.kind !== 'error') return;
    expect(out.code).toBe(code);
    expect(out.status).toBe(status);
    expect(out.body).toEqual({ message: 'nope' });
  });

  it('500 -> unexpected', async () => {
    const { client: c } = client([{ status: 500, body: {} }]);
    const out = await c.depositPost(INPUT);
    expect(out.kind === 'error' && out.code).toBe('unexpected');
  });

  it('201 au corps hors contrat -> contract_mismatch', async () => {
    const { client: c } = client([{ status: 201, body: { nope: true } }]);
    const out = await c.depositPost(INPUT);
    expect(out.kind === 'error' && out.code).toBe('contract_mismatch');
  });

  it('corps non-JSON -> contract_mismatch, texte brut conservé', async () => {
    const { client: c } = client([{ status: 201, text: '<html>Whoops</html>' }]);
    const out = await c.depositPost(INPUT);
    expect(out.kind).toBe('error');
    if (out.kind !== 'error') return;
    expect(out.code).toBe('contract_mismatch');
    expect(out.body).toBe('<html>Whoops</html>');
  });

  it('panne réseau -> network_error, status 0', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new Error('ECONNREFUSED');
    };
    const c = new GatewayClient(CONFIG, { fetchImpl, now: () => FIXED_TS });
    const out = await c.depositPost(INPUT);
    expect(out.kind).toBe('error');
    if (out.kind !== 'error') return;
    expect(out.code).toBe('network_error');
    expect(out.status).toBe(0);
  });

  it('remonte la clé utilisée même en cas d’erreur (rejeu possible)', async () => {
    const { client: c } = client([{ status: 503, body: {} }]);
    const out = await c.depositPost(INPUT);
    expect(out.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('health', () => {
  const HEALTH = {
    status: 200,
    body: {
      automation_enabled: true,
      daily_cap: 10,
      count_today: 2,
      remaining_today: 8,
      server_time_utc: '2026-08-18T12:00:00Z',
      contract_version: 'v1',
    },
  };

  it('émet un GET signé sur un corps vide, sans Idempotency-Key', async () => {
    const { client: c, calls } = client([HEALTH]);
    const out = await c.health();

    expect(out.kind).toBe('ok');
    const { url, init } = calls[0]!;
    expect(url).toBe('https://gateway.test/automation/v1/health');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();

    const headers = init.headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBeUndefined();
    expect(headers['X-Automation-Signature']).toBe(signatureHeader(FIXED_TS, '', CONFIG.secret));
  });

  it('expose les champs du contrat', async () => {
    const { client: c } = client([HEALTH]);
    const out = await c.health();
    if (out.kind !== 'ok') throw new Error('attendu ok');
    expect(out.health.automation_enabled).toBe(true);
    expect(out.health.remaining_today).toBe(8);
  });

  it('503 -> automation_disabled', async () => {
    const { client: c } = client([{ status: 503, body: {} }]);
    const out = await c.health();
    expect(out.kind === 'error' && out.code).toBe('automation_disabled');
  });

  it('401 -> unauthorized', async () => {
    const { client: c } = client([{ status: 401, body: {} }]);
    const out = await c.health();
    expect(out.kind === 'error' && out.code).toBe('unauthorized');
  });
});
