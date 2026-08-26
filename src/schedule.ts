/**
 * CE-Lot 5 — le scheduler.
 *
 *   npm run schedule            # PLAN : dit quand le prochain cycle partirait, et sort
 *   npm run schedule -- --send  # LANCE la boucle, en ENVOI RÉEL, jusqu'à Ctrl+C
 *
 * ⚠️ Comme `npm run pipeline`, l'envoi exige `--send`, et pour la même raison :
 * une exécution distraite doit être inoffensive. Ici le risque est plus grand
 * encore — un scheduler lancé par mégarde ne dépose pas un post, il en dépose
 * toute la journée.
 *
 * Ce process se lance À LA MAIN le matin et reste au premier plan dans un
 * terminal. Voir `scheduler/loop.ts` pour le pourquoi du modèle temporel.
 */
import { loadConfig, loadDotEnv, loadOllamaConfig, loadPexelsConfig } from './config.js';
import { GatewayClient } from './gateway-client.js';
import { loadPersonasFile } from './editorial/persona.js';
import { loadScoringConfig } from './editorial/scoring.js';
import { describeCollision, loadTopicConfig } from './editorial/topic.js';
import { enabledFeeds, loadFeeds } from './sources/feeds.js';
import { runCollection, totals } from './sources/collect.js';
import { DEFAULT_DB_PATH, SourceStore } from './sources/store.js';
import { generateDraft } from './generation/generator.js';
import { loadPromptTemplate } from './generation/prompt.js';
import { OllamaClient } from './generation/ollama-client.js';
import { PexelsClient } from './illustration/pexels.js';
import { findIllustration } from './illustration/illustrate.js';
import { loadBrandConfig } from './illustration/brand.js';
import { loadPipelineConfig } from './pipeline/settings.js';
import { runPipeline } from './pipeline/run.js';
import { deliverPublications } from './delivery/deposit.js';
import { loadSchedulerConfig } from './scheduler/settings.js';
import { DEFAULT_STATE_PATH, loadSchedulerState, saveSchedulerState } from './scheduler/state.js';
import { runEditorialCycle, type CycleOutcome } from './scheduler/cycle.js';
import { Scheduler, sleep, type SchedulerEvent } from './scheduler/loop.js';

/** Heure LOCALE de la machine — c'est un journal lu à son bureau, pas une donnée. */
function stamp(date: Date): string {
  return date.toTimeString().slice(0, 8);
}

function hm(date: Date): string {
  return `${date.toDateString().slice(4, 10)} ${stamp(date)}`;
}

function line(at: Date, text: string): void {
  console.log(`${stamp(at)} │ ${text}`);
}

function describeOutcome(outcome: CycleOutcome): string {
  switch (outcome.kind) {
    case 'ran': {
      const r = outcome.report;
      const parts = [
        `${r.generated} draft(s)`,
        `${r.created} créé(s)`,
        r.duplicates > 0 ? `${r.duplicates} doublon(s)` : '',
        r.refused > 0 ? `${r.refused} refusé(s)` : '',
        r.errors > 0 ? `${r.errors} erreur(s)` : '',
      ].filter((p) => p !== '');
      return `cycle terminé — ${parts.join(' · ')}${r.failure === null ? '' : ` · panne : ${r.failure}`}`;
    }
    case 'skipped':
      return `cycle sauté [${outcome.reason}] — ${outcome.detail}`;
    case 'failed':
      return `⚠️  cycle en échec — ${outcome.message}`;
  }
}

function onSchedulerEvent(event: SchedulerEvent): void {
  switch (event.kind) {
    case 'started':
      line(
        event.at,
        `scheduler démarré · dernier cycle ${event.lastRunAt === null ? 'jamais' : hm(event.lastRunAt)} · ` +
          `journée ${event.posted}/${event.cap}`,
      );
      break;
    case 'scheduled':
      line(
        event.at,
        event.trigger === 'catchup'
          ? '⏱  rattrapage : le dernier cycle est trop ancien, cycle immédiat'
          : `⏱  prochain cycle (veille) à ${stamp(event.dueAt)}`,
      );
      break;
    case 'cycle_started':
      line(event.at, `▶  cycle [${event.trigger}] — jusqu’à ${event.maxPosts} post(s)`);
      break;
    case 'cycle_finished':
      line(event.at, `   ${describeOutcome(event.outcome)} · journée ${event.posted}/${event.cap}`);
      break;
    case 'day_rolled':
      line(event.at, `📅 changement de jour UTC (${event.from} → ${event.to}) — plafond remis à zéro`);
      break;
    case 'overlap_prevented':
      line(event.at, '🔒 cycle refusé : un cycle est déjà en cours (aucun chevauchement)');
      break;
    case 'state_error':
      line(event.at, `⚠️  état non enregistré : ${event.message}`);
      break;
    case 'stopped':
      line(event.at, 'scheduler arrêté.');
      break;
  }
}

async function main(): Promise<number> {
  const send = process.argv.includes('--send');

  loadDotEnv();
  const schedulerConfig = loadSchedulerConfig();
  const pipelineConfig = loadPipelineConfig();
  const now = new Date();
  const loaded = loadSchedulerState(now, schedulerConfig.cap_timezone, DEFAULT_STATE_PATH);

  console.log(`Scheduler : veille toutes les ${schedulerConfig.veille_interval_hours} h · ` +
    `rattrapage au-delà de ${schedulerConfig.startup_catchup_hours} h · ` +
    `plafond ${schedulerConfig.daily_post_cap} post(s)/jour (moteur)`);
  console.log(`Jour      : frontière ${schedulerConfig.cap_timezone} — la MÊME que le daily_cap du Gateway (contrat §7).`);
  console.log(`État      : ${DEFAULT_STATE_PATH}`);
  console.log(`Base      : ${DEFAULT_DB_PATH}`);
  console.log('Horaires  : heure LOCALE de cette machine.');
  if (loaded.recovered !== null) {
    console.log(`⚠️  État précédent illisible (${loaded.recovered}) — repart à zéro, plafond du jour compris.`);
  }

  if (!send) {
    // Plan seulement : rien n'est chargé de lourd, rien n'est contacté.
    const planner = new Scheduler(schedulerConfig, {
      runCycle: () => Promise.reject(new Error('mode plan')),
      now: () => now,
      sleep: () => Promise.resolve(),
      readState: () => loaded.state,
      writeState: () => undefined,
    });
    const first = planner.firstDueAt(now);
    console.log('');
    console.log(`  dernier cycle      ${planner.lastRunAt() === null ? 'jamais' : hm(planner.lastRunAt() as Date)}`);
    console.log(`  journée en cours   ${loaded.state.ledger.date} · ${loaded.state.ledger.posted}/${schedulerConfig.daily_post_cap} post(s) déposé(s)` +
      `${loaded.state.ledger.gateway_closed ? ' · Gateway fermé (429 reçu)' : ''}`);
    console.log(`  premier cycle      ${first.trigger === 'catchup' ? 'IMMÉDIAT (rattrapage)' : `à ${stamp(first.dueAt)} (veille)`}`);
    console.log(`  posts restants     ${planner.remainingToday(now)} pour aujourd’hui`);
    console.log('\n⚠️  MODE PLAN : rien n’a été lancé, ni Ollama ni le Gateway contactés.');
    console.log('    Pour lancer réellement la boucle : npm run schedule -- --send');
    return 0;
  }

  const ollamaConfig = loadOllamaConfig();
  const client = new OllamaClient(ollamaConfig);
  const gateway = new GatewayClient(loadConfig());
  const { personas, houseStyleRules, imageFallbackKeywords } = loadPersonasFile();
  const scoring = loadScoringConfig();
  const topics = loadTopicConfig();
  const template = loadPromptTemplate();
  const feeds = enabledFeeds(loadFeeds());
  // Sans clé Pexels, les posts partent sans illustration — c'est valide (contrat
  // §8bis.3), et c'est ANNONCÉ. Une boucle qui tourne douze heures sans image
  // parce qu'une variable manquait doit se voir à la première ligne du journal.
  const pexelsConfig = loadPexelsConfig();
  const pexels = pexelsConfig === null ? null : new PexelsClient(pexelsConfig);

  // La table des marques (Correctif 4) est lue au démarrage, avec les autres
  // configurations : une boucle qui tourne toute la journée ne doit pas
  // découvrir un JSON invalide à son troisième cycle.
  const brandConfig = loadBrandConfig();

  console.log(`Ollama    : ${ollamaConfig.baseUrl} · modèle ${ollamaConfig.model}`);
  console.log(`Gateway   : ${loadConfig().gatewayUrl}`);
  console.log(`Personas  : ${personas.map((p) => p.slug).join(', ')}`);
  console.log(`Sujets    : ${topics.min_shared_keywords} mots-clés communs = même sujet — pas deux posts sur le même produit dans la journée.`);
  console.log(
    pexels === null
      ? 'Images    : AUCUNE — PEXELS_API_KEY absente du .env. Les posts partiront sans illustration.'
      : `Images    : Pexels · repli générique « ${imageFallbackKeywords.join(' », « ')} »`,
  );
  console.log('\n🚀 ENVOI RÉEL. Chaque cycle collecte, trie, génère et DÉPOSE. Ctrl+C pour arrêter.\n');

  const scheduler = new Scheduler(schedulerConfig, {
    now: () => new Date(),
    sleep,
    readState: () => loaded.state,
    writeState: (state) => {
      saveSchedulerState(state, DEFAULT_STATE_PATH);
    },
    onEvent: onSchedulerEvent,
    runCycle: (request) =>
      runEditorialCycle(request, {
        health: () => gateway.health(),
        runPipeline: async (cap, publishedTitles) => {
          // La base est ouverte et refermée À CHAQUE CYCLE : ce process vit
          // douze heures, garder un handle SQLite ouvert tout ce temps n'apporte
          // rien et transforme une corruption passagère en panne de la journée.
          const store = new SourceStore();
          try {
            return await runPipeline(
              personas,
              houseStyleRules,
              scoring,
              topics,
              // Le plafond du cycle prime sur celui du pipeline quand il est
              // plus bas : c'est ce qui fait tenir le plafond sur la JOURNÉE et
              // pas seulement par exécution.
              { ...pipelineConfig, generation_cap: Math.min(pipelineConfig.generation_cap, cap) },
              {
                collect: () => runCollection(feeds, store),
                loadItems: () => store.latest(Number.MAX_SAFE_INTEGER),
                // La mémoire du filtre de sujet : ce que la JOURNÉE a déjà
                // déposé, tenu par le registre du scheduler (Correctif 2).
                publishedTitles,
                generate: (item, profile) => generateDraft(item, profile, { complete: client.complete, template }),
                ...(pexels === null
                  ? {}
                  : {
                      illustrate: (item, persona) =>
                        findIllustration(
                          {
                            persona,
                            fallbackKeywords: imageFallbackKeywords,
                            seed: item.id,
                            articleTitle: item.title,
                            brands: brandConfig.brands,
                          },
                          { search: pexels.search },
                        ),
                    }),
                onEvent: (event) => {
                  const at = new Date();
                  if (event.kind === 'collected') {
                    const t = totals(event.reports);
                    line(at, `   collecte : ${t.read} lus · ${t.inserted} nouveaux · ${t.duplicates} doublons · ${t.failed} en échec`);
                  } else if (event.kind === 'scored') {
                    line(at, `   scoring  : ${event.scanned} articles · ${event.eligible} au-dessus du seuil`);
                  } else if (event.kind === 'deduped') {
                    for (const drop of event.dropped) {
                      line(at, `   ⤫ sujet écarté — ${drop.item.title.slice(0, 44)}`);
                      line(at, `     ${describeCollision(drop.collision)}`);
                    }
                  } else if (event.kind === 'illustration') {
                    line(
                      at,
                      event.outcome.kind === 'found'
                        ? `   🖼 « ${event.outcome.query} »${event.outcome.fallback ? ' (repli)' : ''} — photo de ${event.outcome.image.photographer}`
                        : `   🖼 pas d’illustration [${event.outcome.reason}]`,
                    );
                  } else if (event.kind === 'draft') {
                    line(at, `   ✓ draft ${event.publication.persona.slug} — ${event.publication.draft.title.slice(0, 56)}`);
                  } else if (event.kind === 'rejected') {
                    line(at, `   ✗ rejeté [${event.record.reason}] ${event.record.persona.slug}`);
                  }
                },
              },
            );
          } finally {
            store.close();
          }
        },
        deliver: (publications) =>
          deliverPublications(publications, {
            deposit: (input, key) => gateway.depositPost(input, key),
            onEvent: (event) => {
              if (event.kind === 'result') {
                const r = event.record;
                line(new Date(), `   → ${r.agentSlug} : ${r.disposition}${r.postId === null ? '' : ` post_id=${String(r.postId)}`}` +
                  `${r.code === null ? '' : ` (${r.status} ${r.code})`}`);
              }
            },
          }),
        onEvent: (event) => {
          if (event.kind === 'health') {
            line(
              new Date(),
              `   /health : automation_enabled=${event.enabled} · ${event.countToday}/${event.dailyCap} consommés · ${event.remaining} restant(s)`,
            );
          } else if (event.kind === 'cap') {
            if (event.effective < event.requested) {
              line(new Date(), `   plafond ramené à ${event.effective} par le Gateway (moteur : ${event.requested})`);
            }
          }
        },
      }),
  });

  // Ctrl+C : la boucle sort après le cycle en cours, jamais au milieu d'un envoi.
  const halt = (): void => {
    console.log('\n(arrêt demandé — fin du cycle en cours, puis sortie)');
    scheduler.stop();
  };
  process.on('SIGINT', halt);
  process.on('SIGTERM', halt);

  await scheduler.start();
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
