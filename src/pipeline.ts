/**
 * Pipeline éditorial complet, en DRY-RUN (CE-Lot 4b).
 *
 *   npm run pipeline                # collecte, score, génère, assemble — n'envoie rien
 *   npm run pipeline -- --no-collect   # part du stock déjà en base (pas de réseau)
 *   npm run pipeline -- --json         # ajoute le payload JSON de chaque publication
 *
 * Enchaîne : collecte (CE-Lot 2) → scoring (4a) → génération Ollama (CE-Lot 3)
 * → assemblage du corps publiable et de la clé d'idempotence.
 *
 * ⚠️ AUCUN ENVOI. Le client Gateway n'est ni importé ni appelé : c'est le
 * CE-Lot 4c. Ce script produit « les drafts prêts à partir », et s'arrête là.
 * Le `.env` n'a donc besoin que d'`OLLAMA_MODEL` — pas d'`AUTOMATION_SECRET`.
 */
import { loadDotEnv, loadOllamaConfig } from './config.js';
import { loadPersonasFile } from './editorial/persona.js';
import { loadScoringConfig } from './editorial/scoring.js';
import { enabledFeeds, loadFeeds } from './sources/feeds.js';
import { runCollection, totals } from './sources/collect.js';
import { DEFAULT_DB_PATH, SourceStore } from './sources/store.js';
import { generateDraft } from './generation/generator.js';
import { loadPromptTemplate } from './generation/prompt.js';
import { OllamaClient, OllamaError } from './generation/ollama-client.js';
import { loadPipelineConfig } from './pipeline/settings.js';
import { runPipeline, type PipelineEvent } from './pipeline/run.js';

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
    case 'attempt':
      console.log(
        `\n  [${String(event.index).padStart(2)}/${event.total}] ${event.persona.slug.padEnd(16)} ` +
          `score ${event.score.toFixed(3)}  ${event.item.title.slice(0, 52)}…`,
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

  loadDotEnv();
  const ollamaConfig = loadOllamaConfig();
  const client = new OllamaClient(ollamaConfig);
  const { personas, houseStyleRules } = loadPersonasFile();
  const scoring = loadScoringConfig();
  const config = loadPipelineConfig();
  const template = loadPromptTemplate();
  const store = new SourceStore();

  console.log(`Ollama   : ${ollamaConfig.baseUrl} · modèle ${ollamaConfig.model}`);
  console.log(`Base     : ${DEFAULT_DB_PATH}`);
  console.log(`Personas : ${personas.map((p) => p.slug).join(', ')}`);
  console.log(
    `Réglages : plafond ${config.generation_cap} drafts · ${config.max_per_persona} max par persona · ` +
      `budget ${config.max_generation_attempts} tentatives · seuil ${scoring.threshold}`,
  );
  console.log('\n⚠️  DRY-RUN : le Gateway n’est PAS contacté. Rien n’est envoyé, rien n’est publié.\n');

  const feeds = enabledFeeds(loadFeeds());
  const started = Date.now();

  const result = await runPipeline(personas, houseStyleRules, scoring, config, {
    ...(noCollect ? {} : { collect: () => runCollection(feeds, store) }),
    loadItems: () => store.latest(Number.MAX_SAFE_INTEGER),
    generate: (item, profile) => generateDraft(item, profile, { complete: client.complete, template }),
    onEvent,
  });
  const elapsed = (Date.now() - started) / 1000;
  store.close();

  rule('BILAN');
  console.log(`  articles en base        ${result.scanned}`);
  console.log(`  éligibles (> seuil)     ${result.eligible}`);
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
  console.log(`  durée                   ${elapsed.toFixed(1)} s`);
  if (result.failure !== null) console.log(`  panne                   ${result.failure.message}`);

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
      console.log('\n  ── payload (non envoyé) ──');
      console.log(wrap(JSON.stringify(publication.payload, null, 2), 200, '  '));
    }
  }

  rule();
  console.log(
    result.publications.length === 0
      ? 'Aucune publication produite. Rien n’a été envoyé — il n’y avait rien à envoyer.'
      : `${result.publications.length} publication(s) prêtes à déposer. RIEN N’A ÉTÉ ENVOYÉ : l’envoi est le CE-Lot 4c.`,
  );

  return result.stopped === 'llm_failure' ? 1 : 0;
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
