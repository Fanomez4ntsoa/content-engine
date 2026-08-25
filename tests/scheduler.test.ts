import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Scheduler, sleep, type SchedulerEvent, type SchedulerDeps } from '../src/scheduler/loop.js';
import { runEditorialCycle, type CycleOutcome } from '../src/scheduler/cycle.js';
import {
  freshState,
  loadSchedulerState,
  saveSchedulerState,
  capDay,
  type SchedulerState,
} from '../src/scheduler/state.js';
import { HOUR_MS, loadSchedulerConfig, SchedulerConfigSchema, type SchedulerConfig } from '../src/scheduler/settings.js';
import type { PipelineResult } from '../src/pipeline/run.js';
import type { DeliveryReport, DeliveryRecord } from '../src/delivery/deposit.js';
import type { HealthOutcome } from '../src/gateway-client.js';
import type { Publication } from '../src/pipeline/publication.js';

/* ─────────────────────────── horloge simulée ─────────────────────────── */

/**
 * Le temps est une DÉPENDANCE injectée, pas un fait. Sans cela, la moitié de ce
 * lot serait intestable : personne n'attend trois heures pour vérifier une
 * cadence de veille.
 */
class FakeClock {
  constructor(private ms: number) {}

  now = (): Date => new Date(this.ms);

  advance(ms: number): void {
    this.ms += ms;
  }

  /** `sleep` injecté : avance l'horloge d'un coup au lieu d'attendre. */
  sleep = (ms: number, signal: AbortSignal): Promise<void> => {
    if (!signal.aborted) this.advance(ms);
    return Promise.resolve();
  };
}

const CONFIG: SchedulerConfig = {
  veille_interval_hours: 3,
  startup_catchup_hours: 4,
  daily_post_cap: 5,
  // La MÊME frontière de jour que le `daily_cap` du Gateway (contrat §7).
  cap_timezone: 'Europe/Paris',
};

const PARIS = CONFIG.cap_timezone;

/** 2026-08-20 03:47 UTC = 06:47 à Antananarivo — l'heure d'allumage du PC. */
const MORNING = Date.UTC(2026, 7, 20, 3, 47);

function stateAt(lastRun: number | null, posted = 0, gatewayClosed = false): SchedulerState {
  return {
    last_run_at: lastRun === null ? null : new Date(lastRun).toISOString(),
    ledger: { date: capDay(new Date(MORNING), PARIS), posted, gateway_closed: gatewayClosed, published_titles: [] },
  };
}

function ran(
  created: number,
  extra: Partial<{ rateLimited: boolean; duplicates: number; titles: string[] }> = {},
): CycleOutcome {
  return {
    kind: 'ran',
    report: {
      generated: created,
      created,
      createdTitles: extra.titles ?? [],
      duplicates: extra.duplicates ?? 0,
      refused: extra.rateLimited === true ? 1 : 0,
      errors: 0,
      rateLimited: extra.rateLimited ?? false,
      failure: null,
    },
  };
}

interface Harness {
  scheduler: Scheduler;
  clock: FakeClock;
  events: SchedulerEvent[];
  /** Plafond demandé à chaque cycle, dans l'ordre. */
  requests: number[];
  /** Sujets déjà publiés transmis à chaque cycle, dans l'ordre (Correctif 2). */
  published: string[][];
  written: SchedulerState[];
}

/**
 * Monte un scheduler à temps simulé. `script` décrit ce que rend chaque cycle,
 * dans l'ordre ; chaque cycle consomme aussi `cycleDurationMs` d'horloge.
 */
function harness(options: {
  state: SchedulerState;
  script: Array<CycleOutcome | Error>;
  startAt?: number;
  cycleDurationMs?: number;
  /** Nombre de cycles après lequel on arrête la boucle. */
  stopAfter?: number;
  config?: SchedulerConfig;
}): Harness {
  const clock = new FakeClock(options.startAt ?? MORNING);
  const events: SchedulerEvent[] = [];
  const requests: number[] = [];
  const published: string[][] = [];
  const written: SchedulerState[] = [];
  let index = 0;

  const limit = options.stopAfter ?? options.script.length;
  let ticks = 0;

  const deps: SchedulerDeps = {
    now: clock.now,
    sleep: clock.sleep,
    readState: () => structuredClone(options.state),
    writeState: (state) => {
      written.push(structuredClone(state));
    },
    onEvent: (event) => {
      events.push(event);
      // On compte les TOURS DE BOUCLE, pas les appels au pipeline : un cycle
      // sauté (plafond atteint) n'appelle pas `runCycle` mais reste un tour, et
      // la boucle doit s'arrêter dessus — sinon elle tourne jusqu'au changement
      // de jour UTC, qui remet le plafond à zéro.
      if (event.kind === 'cycle_finished') {
        ticks += 1;
        if (ticks >= limit) scheduler.stop();
      }
    },
    runCycle: async (request) => {
      requests.push(request.maxPosts);
      published.push([...request.publishedTitles]);
      clock.advance(options.cycleDurationMs ?? 60_000);
      const step = options.script[index] ?? ran(0);
      index += 1;
      if (step instanceof Error) throw step;
      return Promise.resolve(step);
    },
  };

  const scheduler = new Scheduler(options.config ?? CONFIG, deps);
  return { scheduler, clock, events, requests, published, written };
}

const started = (events: SchedulerEvent[]): Array<Extract<SchedulerEvent, { kind: 'cycle_started' }>> =>
  events.filter((e): e is Extract<SchedulerEvent, { kind: 'cycle_started' }> => e.kind === 'cycle_started');

const finished = (events: SchedulerEvent[]): Array<Extract<SchedulerEvent, { kind: 'cycle_finished' }>> =>
  events.filter((e): e is Extract<SchedulerEvent, { kind: 'cycle_finished' }> => e.kind === 'cycle_finished');

/* ───────────────────── 1. rattrapage au démarrage ───────────────────── */

describe('rattrapage au démarrage', () => {
  it('lance un cycle immédiatement si le dernier date de plus de N heures', async () => {
    // PC éteint la nuit : dernier cycle hier 18:30 UTC (21:30 locales).
    const lastNight = Date.UTC(2026, 7, 19, 18, 30);
    const h = harness({ state: stateAt(lastNight), script: [ran(2)] });

    const first = h.scheduler.firstDueAt(new Date(MORNING));
    expect(first.trigger).toBe('catchup');
    expect(first.dueAt.getTime()).toBe(MORNING);

    await h.scheduler.start();

    // Le cycle part à l'instant du démarrage, pas à un créneau fixe : c'est ce
    // qui s'adapte à l'heure réelle d'allumage.
    expect(started(h.events)).toHaveLength(1);
    expect(started(h.events)[0]?.trigger).toBe('catchup');
    expect(started(h.events)[0]?.at.getTime()).toBe(MORNING);
  });

  it('n’attend pas de créneau du tout lorsqu’aucun cycle n’a jamais tourné', () => {
    const h = harness({ state: freshState(new Date(MORNING), PARIS), script: [ran(1)] });
    const first = h.scheduler.firstDueAt(new Date(MORNING));
    expect(first).toEqual({ dueAt: new Date(MORNING), trigger: 'catchup' });
  });

  it('n’en lance AUCUN si le dernier cycle date de moins de N heures', async () => {
    // Relance du scheduler 90 minutes après un cycle : sous le seuil de 4 h.
    const h = harness({ state: stateAt(MORNING - 90 * 60_000), script: [ran(1)] });

    const first = h.scheduler.firstDueAt(new Date(MORNING));
    expect(first.trigger).toBe('veille');
    // Le « sinon » compte depuis MAINTENANT, pas depuis last_run_at : sans quoi
    // N vaudrait M et le seuil de rattrapage ne servirait à rien.
    expect(first.dueAt.getTime()).toBe(MORNING + 3 * HOUR_MS);

    await h.scheduler.start();
    // Le premier cycle n'a lieu qu'après l'attente de veille, pas au démarrage.
    expect(started(h.events)[0]?.at.getTime()).toBe(MORNING + 3 * HOUR_MS);
    expect(started(h.events)[0]?.trigger).toBe('veille');
  });

  it('traite un last_run_at dans le futur comme un simple créneau de veille', () => {
    const h = harness({ state: stateAt(MORNING + 5 * HOUR_MS), script: [] });
    expect(h.scheduler.firstDueAt(new Date(MORNING)).trigger).toBe('veille');
  });
});

/* ───────────────────────── 2. veille périodique ───────────────────────── */

describe('veille périodique', () => {
  it('relance un cycle toutes les M heures, comptées depuis la FIN du précédent', async () => {
    const lastNight = Date.UTC(2026, 7, 19, 18, 30);
    const h = harness({
      state: stateAt(lastNight),
      script: [ran(1), ran(1), ran(1)],
      cycleDurationMs: 4 * 60_000, // un cycle réel dure quelques minutes
    });

    await h.scheduler.start();

    const times = started(h.events).map((e) => e.at.getTime());
    expect(times).toHaveLength(3);
    expect(times[0]).toBe(MORNING); // rattrapage
    // Fin du 1er cycle = MORNING + 4 min ; +3 h → départ du 2e.
    expect(times[1]).toBe(MORNING + 4 * 60_000 + 3 * HOUR_MS);
    expect(times[2]).toBe(MORNING + 8 * 60_000 + 6 * HOUR_MS);

    // Aucun intervalle inférieur à M : la cadence ne se rattrape jamais en rafale.
    for (let i = 1; i < times.length; i += 1) {
      expect((times[i] as number) - (times[i - 1] as number)).toBeGreaterThanOrEqual(3 * HOUR_MS);
    }
  });

  it('s’arrête sur stop() sans entamer le cycle suivant', async () => {
    const h = harness({ state: stateAt(Date.UTC(2026, 7, 19, 18, 30)), script: [ran(1)], stopAfter: 1 });
    await h.scheduler.start();
    expect(started(h.events)).toHaveLength(1);
    expect(h.events.at(-1)?.kind).toBe('stopped');
  });
});

/* ──────────────────────── 3. anti-chevauchement ──────────────────────── */

describe('anti-chevauchement', () => {
  it('refuse un second cycle tant que le premier n’est pas terminé', async () => {
    const clock = new FakeClock(MORNING);
    const events: SchedulerEvent[] = [];
    let release: (() => void) | null = null;
    let concurrent = 0;
    let maxConcurrent = 0;

    const scheduler = new Scheduler(CONFIG, {
      now: clock.now,
      sleep: clock.sleep,
      readState: () => stateAt(null),
      writeState: () => undefined,
      onEvent: (event) => events.push(event),
      runCycle: async () => {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        // Seul le premier cycle reste suspendu : c'est celui pendant lequel on
        // tente d'en lancer un second.
        if (release === null) await new Promise<void>((resolve) => (release = resolve));
        concurrent -= 1;
        return ran(1);
      },
    });

    const first = scheduler.runOnce();
    await Promise.resolve(); // laisse le premier cycle entrer dans runCycle

    // Un déclencheur concurrent pendant qu'un cycle tourne : refusé, PAS empilé.
    const second = await scheduler.runOnce();
    expect(second).toEqual({ kind: 'busy' });
    expect(events.some((e) => e.kind === 'overlap_prevented')).toBe(true);

    (release as unknown as () => void)();
    await first;

    expect(maxConcurrent).toBe(1);
    // Le verrou se relâche : le cycle suivant passe normalement.
    expect((await scheduler.runOnce()).kind).toBe('ran');
  });

  it('un cycle plus long que l’intervalle ne se fait pas doubler par la boucle', async () => {
    // Cycle de 4 h avec une veille de 3 h : le créneau suivant est déjà passé
    // quand le cycle rend la main. La boucle enchaîne — elle ne superpose pas.
    let overlapping = 0;
    const clock = new FakeClock(MORNING);
    const events: SchedulerEvent[] = [];
    let count = 0;

    const scheduler = new Scheduler(CONFIG, {
      now: clock.now,
      sleep: clock.sleep,
      readState: () => stateAt(null),
      writeState: () => undefined,
      onEvent: (event) => events.push(event),
      runCycle: async () => {
        overlapping += 1;
        expect(overlapping).toBe(1);
        clock.advance(4 * HOUR_MS);
        overlapping -= 1;
        count += 1;
        if (count === 3) scheduler.stop();
        return Promise.resolve(ran(0));
      },
    });

    await scheduler.start();
    expect(started(events)).toHaveLength(3);
  });
});

/* ───────────────────── 4. plafond sur la journée ───────────────────── */

describe('plafond journalier', () => {
  it('tient sur la somme des cycles, pas par cycle', async () => {
    const h = harness({
      state: stateAt(Date.UTC(2026, 7, 19, 18, 30)),
      script: [ran(3), ran(2), ran(0), ran(0)],
    });

    await h.scheduler.start();

    // Le plafond restant est passé à chaque cycle : 5, puis 5-3=2, puis 0 → sauté.
    expect(h.requests).toEqual([5, 2]);
    const outcomes = finished(h.events).map((e) => e.outcome);
    expect(outcomes[2]).toMatchObject({ kind: 'skipped', reason: 'engine_cap' });
    expect(outcomes[3]).toMatchObject({ kind: 'skipped', reason: 'engine_cap' });
    // Somme des posts déposés sur la journée = le plafond, jamais au-delà.
    expect(h.scheduler.snapshot().ledger.posted).toBe(5);
    expect(h.scheduler.remainingToday()).toBe(0);
  });

  it('ne compte QUE les 201 : un doublon idempotent n’a rien publié', async () => {
    const h = harness({
      state: stateAt(Date.UTC(2026, 7, 19, 18, 30)),
      script: [ran(1, { duplicates: 2 }), ran(0)],
    });
    await h.scheduler.start();
    expect(h.scheduler.snapshot().ledger.posted).toBe(1);
    expect(h.requests[1]).toBe(4);
  });

  it('un 429 du Gateway ferme la journée : plus aucune génération', async () => {
    const h = harness({
      state: stateAt(Date.UTC(2026, 7, 19, 18, 30)),
      script: [ran(1, { rateLimited: true }), ran(0), ran(0)],
    });

    await h.scheduler.start();

    // Un seul appel au pipeline : les cycles suivants sont sautés SANS toucher
    // au GPU ni au réseau — le Gateway a déjà dit non pour la journée.
    expect(h.requests).toEqual([5]);
    expect(finished(h.events)[1]?.outcome).toMatchObject({ kind: 'skipped', reason: 'gateway_cap' });
    expect(h.scheduler.snapshot().ledger.gateway_closed).toBe(true);
    expect(h.scheduler.remainingToday()).toBe(0);
  });

  it('repart de zéro au changement de jour UTC', async () => {
    const yesterday = Date.UTC(2026, 7, 19, 18, 30);
    const h = harness({
      state: { last_run_at: new Date(yesterday).toISOString(), ledger: { date: '2026-08-19', posted: 5, gateway_closed: true, published_titles: [] } },
      script: [ran(2)],
    });

    await h.scheduler.start();

    expect(h.events.some((e) => e.kind === 'day_rolled')).toBe(true);
    expect(h.requests).toEqual([5]);
    expect(h.scheduler.snapshot().ledger).toMatchObject({ date: '2026-08-20', posted: 2, gateway_closed: false });
  });

  it('enregistre la VÉRITÉ si un cycle a déposé plus que son plafond', async () => {
    // Ne peut pas arriver en pratique — le plafond descend jusqu'à
    // `generation_cap`. Mais si cela arrivait, le compteur ne doit PAS être
    // rogné : ces posts existent côté Laravel, les sous-compter rouvrirait la
    // journée sur des places déjà prises. La journée se ferme, simplement.
    const h = harness({ state: stateAt(Date.UTC(2026, 7, 19, 18, 30), 4), script: [ran(3), ran(0)] });
    await h.scheduler.start();
    expect(h.requests).toEqual([1]);
    expect(h.scheduler.snapshot().ledger.posted).toBe(7);
    expect(h.scheduler.remainingToday()).toBe(0);
  });

  it('reprend le compteur d’une exécution précédente du MÊME jour', async () => {
    // Le scheduler a été relancé après avoir déjà déposé 4 posts ce matin.
    const h = harness({ state: stateAt(Date.UTC(2026, 7, 19, 18, 30), 4), script: [ran(1), ran(0)] });
    await h.scheduler.start();
    expect(h.requests[0]).toBe(1);
  });
});

/* ─────────────────────────── 5. résilience ─────────────────────────── */

describe('résilience', () => {
  it('survit à un cycle qui lève, et replanifie le suivant normalement', async () => {
    const h = harness({
      state: stateAt(Date.UTC(2026, 7, 19, 18, 30)),
      script: [new Error('Ollama injoignable'), ran(2)],
    });

    await h.scheduler.start();

    const outcomes = finished(h.events).map((e) => e.outcome);
    expect(outcomes[0]).toMatchObject({ kind: 'failed', message: 'Ollama injoignable' });
    // Le scheduler n'est pas mort : le cycle suivant a bien eu lieu, à l'heure.
    expect(started(h.events)).toHaveLength(2);
    expect(started(h.events)[1]?.at.getTime()).toBe(MORNING + 60_000 + 3 * HOUR_MS);
    expect(h.scheduler.snapshot().ledger.posted).toBe(2);
  });

  it('un cycle en échec ne consomme aucune place du plafond', async () => {
    const h = harness({
      state: stateAt(Date.UTC(2026, 7, 19, 18, 30)),
      script: [{ kind: 'failed', message: 'réseau coupé' }, ran(0)],
    });
    await h.scheduler.start();
    expect(h.requests).toEqual([5, 5]);
  });

  it('estampille last_run_at même quand le cycle échoue', async () => {
    const h = harness({ state: stateAt(Date.UTC(2026, 7, 19, 18, 30)), script: [new Error('boum')], stopAfter: 1 });
    await h.scheduler.start();
    expect(h.written.at(-1)?.last_run_at).toBe(new Date(MORNING + 60_000).toISOString());
  });

  it('survit à un état non enregistrable (disque plein) sans arrêter la boucle', async () => {
    const clock = new FakeClock(MORNING);
    const events: SchedulerEvent[] = [];
    let count = 0;
    const scheduler = new Scheduler(CONFIG, {
      now: clock.now,
      sleep: clock.sleep,
      readState: () => stateAt(Date.UTC(2026, 7, 19, 18, 30)),
      writeState: () => {
        throw new Error('ENOSPC');
      },
      onEvent: (event) => events.push(event),
      runCycle: () => {
        clock.advance(60_000);
        count += 1;
        if (count === 2) scheduler.stop();
        return Promise.resolve(ran(1));
      },
    });

    await scheduler.start();
    expect(events.some((e) => e.kind === 'state_error')).toBe(true);
    expect(started(events)).toHaveLength(2);
  });
});

/* ──────────────────────── 6. le cycle lui-même ──────────────────────── */

function health(overrides: Partial<{ enabled: boolean; count: number; cap: number; remaining: number }> = {}): HealthOutcome {
  return {
    kind: 'ok',
    status: 200,
    health: {
      automation_enabled: overrides.enabled ?? true,
      daily_cap: overrides.cap ?? 5,
      count_today: overrides.count ?? 0,
      remaining_today: overrides.remaining ?? 5,
      server_time_utc: '2026-08-20T03:47:00Z',
      contract_version: 'v1',
    },
  };
}

const publication = (): Publication => ({ payload: { agent_slug: 'lpdp-premium' } }) as unknown as Publication;

function pipelineResult(count: number, stopped: PipelineResult['stopped'] = 'cap_reached'): PipelineResult {
  return {
    collected: null,
    scanned: 100,
    eligible: 10,
    topicDropped: [],
    attempts: count,
    publications: Array.from({ length: count }, publication),
    rejections: [],
    stopped,
    failure: stopped === 'llm_failure' ? { message: 'timeout' } : null,
  };
}

function deliveryReport(created: number, rateLimited = false): DeliveryReport {
  const records = [
    // Le titre de l'article source fait partie du record depuis le Correctif 2 :
    // c'est lui que le cycle remonte au registre du jour (`createdTitles`).
    ...Array.from(
      { length: created },
      (_, index) =>
        ({
          disposition: 'created',
          code: null,
          publication: { item: { title: `Article déposé ${index + 1}` } },
        }) as unknown as DeliveryRecord,
    ),
    ...(rateLimited ? [{ disposition: 'refused', code: 'rate_limited' } as unknown as DeliveryRecord] : []),
  ];
  return {
    records,
    created,
    duplicates: 0,
    refused: rateLimited ? 1 : 0,
    errors: 0,
    skipped: 0,
    halt: null,
  };
}

describe('un cycle', () => {
  it('interroge /health AVANT de générer, et s’arrête sur kill switch fermé', async () => {
    let generated = false;
    const outcome = await runEditorialCycle(
      { maxPosts: 5, publishedTitles: [] },
      {
        health: () => Promise.resolve(health({ enabled: false })),
        runPipeline: () => {
          generated = true;
          return Promise.resolve(pipelineResult(0));
        },
        deliver: () => Promise.resolve(deliveryReport(0)),
      },
    );

    expect(outcome).toMatchObject({ kind: 'skipped', reason: 'kill_switch' });
    // Le point du /health préalable : aucune seconde de GPU dépensée.
    expect(generated).toBe(false);
  });

  it('s’arrête avant génération quand le Gateway n’a plus de place (429 annoncé)', async () => {
    let generated = false;
    const outcome = await runEditorialCycle(
      { maxPosts: 5, publishedTitles: [] },
      {
        health: () => Promise.resolve(health({ count: 5, remaining: 0 })),
        runPipeline: () => {
          generated = true;
          return Promise.resolve(pipelineResult(0));
        },
        deliver: () => Promise.resolve(deliveryReport(0)),
      },
    );

    expect(outcome).toMatchObject({ kind: 'skipped', reason: 'gateway_cap' });
    expect(generated).toBe(false);
  });

  it('retient le plus BAS des deux plafonds — celui du Gateway prime', async () => {
    const caps: number[] = [];
    await runEditorialCycle(
      { maxPosts: 5, publishedTitles: [] },
      {
        health: () => Promise.resolve(health({ count: 3, remaining: 2 })),
        runPipeline: (cap) => {
          caps.push(cap);
          return Promise.resolve(pipelineResult(2));
        },
        deliver: () => Promise.resolve(deliveryReport(2)),
      },
    );
    expect(caps).toEqual([2]);
  });

  it('remonte le 429 rencontré à l’envoi', async () => {
    const outcome = await runEditorialCycle(
      { maxPosts: 5, publishedTitles: [] },
      {
        health: () => Promise.resolve(health()),
        runPipeline: () => Promise.resolve(pipelineResult(3)),
        deliver: () => Promise.resolve(deliveryReport(1, true)),
      },
    );
    expect(outcome).toMatchObject({ kind: 'ran', report: { created: 1, rateLimited: true } });
  });

  it('traite un /health injoignable comme un échec, pas comme une journée vide', async () => {
    const outcome = await runEditorialCycle(
      { maxPosts: 5, publishedTitles: [] },
      {
        health: () =>
          Promise.resolve({
            kind: 'error',
            code: 'network_error',
            status: 0,
            message: 'ECONNREFUSED',
            body: null,
          } as HealthOutcome),
        runPipeline: () => Promise.resolve(pipelineResult(0)),
        deliver: () => Promise.resolve(deliveryReport(0)),
      },
    );
    expect(outcome.kind).toBe('failed');
  });

  it('n’envoie rien quand le pipeline n’a rien produit', async () => {
    let delivered = false;
    const outcome = await runEditorialCycle(
      { maxPosts: 5, publishedTitles: [] },
      {
        health: () => Promise.resolve(health()),
        runPipeline: () => Promise.resolve(pipelineResult(0, 'no_candidate')),
        deliver: () => {
          delivered = true;
          return Promise.resolve(deliveryReport(0));
        },
      },
    );
    expect(delivered).toBe(false);
    expect(outcome).toMatchObject({ kind: 'ran', report: { created: 0 } });
  });

  it('distingue une panne Ollama sans draft d’une journée sans actualité', async () => {
    const outcome = await runEditorialCycle(
      { maxPosts: 5, publishedTitles: [] },
      {
        health: () => Promise.resolve(health()),
        runPipeline: () => Promise.resolve(pipelineResult(0, 'llm_failure')),
        deliver: () => Promise.resolve(deliveryReport(0)),
      },
    );
    expect(outcome.kind).toBe('failed');
  });

  it('envoie quand même les drafts déjà produits avant une panne Ollama', async () => {
    const outcome = await runEditorialCycle(
      { maxPosts: 5, publishedTitles: [] },
      {
        health: () => Promise.resolve(health()),
        runPipeline: () => Promise.resolve(pipelineResult(2, 'llm_failure')),
        deliver: () => Promise.resolve(deliveryReport(2)),
      },
    );
    expect(outcome).toMatchObject({ kind: 'ran', report: { created: 2, failure: 'timeout' } });
  });
});

/* ─────────────────────── 7. état persistant ─────────────────────── */

describe('état persistant', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ce-scheduler-'));

  it('fait un aller-retour fidèle sur disque', () => {
    const path = join(dir, 'state.json');
    const state = stateAt(MORNING, 3);
    saveSchedulerState(state, path);
    expect(loadSchedulerState(new Date(MORNING), PARIS, path)).toEqual({ state, recovered: null });
  });

  it('repart à neuf, en le DISANT, si l’état est corrompu', () => {
    const path = join(dir, 'corrompu.json');
    writeFileSync(path, '{"last_run_at": ', 'utf8');
    const loaded = loadSchedulerState(new Date(MORNING), PARIS, path);
    expect(loaded.state.last_run_at).toBeNull();
    expect(loaded.recovered).not.toBeNull();
  });

  it('repart à neuf sur une forme inattendue', () => {
    const path = join(dir, 'forme.json');
    writeFileSync(path, JSON.stringify({ last_run_at: 12 }), 'utf8');
    expect(loadSchedulerState(new Date(MORNING), PARIS, path).recovered).not.toBeNull();
  });

  it('ne signale rien au tout premier lancement', () => {
    expect(loadSchedulerState(new Date(MORNING), PARIS, join(dir, 'absent.json'))).toEqual({
      state: freshState(new Date(MORNING), PARIS),
      recovered: null,
    });
  });

  it('écrit de façon atomique : aucun fichier .tmp ne subsiste', () => {
    const path = join(dir, 'atomique.json');
    saveSchedulerState(stateAt(MORNING), path);
    expect(() => readFileSync(`${path}.tmp`, 'utf8')).toThrow();
    expect(JSON.parse(readFileSync(path, 'utf8')) as unknown).toMatchObject({ ledger: { posted: 0 } });
  });

  it('reproduit EXACTEMENT la fenêtre de jour du Gateway (AutomationQuotaTest)', () => {
    // Instant repris tel quel du test Laravel `test_la_fenetre_du_jour_est_calculee_en_europe_paris` :
    // 2026-08-18 21:30 UTC = 23:30 à Paris → jour civil parisien encore le 18,
    // fenêtre [2026-08-17 22:00 UTC, 2026-08-18 22:00 UTC[.
    expect(capDay(new Date('2026-08-18T21:30:00Z'), PARIS)).toBe('2026-08-18');
    // Une minute avant la borne : encore le 18. À la borne : le 19.
    expect(capDay(new Date('2026-08-18T21:59:59Z'), PARIS)).toBe('2026-08-18');
    expect(capDay(new Date('2026-08-18T22:00:00Z'), PARIS)).toBe('2026-08-19');
  });

  it('suit le changement d’heure — un jour de bascule ne dure pas 24 h', () => {
    // Le Laravel écrit `addDay()` et non `addHours(24)` pour cette raison.
    // Hiver (CET, UTC+1) : la frontière tombe à 23:00 UTC, pas 22:00.
    expect(capDay(new Date('2026-01-15T22:30:00Z'), PARIS)).toBe('2026-01-15');
    expect(capDay(new Date('2026-01-15T23:00:00Z'), PARIS)).toBe('2026-01-16');
  });

  it('n’est ni le jour UTC, ni celui d’Asia/Dhaka, ni celui de la machine', () => {
    // 2026-08-20 22:30 UTC : le jour PARISIEN a déjà basculé au 21, le jour UTC
    // non. C'est précisément la fenêtre où un compteur en UTC bloquerait des
    // places que le Gateway accorde encore.
    const instant = new Date('2026-08-20T22:30:00Z');
    expect(capDay(instant, PARIS)).toBe('2026-08-21');
    expect(instant.toISOString().slice(0, 10)).toBe('2026-08-20');
    // Contre-preuve, comme côté Laravel : Asia/Dhaka (config/app.php) ferait
    // basculer la journée à 18:00 UTC, encore plus tôt. Le contrat §7 l'interdit.
    expect(capDay(new Date('2026-08-20T18:30:00Z'), 'Asia/Dhaka')).toBe('2026-08-21');
    expect(capDay(new Date('2026-08-20T18:30:00Z'), PARIS)).toBe('2026-08-20');
  });

  it('le compteur bascule sur la frontière du Gateway, pas sur minuit UTC', async () => {
    // Scheduler encore allumé à 01:30 heure de Tana (22:30 UTC) : Paris est déjà
    // demain. Le plafond doit être rouvert — un jour UTC l'aurait gardé fermé
    // deux heures de plus.
    const lateNight = Date.UTC(2026, 7, 20, 22, 30);
    const h = harness({
      state: {
        last_run_at: new Date(lateNight - 5 * HOUR_MS).toISOString(),
        ledger: { date: '2026-08-20', posted: 5, gateway_closed: true, published_titles: [] },
      },
      startAt: lateNight,
      script: [ran(1)],
    });

    await h.scheduler.start();

    expect(h.events.some((e) => e.kind === 'day_rolled')).toBe(true);
    expect(h.requests).toEqual([5]);
    expect(h.scheduler.snapshot().ledger.date).toBe('2026-08-21');
  });
});

/* ─────────────────────── 8. configuration ─────────────────────── */

describe('configuration du scheduler', () => {
  it('charge le fichier réel du dépôt', () => {
    const config = loadSchedulerConfig();
    expect(config.veille_interval_hours).toBeGreaterThan(0);
    expect(config.startup_catchup_hours).toBeGreaterThanOrEqual(config.veille_interval_hours);
  });

  it('SENTINELLE — le fuseau du plafond est celui du Gateway', () => {
    // Doit rester identique à `automation.cap_timezone` côté Laravel
    // (config/automation.php, défaut Europe/Paris). Si ce test tombe, c'est que
    // quelqu'un a changé la frontière de jour d'UN SEUL côté du contrat : les
    // deux plafonds se désynchroniseront chaque nuit.
    expect(loadSchedulerConfig().cap_timezone).toBe('Europe/Paris');
  });

  it('exige le fuseau, et refuse un fuseau inconnu', () => {
    const { cap_timezone: _omis, ...sansFuseau } = CONFIG;
    // Aucune valeur par défaut : un défaut silencieux laisserait la dérive
    // s'installer sans que personne ne l'ait décidée.
    expect(SchedulerConfigSchema.safeParse(sansFuseau).success).toBe(false);
    expect(SchedulerConfigSchema.safeParse({ ...CONFIG, cap_timezone: 'Nawak/Zone' }).success).toBe(false);
    expect(SchedulerConfigSchema.safeParse({ ...CONFIG, cap_timezone: 'UTC' }).success).toBe(true);
  });

  it('refuse un seuil de rattrapage inférieur à l’intervalle de veille', () => {
    // Sinon relancer le scheduler juste après l'avoir fermé relancerait un
    // cycle complet, et N ne voudrait plus rien dire.
    const result = SchedulerConfigSchema.safeParse({
      veille_interval_hours: 3,
      startup_catchup_hours: 2,
      daily_post_cap: 5,
    });
    expect(result.success).toBe(false);
  });

  it('refuse une clé inconnue et une valeur nulle', () => {
    expect(SchedulerConfigSchema.safeParse({ ...CONFIG, inconnu: 1 }).success).toBe(false);
    expect(SchedulerConfigSchema.safeParse({ ...CONFIG, veille_interval_hours: 0 }).success).toBe(false);
  });

  it('la cadence vient bien du fichier, pas d’une constante de la boucle', async () => {
    // Le lot exige que tout le temporel soit en configuration : on le prouve en
    // changeant la config et en observant la cadence changer.
    const h = harness({
      state: stateAt(Date.UTC(2026, 7, 19, 18, 30)),
      script: [ran(0), ran(0)],
      cycleDurationMs: 0,
      config: { ...CONFIG, veille_interval_hours: 1.5 },
    });
    await h.scheduler.start();
    const times = started(h.events).map((e) => e.at.getTime());
    expect((times[1] as number) - (times[0] as number)).toBe(1.5 * HOUR_MS);
  });
});

/* ─────────────────────── 9. l'attente réelle ─────────────────────── */

describe('sleep réel', () => {
  it('résout immédiatement si le signal est déjà déclenché', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(sleep(10_000, controller.signal)).resolves.toBeUndefined();
  });

  it('est écourté par un abort — Ctrl+C ne fait pas attendre trois heures', async () => {
    const controller = new AbortController();
    const started = Date.now();
    const waiting = sleep(3 * HOUR_MS, controller.signal);
    controller.abort();
    await waiting;
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

/* ───────────── Correctif 2 — la mémoire des sujets du jour ───────────── */

describe('registre des sujets publiés (Correctif 2)', () => {
  it('transmet au cycle les sujets déjà déposés dans la journée', () => {
    const state = stateAt(MORNING - 5 * HOUR_MS);
    state.ledger.published_titles = ['Google Pixel 11 Pro XL : plus abouti et plus cher'];
    const h = harness({ state, script: [ran(1)] });

    return h.scheduler.start().then(() => {
      expect(h.published[0]).toEqual(['Google Pixel 11 Pro XL : plus abouti et plus cher']);
    });
  });

  it('inscrit au registre les titres réellement déposés, et les cumule', async () => {
    const h = harness({
      state: stateAt(MORNING - 5 * HOUR_MS),
      script: [ran(1, { titles: ['Le Fairphone 6 se répare en dix minutes'] }), ran(1, { titles: ['iPhone 17 Pro'] })],
    });

    await h.scheduler.start();

    // Le second cycle reçoit ce que le premier a déposé : c'est exactement le
    // scénario « un Pixel à 7 h, un autre proposé à 13 h ».
    expect(h.published[1]).toEqual(['Le Fairphone 6 se répare en dix minutes']);
    expect(h.written.at(-1)?.ledger.published_titles).toEqual([
      'Le Fairphone 6 se répare en dix minutes',
      'iPhone 17 Pro',
    ]);
  });

  it('LA FENÊTRE : le changement de jour efface les sujets, comme il efface le compteur', async () => {
    // Deux articles sur le même produit à plusieurs jours d'écart sont
    // acceptables — l'actualité évolue. La fenêtre n'est pas une règle de plus :
    // c'est celle du plafond (`cap_timezone`), et le registre en hérite.
    const lateNight = Date.UTC(2026, 7, 20, 22, 30); // 00:30 à Paris, donc le 21
    const h = harness({
      startAt: lateNight,
      state: {
        last_run_at: new Date(lateNight - 5 * HOUR_MS).toISOString(),
        ledger: {
          date: '2026-08-20',
          posted: 3,
          gateway_closed: false,
          published_titles: ['Google Pixel 11 Pro XL : plus abouti et plus cher'],
        },
      },
      script: [ran(1)],
    });

    await h.scheduler.start();

    expect(h.events.some((e) => e.kind === 'day_rolled')).toBe(true);
    expect(h.published[0]).toEqual([]);
  });

  it('un état écrit AVANT le correctif se charge sans remettre le compteur à zéro', () => {
    // Le champ manque dans les états déjà sur disque. Le refuser ferait repartir
    // le registre à neuf — donc rouvrirait le plafond du jour sur des places
    // déjà prises. `default([])` évite précisément cela.
    const dir = mkdtempSync(join(tmpdir(), 'ce-topic-'));
    const path = join(dir, 'state.json');
    writeFileSync(
      path,
      JSON.stringify({ last_run_at: '2026-08-22T13:01:27.726Z', ledger: { date: '2026-08-22', posted: 4, gateway_closed: false } }),
      'utf8',
    );

    const loaded = loadSchedulerState(new Date(MORNING), PARIS, path);

    expect(loaded.recovered).toBeNull();
    expect(loaded.state.ledger.posted).toBe(4);
    expect(loaded.state.ledger.published_titles).toEqual([]);
  });

  it('un état fraîchement écrit porte le champ, et se relit à l’identique', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ce-topic-'));
    const path = join(dir, 'state.json');
    const state = freshState(new Date(MORNING), PARIS);
    state.ledger.published_titles = ['iPhone 17 Pro : Apple revoit le châssis'];

    saveSchedulerState(state, path);

    expect(loadSchedulerState(new Date(MORNING), PARIS, path).state).toEqual(state);
  });
});

describe('titres remontés par un cycle (Correctif 2)', () => {
  it('ne retient QUE les 201 : un doublon idempotent n’a rien mis dans le feed', async () => {
    const record = (disposition: string, title: string): DeliveryRecord =>
      ({ disposition, code: null, publication: { item: { title } } }) as unknown as DeliveryRecord;

    const outcome = await runEditorialCycle(
      { maxPosts: 5, publishedTitles: [] },
      {
        health: () => Promise.resolve(health({ remaining: 5 })),
        runPipeline: () => Promise.resolve(pipelineResult(2)),
        deliver: () =>
          Promise.resolve({
            records: [record('created', 'Le Fairphone 6 se répare'), record('duplicate', 'iPhone 17 Pro')],
            created: 1,
            duplicates: 1,
            refused: 0,
            errors: 0,
            skipped: 0,
            halt: null,
          }),
      },
    );

    expect(outcome.kind).toBe('ran');
    if (outcome.kind !== 'ran') return;
    expect(outcome.report.created).toBe(1);
    expect(outcome.report.createdTitles).toEqual(['Le Fairphone 6 se répare']);
  });

  it('passe au pipeline les sujets du jour reçus du scheduler', async () => {
    let seen: string[] | null = null;

    await runEditorialCycle(
      { maxPosts: 5, publishedTitles: ['Google Pixel 11 Pro XL'] },
      {
        health: () => Promise.resolve(health({ remaining: 5 })),
        runPipeline: (_cap, publishedTitles) => {
          seen = publishedTitles;
          return Promise.resolve(pipelineResult(0, 'no_candidate'));
        },
        deliver: () => Promise.resolve(deliveryReport(0)),
      },
    );

    expect(seen).toEqual(['Google Pixel 11 Pro XL']);
  });
});
