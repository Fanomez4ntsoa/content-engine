/**
 * Tri éditorial réel des articles collectés (CE-Lot 4a).
 *
 *   npm run score              # tous les articles de la base
 *   npm run score -- 20        # les 20 plus récents
 *   npm run score -- --details # ajoute le détail des termes trouvés
 *
 * Lit `config/personas.json`, `config/scoring.json` et `storage/sources.db`,
 * calcule le score de chaque article POUR CHAQUE persona, attribue l'article à
 * la mieux-disante (option A) ou l'écarte.
 *
 * Ce script N'APPELLE NI OLLAMA NI LE GATEWAY, et n'écrit rien : il trie, il ne
 * produit ni n'envoie rien. La génération appartient au CE-Lot 4b, l'envoi au 4c.
 */
import { loadPersonas, DEFAULT_PERSONAS_PATH } from './editorial/persona.js';
import { loadScoringConfig, DEFAULT_SCORING_PATH } from './editorial/scoring.js';
import { sortItems, type Assignment } from './editorial/assign.js';
import { describeOffScope } from './editorial/scope.js';
import { DEFAULT_DB_PATH, SourceStore } from './sources/store.js';

const REASON_LABEL = {
  off_scope: 'hors périmètre (ordinateur portable, pas un téléphone)',
  out_of_domain: 'hors domaine (aucun mot « téléphone »)',
  below_threshold: 'sous le seuil (dans le domaine, sujet trop faible)',
  stale: 'trop vieux',
} as const;

function rule(label = ''): void {
  const line = '─'.repeat(96);
  console.log(label ? `${label} ${line.slice(label.length + 1)}` : line);
}

function truncate(text: string, width: number): string {
  return text.length <= width ? text.padEnd(width) : `${text.slice(0, width - 1)}…`;
}

function fmt(n: number): string {
  return n.toFixed(3);
}

function printLine(assignment: Assignment, details: boolean): void {
  const { best, item } = assignment;
  const age = best.age_hours === null ? '  n/a' : `${best.age_hours.toFixed(0).padStart(4)}h`;
  console.log(
    `  ${fmt(best.score)}  ${age}  m=${fmt(best.match)} f=${fmt(best.freshness)}  ${truncate(item.title, 68)}`,
  );
  if (details && best.hits.length > 0) {
    const hits = best.hits
      .sort((a, b) => b.points - a.points)
      .map((h) => `${h.term}${h.in_title ? '*' : ''}(${h.points})`)
      .join(', ');
    console.log(`         └─ ${hits}`);
  }
}

function main(): number {
  const details = process.argv.includes('--details');
  const limitArg = process.argv.slice(2).find((a) => /^\d+$/.test(a));

  const personas = loadPersonas();
  const config = loadScoringConfig();
  const store = new SourceStore();
  const items = store.latest(limitArg === undefined ? Number.MAX_SAFE_INTEGER : Number(limitArg));
  store.close();

  const now = new Date();

  console.log(`Personas : ${DEFAULT_PERSONAS_PATH}`);
  console.log(`Scoring  : ${DEFAULT_SCORING_PATH}`);
  console.log(`Base     : ${DEFAULT_DB_PATH}  ·  ${items.length} article(s)`);
  console.log(`Instant  : ${now.toISOString()}`);
  console.log(
    `Réglages : seuil ${config.threshold}  ·  titre ×${config.title_weight} / extrait ×${config.excerpt_weight}` +
      `  ·  demi-saturation ${config.half_point}  ·  frais ≤ ${config.fresh_hours}h, nul ≥ ${config.max_age_hours}h`,
  );
  console.log('\nAucun LLM, aucun appel au Gateway : ce script trie, il ne génère ni n’envoie rien.');

  rule('PERSONAS');
  for (const persona of personas) {
    console.log(`  ${persona.slug.padEnd(16)} ${persona.display_name.padEnd(16)} ${persona.editorial_identity}`);
  }

  const report = sortItems(items, personas, config, now);

  rule('RÉSULTAT DU TRI');
  const attributed = items.length - report.rejected.length;
  for (const persona of personas) {
    const list = report.byPersona.get(persona.slug) as Assignment[];
    const best = list[0];
    console.log(
      `  ${persona.slug.padEnd(16)} ${String(list.length).padStart(3)} article(s)` +
        (best === undefined ? '' : `   meilleur score ${fmt(best.best.score)}`),
    );
  }
  console.log(`  ${'ÉCARTÉS'.padEnd(16)} ${String(report.rejected.length).padStart(3)} article(s)`);
  for (const reason of ['off_scope', 'out_of_domain', 'below_threshold', 'stale'] as const) {
    const n = report.rejected.filter((a) => a.reason === reason).length;
    if (n > 0) console.log(`  ${''.padEnd(16)} ${String(n).padStart(3)}   dont ${REASON_LABEL[reason]}`);
  }
  console.log(`\n  ${attributed}/${items.length} articles retenus (${((attributed / items.length) * 100).toFixed(0)} %).`);

  for (const persona of personas) {
    const list = report.byPersona.get(persona.slug) as Assignment[];
    rule(`${persona.display_name.toUpperCase()} — ${persona.slug}`);
    if (list.length === 0) {
      console.log('  (aucun article)');
      continue;
    }
    for (const assignment of list) printLine(assignment, details);
  }

  // Les écartés les MIEUX notés : c'est là qu'un faux négatif se verrait.
  const nearMiss = report.rejected
    .filter((a) => a.reason === 'below_threshold')
    .sort((a, b) => b.best.score - a.best.score);
  rule('ÉCARTÉS DE PEU (dans le domaine, sous le seuil)');
  if (nearMiss.length === 0) console.log('  (aucun)');
  for (const assignment of nearMiss.slice(0, 12)) {
    console.log(`  [${assignment.best.persona.padEnd(15)}]`);
    printLine(assignment, details);
  }

  // Le périmètre a sa propre section : ce sont des articles qui parlent bien de
  // tech et passeraient le seuil — les noyer dans « hors domaine » masquerait
  // exactement ce que le Correctif 3 sert à voir.
  const offScope = report.rejected.filter((a) => a.reason === 'off_scope');
  if (offScope.length > 0) {
    rule('ÉCARTÉS HORS PÉRIMÈTRE (ordinateurs portables)');
    for (const assignment of offScope) {
      console.log(`  ${truncate(assignment.item.title, 88)}`);
      const finding = assignment.best.off_scope;
      if (finding !== null) console.log(`      ${describeOffScope(finding)}`);
    }
  }

  const outOfDomain = report.rejected.filter((a) => a.reason === 'out_of_domain');
  rule('ÉCARTÉS HORS DOMAINE (échantillon)');
  for (const assignment of outOfDomain.slice(0, 15)) {
    console.log(`  ${truncate(assignment.item.title, 88)}`);
  }
  if (outOfDomain.length > 15) console.log(`  … et ${outOfDomain.length - 15} autre(s).`);

  // Distribution : de quoi recaler le seuil sur des chiffres, pas au jugé.
  rule('DISTRIBUTION DES MEILLEURS SCORES');
  const buckets = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7];
  for (const [index, low] of buckets.entries()) {
    const high = buckets[index + 1] ?? 1.01;
    const n = report.assignments.filter((a) => a.best.score >= low && a.best.score < high).length;
    const mark = low === 0 ? '' : config.threshold >= low && config.threshold < high ? '  ← seuil' : '';
    console.log(`  [${low.toFixed(1)} – ${high === 1.01 ? '1.00' : high.toFixed(1)})  ${'█'.repeat(n).padEnd(40)} ${String(n).padStart(3)}${mark}`);
  }
  rule();

  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
