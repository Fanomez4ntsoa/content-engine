/**
 * Pipeline éditorial complet (CE-Lot 4b : assemblage · CE-Lot 4c : envoi).
 *
 *   npm run pipeline                   # DRY-RUN : collecte, score, génère, assemble — n'envoie rien
 *   npm run pipeline -- --no-collect   # part du stock déjà en base (pas de réseau de collecte)
 *   npm run pipeline -- --json         # ajoute le payload JSON de chaque publication
 *   npm run pipeline -- --send         # ENVOI RÉEL au Gateway (signé, sous le compte de chaque persona)
 *
 * Enchaîne : collecte (CE-Lot 2) → scoring (4a) → génération Ollama (CE-Lot 3)
 * → assemblage du corps publiable et de la clé d'idempotence (4b) → dépôt
 * signé (4c, `--send` seulement).
 *
 * ⚠️ Le dry-run est le DÉFAUT, et l'envoi exige `--send`. Ce sens-là et pas
 * l'autre : une exécution distraite doit être inoffensive. Un dépôt est
 * irréversible côté Laravel — il consomme une place du `daily_cap` et laisse un
 * post à traiter dans `/admin/automation`.
 *
 * Sans `--send`, `AUTOMATION_SECRET` n'est même pas lu : `loadConfig()` n'est
 * appelé que sur le chemin d'envoi.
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
import { OllamaClient, OllamaError } from './generation/ollama-client.js';
import { PexelsClient } from './illustration/pexels.js';
import { findIllustration } from './illustration/illustrate.js';
import { loadBrandConfig } from './illustration/brand.js';
import { loadPipelineConfig } from './pipeline/settings.js';
import { runPipeline, type PipelineEvent } from './pipeline/run.js';
import { deliverPublications, type DeliveryEvent, type DeliveryRecord } from './delivery/deposit.js';
import { loadSchedulerConfig } from './scheduler/settings.js';
import { capDay, loadSchedulerState } from './scheduler/state.js';

function rule(label = ''): void {
  const line = '─'.repeat(88);
  console.log(label ? `${label} ${line.slice(label.length + 1)}` : line);
}

function wrap(text: string, width = 84, indent = '  '): string {
  return text
    .split('\n')
    .flatMap((paragraph) => {
      if (paragraph.trim() === '') return [''];
      const lines: string[] = [];
      let current = '';
      for (const word of paragraph.split(/\s+/)) {
        if (current === '') current = word;
        else if (current.length + 1 + word.length <= width) current += ` ${word}`;
        else {
          lines.push(current);
          current = word;
        }
      }
      lines.push(current);
      return lines;
    })
    .map((line) => `${indent}${line}`)
    .join('\n');
}

function onEvent(event: PipelineEvent): void {
  switch (event.kind) {
    case 'collected': {
      const t = totals(event.reports);
      console.log(
        `  collecte : ${t.read} lus · ${t.inserted} nouveaux · ${t.duplicates} doublons · ${t.failed} flux en échec`,
      );
      break;
    }
    case 'scored':
      console.log(`  scoring  : ${event.scanned} articles en base · ${event.eligible} au-dessus du seuil`);
      break;
    case 'deduped':
      console.log(`  sujets   : ${event.dropped.length} candidat(s) écarté(s) pour redite · ${event.kept} restant(s)`);
      for (const drop of event.dropped) {
        console.log(`           ✗ ${drop.item.title.slice(0, 56)}…`);
        console.log(`             ${describeCollision(drop.collision)}`);
      }
      break;
    case 'attempt':
      console.log(
        `\n  [${String(event.index).padStart(2)}/${event.total}] ${event.persona.slug.padEnd(16)} ` +
          `score ${event.score.toFixed(3)}  ${event.item.title.slice(0, 52)}…`,
      );
      break;
    case 'illustration':
      // Ce qu'on a ENVOYÉ, pas ce qui sera publié : un 201 ne prouve pas que
      // l'image a été retenue (contrat §8bis.3). Le Gateway peut la refuser en
      // silence — c'est l'écran de validation qui fait foi.
      console.log(
        event.outcome.kind === 'found'
          ? `           🖼  « ${event.outcome.query} »${event.outcome.fallback ? ' (repli générique)' : ''} → ` +
              `photo de ${event.outcome.image.photographer}`
          : `           🖼  pas d’illustration [${event.outcome.reason}] ${event.outcome.detail.slice(0, 60)}`,
      );
      break;
    case 'draft':
      console.log(`           ✓ draft retenu (${event.publication.draft.body.length} caractères)`);
      break;
    case 'rejected':
      console.log(`           ✗ rejeté [${event.record.reason}] ${event.record.message.slice(0, 70)}`);
      break;
    case 'stopped':
      console.log(`\n  arrêt    : ${event.reason}`);
      break;
  }
}

/** Journal d'envoi — même canal que les lots précédents : la sortie standard. */
function onDeliveryEvent(event: DeliveryEvent): void {
  switch (event.kind) {
    case 'sending':
      console.log(
        `\n  [${event.index}/${event.total}] ${event.publication.payload.agent_slug.padEnd(16)} ` +
          `clé ${event.publication.idempotencyKey}`,
      );
      console.log(`           ${event.publication.draft.title.slice(0, 74)}`);
      break;
    case 'result':
      console.log(`           ${describe(event.record)}`);
      break;
    case 'halted':
      console.log(
        `\n  ⏹  envoi interrompu (${event.halt.status} ${event.halt.code}) — ` +
          `${event.halt.skipped} publication(s) non tentée(s)`,
      );
      break;
  }
}

function describe(record: DeliveryRecord): string {
  switch (record.disposition) {
    case 'created':
      return `✓ 201 créé · post_id=${String(record.postId)} · ${record.postStatus ?? '?'}`;
    case 'duplicate':
      return `↻ 200 doublon idempotent · post_id=${String(record.postId)} — déjà déposé, rien de neuf publié`;
    case 'refused':
      return `⏹ ${record.status} ${record.code} — ${record.message ?? ''}`;
    case 'error':
      return `✗ ${record.status} ${record.code} — ${record.message ?? ''}`;
    case 'skipped':
      return '· non tentée';
  }
}

const STOP_LABEL = {
  no_candidate: 'aucun article éligible — rien à publier aujourd’hui (état normal, pas une erreur)',
  cap_reached: 'plafond de génération atteint',
  candidates_exhausted: 'tous les candidats au-dessus du seuil ont été tentés',
  attempt_budget_exhausted: 'budget de tentatives épuisé avant de remplir le plafond',
  llm_failure: 'Ollama en panne — arrêt, aucun article n’a été jugé sur le fond',
} as const;

async function main(): Promise<number> {
  const noCollect = process.argv.includes('--no-collect');
  const withJson = process.argv.includes('--json');
  const send = process.argv.includes('--send');

  loadDotEnv();
  const ollamaConfig = loadOllamaConfig();
  const client = new OllamaClient(ollamaConfig);
  const { personas, houseStyleRules, imageFallbackKeywords } = loadPersonasFile();
  const scoring = loadScoringConfig();
  const topics = loadTopicConfig();
  const config = loadPipelineConfig();

  // LES SUJETS DÉJÀ PUBLIÉS AUJOURD'HUI (Correctif 2).
  //
  // Ils sont lus dans le registre du scheduler, seul endroit du moteur qui sache
  // ce qui a été DÉPOSÉ — et non simplement collecté. Le registre n'est retenu
  // que s'il porte la journée en cours : sa frontière est celle de
  // `cap_timezone`, donc celle du plafond du Gateway (CLAUDE.md D.17), et un
  // registre de la veille ne dit rien du feed d'aujourd'hui.
  //
  // ⚠️ Lecture seule. `npm run pipeline -- --send` ne tient PAS le registre : il
  // ne l'incrémente pas plus qu'il n'incrémente `posted`. Deux exécutions
  // manuelles dans la même journée peuvent donc se répéter — c'est le scheduler
  // (`npm run schedule -- --send`) qui est la voie tenue.
  const schedulerConfig = loadSchedulerConfig();
  const ledger = loadSchedulerState(new Date(), schedulerConfig.cap_timezone).state.ledger;
  const publishedTitles =
    ledger.date === capDay(new Date(), schedulerConfig.cap_timezone) ? ledger.published_titles : [];
  const template = loadPromptTemplate();

  // L'ILLUSTRATION EST OPTIONNELLE (contrat §8bis.3), donc l'absence de clé n'est
  // pas une erreur — mais elle est ANNONCÉE. Le silence serait de découvrir dans
  // trois semaines que le feed n'a jamais eu d'images parce qu'une variable
  // manquait dans le `.env`.
  const pexelsConfig = loadPexelsConfig();
  const pexels = pexelsConfig === null ? null : new PexelsClient(pexelsConfig);

  // La table des marques est lue MÊME sans clé Pexels : c'est une configuration
  // du dépôt, et un fichier invalide doit se voir au démarrage, pas le jour où
  // quelqu'un ajoutera la clé.
  const brandConfig = loadBrandConfig();

  // Le client Gateway n'est construit QUE sur le chemin d'envoi : sans `--send`,
  // le `.env` n'a besoin de rien d'autre qu'`OLLAMA_MODEL`.
  const gateway = send ? new GatewayClient(loadConfig()) : null;

  console.log(`Ollama   : ${ollamaConfig.baseUrl} · modèle ${ollamaConfig.model}`);
  console.log(`Base     : ${DEFAULT_DB_PATH}`);
  console.log(`Personas : ${personas.map((p) => p.slug).join(', ')}`);
  console.log(
    `Réglages : plafond ${config.generation_cap} drafts · ${config.max_per_persona} max par persona · ` +
      `budget ${config.max_generation_attempts} tentatives · seuil ${scoring.threshold}`,
  );
  console.log(
    `Sujets   : ${topics.min_shared_keywords} mots-clés communs = même sujet · ` +
      `${publishedTitles.length} déjà publié(s) aujourd’hui (${ledger.date})`,
  );
  console.log(
    pexels === null
      ? 'Images   : AUCUNE — PEXELS_API_KEY absente du .env. Les posts partiront sans illustration.'
      : `Images   : Pexels · repli générique « ${imageFallbackKeywords.join(' », « ')} »`,
  );

  if (gateway === null) {
    console.log('\n⚠️  DRY-RUN : le Gateway n’est PAS contacté. Rien n’est envoyé, rien n’est publié.');
    console.log('    Pour envoyer réellement : npm run pipeline -- --send\n');
  } else {
    console.log(`Gateway  : ${loadConfig().gatewayUrl}`);
    console.log('\n🚀 ENVOI RÉEL demandé (--send). Vérification préalable de l’état du Gateway…\n');

    // /health n'est soumis ni au kill switch ni au plafond (il rapporte l'état,
    // il ne le subit pas — CLAUDE.md D.10). L'interroger AVANT de générer évite
    // de brûler une minute de GPU pour des drafts qui se feraient tous refuser.
    const health = await gateway.health();
    if (health.kind !== 'ok') {
      console.error(`  ✗ /health ${health.status} ${health.code} — ${health.message}`);
      console.error('    Rien n’a été généré ni envoyé.');
      return 1;
    }
    const h = health.health;
    console.log(
      `  ✓ /health 200 · automation_enabled=${h.automation_enabled} · ` +
        `${h.count_today}/${h.daily_cap} consommés · ${h.remaining_today} restant(s) · contrat ${String(h.contract_version)}`,
    );
    if (!h.automation_enabled) {
      console.log('\n  ⏹ Kill switch fermé côté Laravel : tout POST répondrait 503.');
      console.log('    Arrêt AVANT génération — c’est un signal volontaire, pas une panne.');
      return 0;
    }
    if (h.remaining_today <= 0) {
      console.log('\n  ⏹ Plafond quotidien du Gateway déjà atteint : tout POST répondrait 429.');
      console.log('    Arrêt AVANT génération — le plafond du Gateway prime sur celui du moteur.');
      return 0;
    }
    console.log('');
  }

  const store = new SourceStore();
  const feeds = enabledFeeds(loadFeeds());
  const started = Date.now();

  const result = await runPipeline(personas, houseStyleRules, scoring, topics, config, {
    ...(noCollect ? {} : { collect: () => runCollection(feeds, store) }),
    loadItems: () => store.latest(Number.MAX_SAFE_INTEGER),
    generate: (item, profile) => generateDraft(item, profile, { complete: client.complete, template }),
    ...(pexels === null
      ? {}
      : {
          illustrate: (item, persona) =>
            findIllustration(
              // La graine est l'`id` de l'article : deux articles n'ont pas la
              // même photo, et le même article rejoué garde la sienne.
              //
              // Le TITRE accompagne la persona depuis le Correctif 4 : c'est de
              // lui que se lit la marque dont l'article parle, et donc les
              // marques que le filtre écartera.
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
    publishedTitles,
    onEvent,
  });
  const elapsed = (Date.now() - started) / 1000;
  store.close();

  rule('BILAN — GÉNÉRATION');
  console.log(`  articles en base        ${result.scanned}`);
  console.log(`  éligibles (> seuil)     ${result.eligible}`);
  console.log(
    `  écartés (même sujet)    ${result.topicDropped.length}` +
      (publishedTitles.length === 0 ? '' : `  — ${publishedTitles.length} sujet(s) déjà publié(s) aujourd’hui`),
  );
  console.log(`  générations lancées     ${result.attempts}`);
  console.log(`  drafts retenus          ${result.publications.length} / ${config.generation_cap}`);
  console.log(`  drafts rejetés          ${result.rejections.length}`);
  const parPersona = new Map(personas.map((p) => [p.slug, 0]));
  for (const publication of result.publications) {
    parPersona.set(publication.persona.slug, (parPersona.get(publication.persona.slug) ?? 0) + 1);
  }
  console.log(`  répartition             ${[...parPersona].map(([slug, n]) => `${slug} ${n}`).join(' · ')}`);
  const perdues = config.generation_cap - result.publications.length;
  if (perdues > 0 && result.stopped !== 'llm_failure') {
    console.log(
      `  places non pourvues     ${perdues} — l’équité passe avant le remplissage : ` +
        'une place laissée par une persona n’est pas reprise par une autre',
    );
  }
  console.log(`  arrêt                   ${STOP_LABEL[result.stopped]}`);
  console.log(`  durée génération        ${elapsed.toFixed(1)} s`);
  if (result.failure !== null) console.log(`  panne                   ${result.failure.message}`);

  if (result.topicDropped.length > 0) {
    rule('ÉCARTÉS PAR SUJET — la place n’est reprise par personne');
    for (const drop of result.topicDropped) {
      console.log(`  ${drop.persona.slug} · score ${drop.score.toFixed(3)} · ${drop.item.title.slice(0, 56)}…`);
      console.log(`      ${describeCollision(drop.collision)}`);
    }
  }

  if (result.rejections.length > 0) {
    rule('REJETS — la place a été rendue au candidat suivant');
    for (const r of result.rejections) {
      console.log(`  [${r.reason}] ${r.persona.slug} · score ${r.score.toFixed(3)} · ${r.item.title.slice(0, 56)}…`);
      console.log(`      ${r.message.slice(0, 110)}`);
    }
  }

  for (const [index, publication] of result.publications.entries()) {
    rule(`PUBLICATION ${index + 1}/${result.publications.length} — ${publication.persona.display_name} (${publication.persona.slug})`);
    console.log(`  article   ${publication.item.title}`);
    console.log(`  score     ${publication.score.toFixed(3)}  ·  modèle ${publication.draft.model}`);
    console.log(`  clé       ${publication.idempotencyKey}`);
    console.log(`  corps     ${publication.body.length} caractères (plafond contrat : 5000)`);
    console.log('\n  ── corps publié ──');
    console.log(wrap(publication.body));
    if (withJson) {
      console.log(`\n  ── payload (${gateway === null ? 'non envoyé' : 'tel qu’envoyé'}) ──`);
      console.log(wrap(JSON.stringify(publication.payload, null, 2), 200, '  '));
    }
  }

  if (gateway === null) {
    rule();
    console.log(
      result.publications.length === 0
        ? 'Aucune publication produite. Rien n’a été envoyé — il n’y avait rien à envoyer.'
        : `${result.publications.length} publication(s) prêtes à déposer. RIEN N’A ÉTÉ ENVOYÉ (dry-run) : ` +
            'ajouter --send pour déposer réellement.',
    );
    return result.stopped === 'llm_failure' ? 1 : 0;
  }

  if (result.publications.length === 0) {
    rule();
    console.log('Aucune publication produite : rien à envoyer. Le Gateway n’a reçu aucun POST.');
    return result.stopped === 'llm_failure' ? 1 : 0;
  }

  rule('ENVOI RÉEL — POST /posts signé, un dépôt par persona');
  const delivery = await deliverPublications(result.publications, {
    deposit: (input, key) => gateway.depositPost(input, key),
    onEvent: onDeliveryEvent,
  });

  rule('BILAN — ENVOI');
  console.log(`  drafts générés          ${result.publications.length}`);
  console.log(`  envoyés (201)           ${delivery.created}`);
  console.log(`  doublons (200)          ${delivery.duplicates}  — rejeu idempotent, aucun post neuf`);
  console.log(`  refusés (429/503)       ${delivery.refused}  — refus volontaire du Gateway, pas un bug`);
  console.log(`  erreurs (4xx / réseau)  ${delivery.errors}`);
  console.log(`  non tentés              ${delivery.skipped}`);
  if (delivery.halt !== null) {
    console.log(`  arrêt                   ${delivery.halt.status} ${delivery.halt.code} — ${delivery.halt.message}`);
  }

  const created = delivery.records.filter((r) => r.disposition === 'created');
  if (created.length > 0) {
    rule('POSTS CRÉÉS — à valider sur /admin/automation');
    for (const record of created) {
      console.log(
        `  post_id=${String(record.postId).padEnd(6)} ${record.agentSlug.padEnd(16)} ` +
          `${record.publication.persona.display_name.padEnd(16)} ${record.postStatus ?? '?'}`,
      );
      console.log(`      ${record.publication.draft.title}`);
    }
  }

  const anomalies = delivery.records.filter((r) => r.disposition === 'error');
  if (anomalies.length > 0) {
    rule('ANOMALIES — à investiguer');
    for (const record of anomalies) {
      console.log(`  ${record.status} ${record.code} · agent_slug=${record.agentSlug}`);
      console.log(`      ${record.message ?? ''}`);
      if (record.code === 'unknown_agent') {
        console.log(
          `      → « ${record.agentSlug} » n’est pas whitelisté dans config/automation.php côté Laravel.`,
        );
      }
    }
  }

  rule();
  // Un refus (429/503) n'est PAS un échec d'exécution : c'est le Gateway qui
  // exerce sa garde, et le moteur qui la respecte. Seules les anomalies (4xx de
  // configuration, réponse hors contrat, réseau) valent un code de sortie non nul
  // — c'est ce que lira le cron du CE-Lot 5.
  return delivery.errors > 0 || result.stopped === 'llm_failure' ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    if (error instanceof OllamaError) {
      console.error(`\nOllama : ${error.code} — ${error.message}`);
    } else {
      console.error(error instanceof Error ? error.message : error);
    }
    process.exitCode = 1;
  });
