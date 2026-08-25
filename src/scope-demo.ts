/**
 * Le garde-fou de périmètre en action, sur le cas réel qui l'a fait écrire.
 *
 *   npm run scope:demo
 *
 * NE CONTACTE NI OLLAMA NI LE GATEWAY. Il LIT `storage/sources.db` — comme
 * `npm run score`, et pour la même raison : la seule preuve qui vaille est de
 * repasser les vrais articles et de compter ce que la règle retire. Il n'écrit
 * rien. Si la base est absente, la deuxième partie est simplement sautée.
 */
import { loadPersonas } from './editorial/persona.js';
import { loadScoringConfig, type ScoringConfig } from './editorial/scoring.js';
import { sortItems, type Assignment } from './editorial/assign.js';
import { describeOffScope, findOffScope } from './editorial/scope.js';
import { DEFAULT_DB_PATH, SourceStore } from './sources/store.js';

interface Case {
  label: string;
  attendu: 'gardé' | 'écarté';
  note: string;
  title: string;
  excerpt: string;
}

const CASES: readonly Case[] = [
  {
    label: 'LE CAS RÉEL — relevé dans la base, il a produit un post sous Chloé',
    attendu: 'écarté',
    note: 'Son titre ne porte AUCUN mot générique d’ordinateur : une règle sur le seul titre l’aurait manqué. Ce qui le désigne, c’est « pc portable » dans l’extrait — et « galaxy book », sans quoi « galaxy » le sauverait.',
    title: 'Test Samsung Galaxy Book6 Edge : un 16 pouces OLED performant mais fermé à toute évolution',
    excerpt:
      'Le Galaxy Book6 Edge est un PC portable fin et léger de chez Samsung. Il se distingue des autres ' +
      'Galaxy Book6 par l’emploi d’un processeur Snapdragon X2 Elite de chez Qualcomm lui offrant des ' +
      'performances de premier ordre tout en conservant tous les atouts du reste de la gamme.',
  },
  {
    label: 'LE SECOND LAPTOP de la base — lui aussi retenu par le scoring',
    attendu: 'écarté',
    note: 'Marqueur dans le titre cette fois. La position ne décide de rien : ce qui décide, c’est qu’aucun téléphone n’est nommé.',
    title: 'À peine sortie, le nouveau laptop de Microsoft porté par le Snapdragon X2 Elite perd déjà 280 euros chez Darty',
    excerpt:
      'Le Microsoft Surface Laptop 8 fait honneur à son appellation de PC portable grâce à sa finesse et ' +
      'à sa légèreté. Darty renforce l’attractivité de ce laptop avec une réduction de presque 300 euros.',
  },
  {
    label: 'LE CONTRE-CAS CRITIQUE — un smartphone qui MENTIONNE un ordinateur',
    attendu: 'gardé',
    note: 'Le marqueur est en plein titre, et l’article est gardé : « smartphone » reste dans la phrase une fois « pc portable » retiré.',
    title: 'Ce smartphone est aussi puissant qu’un PC portable',
    excerpt: 'Le nouveau flagship affiche des scores dignes d’une machine de bureau.',
  },
  {
    label: 'CONTRE-CAS — Samsung DeX, où l’ordinateur est la DESTINATION',
    attendu: 'gardé',
    note: 'Aucun mot « téléphone » ici : c’est « galaxy » qui sauve l’article — et il n’est PAS avalé par « galaxy book », qui ne correspond pas.',
    title: 'DeX : transformez votre Galaxy en ordinateur portable',
    excerpt: 'Le mode bureau de Samsung gagne des fenêtres redimensionnables.',
  },
  {
    label: 'CONTRE-CAS RÉEL de la base — un chargeur pour laptop, téléphone et tablette',
    attendu: 'gardé',
    note: 'Mesuré, pas imaginé : cet article existe dans storage/sources.db et cite « un ordinateur portable, un smartphone et une tablette ».',
    title: 'Actualité : Coupon Amazon - Le chargeur Ugreen Nexode Air 100 W et son câble baisse à 37.49 €',
    excerpt:
      'Ce chargeur compact alimente un ordinateur portable, un smartphone et une tablette avec un seul bloc. ' +
      'À ce niveau de remise, l’ensemble devient plus simple à envisager au quotidien.',
  },
  {
    label: 'CONTRE-CAS RÉEL — « téléphone portable » n’est pas un ordinateur',
    attendu: 'gardé',
    note: '« portable » seul n’est PAS un marqueur, et ne doit jamais le devenir : en français c’est un téléphone. Seules les locutions complètes comptent.',
    title: 'On pensait que conserver un téléphone de secours était inoffensif…',
    excerpt: 'Conserver un ancien téléphone portable en guise de secours comporte des risques insoupçonnés.',
  },
  {
    label: 'ARTICLE PUREMENT ORDINATEUR',
    attendu: 'écarté',
    note: 'Le cas facile, celui que tout le monde attend.',
    title: 'Le meilleur ordinateur portable de 2026',
    excerpt: 'Notre sélection de PC portables du moment, du bureautique au gaming.',
  },
  {
    label: 'LE DOUTE PENCHE VERS « GARDÉ » — un laptop qui parle de 5G',
    attendu: 'gardé',
    note: 'Choix assumé. L’ancre est facile à déclencher : un faux rejet est une perte sèche, un faux accepté coûte un post que la validation humaine recale.',
    title: 'Le PC portable qui embarque la 5G',
    excerpt: 'Un ultrabook connecté partout, sans partage de connexion.',
  },
  {
    label: 'TABLETTE — non exclue, délibérément',
    attendu: 'gardé',
    note: 'Trop proche du mobile (même OS, mêmes usages). Et mesuré : la seule tablette de la base n’a jamais passé le seuil — l’exclure ne gagnerait rien de constaté contre un risque réel.',
    title: 'Test Boox Note Air5 C : la liseuse-tablette couleur',
    excerpt: 'Une ardoise e-ink sous Android 15, avec un nouveau stylet.',
  },
];

function rule(label = ''): void {
  const line = '─'.repeat(92);
  console.log(label ? `${label} ${line.slice(label.length + 1)}` : line);
}

function short(text: string, width = 78): string {
  return text.length <= width ? text : `${text.slice(0, width - 1)}…`;
}

function runCases(config: ScoringConfig): number {
  let echecs = 0;
  for (const c of CASES) {
    const finding = findOffScope(c.title, c.excerpt, config);
    const verdict = finding === null ? 'gardé' : 'écarté';
    const conforme = verdict === c.attendu;
    if (!conforme) echecs += 1;

    console.log('');
    console.log(`${conforme ? '✓' : '✗'} ${c.label}`);
    console.log(`   attendu : ${c.attendu}   ·   obtenu : ${verdict}`);
    console.log(`   ${c.note}`);
    console.log(`   titre   « ${short(c.title)} »`);
    console.log(`   extrait « ${short(c.excerpt)} »`);
    console.log(
      finding === null
        ? '   → GARDÉ   dans le périmètre.'
        : `   → ÉCARTÉ  ${describeOffScope(finding)}`,
    );
  }
  return echecs;
}

/** Repasse les VRAIS articles : c'est la seule mesure qui dise si la règle est trop large. */
function runCorpus(config: ScoringConfig): void {
  let store: SourceStore;
  try {
    store = new SourceStore();
  } catch {
    console.log(`  (base ${DEFAULT_DB_PATH} illisible — partie sautée)`);
    return;
  }

  try {
    const items = store.latest(Number.MAX_SAFE_INTEGER);
    if (items.length === 0) {
      console.log('  (base vide — lancer `npm run collect` d’abord)');
      return;
    }

    const personas = loadPersonas();
    // Horloge calée sur l'article le plus récent : sinon la fraîcheur annule
    // tout et la comparaison porterait sur deux ensembles vides.
    const newest = Math.max(...items.map((i) => new Date(i.published_at ?? i.discovered_at).getTime()));
    const now = new Date(newest);
    const sans = { ...config, off_scope_terms: [] };

    const retenus = (c: ScoringConfig): Assignment[] =>
      sortItems(items, personas, c, now).assignments.filter((a) => a.winner !== null);
    const avant = retenus(sans);
    const apres = retenus(config);
    const perdus = avant.filter((a) => !apres.some((b) => b.item.id === a.item.id));

    console.log(`  base ${items.length} articles · horloge ${now.toISOString().slice(0, 16)}Z`);
    console.log(`  candidats AVANT la règle : ${avant.length}`);
    console.log(`  candidats APRÈS la règle : ${apres.length}   (${perdus.length} retiré(s))`);

    console.log('\n  RETIRÉS — ce doivent être des ordinateurs, et RIEN d’autre :');
    for (const a of perdus) {
      // Le motif est recalculé ici : `perdus` vient du tri fait SANS la règle,
      // ses scores portent donc `off_scope: null` par construction.
      const finding = findOffScope(a.item.title, a.item.excerpt, config);
      console.log(`    ✗ ${a.best.score.toFixed(3)} [${a.best.persona}] ${short(a.item.title, 70)}`);
      if (finding !== null) console.log(`        ${describeOffScope(finding)}`);
    }
    if (perdus.length === 0) console.log('    (aucun)');

    console.log('\n  CONSERVÉS — les candidats smartphone légitimes n’ont pas bougé :');
    for (const a of [...apres].sort((x, y) => y.best.score - x.best.score)) {
      console.log(`    ✓ ${a.best.score.toFixed(3)} [${a.best.persona}] ${short(a.item.title, 70)}`);
    }

    // Sur la base ENTIÈRE, pas seulement les éligibles : la règle touche-t-elle
    // des articles qu'elle ne devrait pas ?
    const designes = items.filter((i) => findOffScope(i.title, i.excerpt, config) !== null);
    console.log(`\n  Sur les ${items.length} articles de la base, la règle en désigne ${designes.length} :`);
    for (const i of designes) console.log(`    · ${short(i.title, 84)}`);
  } finally {
    store.close();
  }
}

function main(): void {
  const config = loadScoringConfig();

  rule();
  console.log('Garde-fou de périmètre — on parle de téléphones, pas d’ordinateurs');
  console.log('Ni Ollama ni le Gateway ne sont contactés. Lecture seule de la base, aucune écriture.');
  console.log(`Marqueurs : ${config.off_scope_terms.join(' · ')}`);
  console.log(`Ancre de sauvetage : les ${config.domain_terms.length} termes de domain_terms, cherchés APRÈS retrait du marqueur.`);
  rule();

  const echecs = runCases(config);

  console.log('');
  rule('LES VRAIS ARTICLES DE LA BASE');
  runCorpus(config);

  console.log('');
  rule();
  if (echecs === 0) {
    console.log(`${CASES.length} scénarios, ${CASES.length} conformes. Rien n’a été contacté, rien n’a été écrit.`);
  } else {
    console.log(`⚠️  ${echecs} scénario(s) non conforme(s) — le calibrage a bougé.`);
    process.exitCode = 1;
  }
}

main();
