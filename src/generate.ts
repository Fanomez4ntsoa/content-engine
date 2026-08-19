/**
 * Génération réelle d'un draft à partir d'un SourceItem collecté.
 *
 *   npm run generate            # le SourceItem le plus récent de la base
 *   npm run generate -- <uuid>  # un SourceItem précis
 *   npm run generate -- 3       # le 3e de la liste des plus récents
 *
 * Lit `storage/sources.db`, construit le prompt, appelle le vrai Ollama, valide
 * la sortie, affiche le draft.
 *
 * Ce script N'ENVOIE RIEN au Gateway (CE-Lot 3) : le draft reste local. Le
 * `.env` n'a donc pas besoin d'`AUTOMATION_SECRET` — seulement d'`OLLAMA_MODEL`.
 */
import { loadDotEnv, loadOllamaConfig } from './config.js';
import { DEFAULT_DB_PATH, SourceStore } from './sources/store.js';
import { generateDraft } from './generation/generator.js';
import { loadPromptTemplate } from './generation/prompt.js';
import { OllamaClient, OllamaError } from './generation/ollama-client.js';
import { LPDP_ACTU } from './generation/persona.js';
import type { SourceItem } from './sources/source-item.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function pickItem(store: SourceStore, selector: string | undefined): SourceItem {
  if (selector !== undefined && UUID.test(selector)) {
    const item = store.findById(selector);
    if (item === undefined) throw new Error(`Aucun SourceItem d'id ${selector} en base.`);
    return item;
  }

  const rank = selector === undefined ? 1 : Number(selector);
  if (!Number.isInteger(rank) || rank < 1) {
    throw new Error(`Sélecteur invalide : « ${selector} ». Attendu : un UUID ou un rang (1, 2, 3…).`);
  }

  const latest = store.latest(rank);
  const item = latest[rank - 1];
  if (item === undefined) throw new Error(`La base ne contient que ${latest.length} item(s).`);
  return item;
}

function rule(label = ''): void {
  const line = '─'.repeat(76);
  console.log(label ? `${label} ${line.slice(label.length + 1)}` : line);
}

function wrap(text: string, width = 76): string {
  return text
    .split('\n')
    .flatMap((paragraph) => {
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
    .join('\n');
}

async function main(): Promise<number> {
  loadDotEnv();
  const config = loadOllamaConfig();
  const client = new OllamaClient(config);

  // Contrôle préalable : mieux vaut un message clair tout de suite qu'un 404
  // après avoir construit le prompt.
  const installed = await client.listModels();
  if (!installed.includes(config.model)) {
    throw new OllamaError(
      'model_not_found',
      `Modèle « ${config.model} » absent d'Ollama.\n` +
        `  Installés : ${installed.length > 0 ? installed.join(', ') : '(aucun)'}\n` +
        `  Le télécharger : ollama pull ${config.model}`,
    );
  }

  const store = new SourceStore();
  const item = pickItem(store, process.argv[2]);
  store.close();

  console.log(`Ollama  : ${config.baseUrl}  ·  modèle ${config.model}`);
  console.log(`Base    : ${DEFAULT_DB_PATH}`);
  console.log(`Persona : ${LPDP_ACTU.displayName} (${LPDP_ACTU.slug}) — ${LPDP_ACTU.tone}`);
  rule('ARTICLE SOURCE');
  console.log(`  id        ${item.id}`);
  console.log(`  source    ${item.source}`);
  console.log(`  titre     ${item.title}`);
  console.log(`  url       ${item.url}`);
  console.log(`  publié le ${item.published_at ?? '(date inconnue)'}`);
  console.log(`  extrait   ${wrap(item.excerpt, 64).split('\n').join('\n            ')}`);
  rule();

  console.log('Génération en cours (plusieurs dizaines de secondes en local, c’est normal)…\n');
  const started = Date.now();
  const outcome = await generateDraft(item, LPDP_ACTU, {
    complete: client.complete,
    template: loadPromptTemplate(),
  });
  const elapsed = Date.now() - started;

  if (outcome.kind === 'rejected') {
    rule('DRAFT REFUSÉ');
    console.error(`  motif      ${outcome.reason}`);
    console.error(`  détail     ${outcome.message}`);
    console.error(`  tentatives ${outcome.attempts}`);
    outcome.rawResponses.forEach((raw, index) => {
      console.error(`\n  — réponse brute n°${index + 1} —\n${raw}`);
    });
    rule();
    console.error('\nAucun draft produit. Rien de douteux n’a été laissé passer.');
    return 1;
  }

  const { draft } = outcome;
  rule('DRAFT GÉNÉRÉ');
  console.log(`  tentatives ${outcome.attempts}/2  ·  ${(elapsed / 1000).toFixed(1)} s` +
    (outcome.evalCount === null ? '' : `  ·  ${outcome.evalCount} tokens produits`));
  console.log(`\n  TITRE      ${draft.title}`);
  console.log(`\n${wrap(draft.body).split('\n').map((l) => `  ${l}`).join('\n')}`);
  console.log(`\n  QUESTION   ${wrap(draft.question, 64).split('\n').join('\n             ')}`);
  console.log(`\n  confidence ${draft.confidence}  ·  body ${draft.body.length} caractères`);
  rule('JSON VALIDÉ');
  console.log(JSON.stringify(draft, null, 2));
  rule();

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
