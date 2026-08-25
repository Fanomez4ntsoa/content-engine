/**
 * La déduplication par sujet en action, sur le cas réel qui l'a fait écrire.
 *
 *   npm run topic:demo
 *
 * NE CONTACTE RIEN : ni Ollama, ni le Gateway, ni la base, ni le disque au-delà
 * de `config/topics.json`. `dedupeByTopic` est une fonction pure sur des titres
 * et des scores — c'est précisément ce qui permet de la montrer sans dépenser
 * une seconde de GPU. Même frontière que `npm run language:demo` (CLAUDE.md D.4).
 */
import {
  dedupeByTopic,
  describeCollision,
  loadTopicConfig,
  sharedKeywords,
  topicKeywords,
  type TopicConfig,
} from './editorial/topic.js';

interface Candidate {
  title: string;
  persona: string;
  score: number;
}

interface Scenario {
  label: string;
  note: string;
  /** Ce que la journée a DÉJÀ déposé, tel que le registre du scheduler le tient. */
  publishedTitles: string[];
  candidates: Candidate[];
  /** Titres attendus en sortie — la démo se contrôle elle-même. */
  attendu: string[];
}

/**
 * LE CAS RÉEL. Les deux titres relevés dans le feed pendant le mini-test : deux
 * posts sortis le même jour sous Chloé, tous deux sur le Pixel 11 Pro. Deux URL
 * différentes, donc invisibles pour la déduplication par URL du CE-Lot 2.
 */
const PIXEL_XL = 'Google Pixel 11 Pro XL : plus abouti et plus cher, mais…';
const PIXEL_COMPARATIF = 'Google Pixel 11 Pro intégré à notre comparatif de 257 smartphones';

const SCENARIOS: readonly Scenario[] = [
  {
    label: 'LE CAS RÉEL — deux articles sur le Pixel 11 Pro dans le même tour',
    note: 'Le mieux scoré garde le sujet, l’autre est écarté. La journée compte un post de moins, et c’est voulu (D.14).',
    publishedTitles: [],
    candidates: [
      { title: PIXEL_XL, persona: 'premium', score: 0.62 },
      { title: PIXEL_COMPARATIF, persona: 'premium', score: 0.81 },
      { title: 'Le Fairphone 6 se répare en dix minutes chrono', persona: 'reparation', score: 0.74 },
    ],
    attendu: [PIXEL_COMPARATIF, 'Le Fairphone 6 se répare en dix minutes chrono'],
  },
  {
    label: 'LE CONTRE-CAS — un téléphone et une montre, même marque, même gamme',
    note: 'Marque + gamme en commun ne fait pas un sujet : ce sont deux produits. Les deux passent, et c’est l’erreur à ne pas commettre.',
    publishedTitles: [],
    candidates: [
      { title: 'Google Pixel 11 : ce que change le nouveau capteur', persona: 'premium', score: 0.77 },
      { title: 'Google Pixel Watch : l’autonomie enfin corrigée', persona: 'premium', score: 0.63 },
    ],
    attendu: ['Google Pixel 11 : ce que change le nouveau capteur', 'Google Pixel Watch : l’autonomie enfin corrigée'],
  },
  {
    label: 'CONTRE-CAS BIS — le vocabulaire de rubrique ne fait pas un doublon',
    note: '« Test », « avis », « complet » décrivent la FORME de l’article. Sans les mots vides, ces deux titres partageraient cinq mots pour deux téléphones différents.',
    publishedTitles: [],
    candidates: [
      { title: 'Test du Samsung Galaxy S26 Ultra : notre avis complet', persona: 'premium', score: 0.8 },
      { title: 'Test du Samsung Galaxy Z Fold 8 : notre avis complet', persona: 'premium', score: 0.72 },
    ],
    attendu: ['Test du Samsung Galaxy S26 Ultra : notre avis complet', 'Test du Samsung Galaxy Z Fold 8 : notre avis complet'],
  },
  {
    label: 'CONTRE LE DÉJÀ-PUBLIÉ — le cycle de 7 h a posté, celui de 13 h propose',
    note: 'La mémoire vient du registre du jour du scheduler. Un sujet déjà dans le feed n’est plus négociable : aucun score ne le déloge.',
    publishedTitles: [PIXEL_XL],
    candidates: [
      { title: PIXEL_COMPARATIF, persona: 'premium', score: 0.99 },
      { title: 'iPhone 17 Pro : Apple revoit le châssis', persona: 'premium', score: 0.55 },
    ],
    attendu: ['iPhone 17 Pro : Apple revoit le châssis'],
  },
  {
    label: 'HORS FENÊTRE — le lendemain, le registre est vide',
    note: 'Le même article, un jour plus tard. La fenêtre est celle du plafond (cap_timezone) : au changement de jour, le registre repart à neuf et le sujet redevient libre.',
    publishedTitles: [],
    candidates: [{ title: PIXEL_COMPARATIF, persona: 'premium', score: 0.81 }],
    attendu: [PIXEL_COMPARATIF],
  },
];

function rule(label = ''): void {
  const line = '─'.repeat(88);
  console.log(label ? `${label} ${line.slice(label.length + 1)}` : line);
}

function short(title: string, width = 62): string {
  return title.length <= width ? title : `${title.slice(0, width - 1)}…`;
}

function run(scenario: Scenario, config: TopicConfig): boolean {
  const result = dedupeByTopic(scenario.candidates, scenario.publishedTitles, config);
  const obtenu = result.kept.map((c) => c.title);
  const conforme = JSON.stringify(obtenu) === JSON.stringify(scenario.attendu);

  console.log('');
  console.log(`${conforme ? '✓' : '✗'} ${scenario.label}`);
  console.log(`   ${scenario.note}`);

  if (scenario.publishedTitles.length > 0) {
    console.log('   déjà publié aujourd’hui :');
    for (const title of scenario.publishedTitles) {
      console.log(`     • ${short(title)}`);
      console.log(`       mots-clés : ${topicKeywords(title, config).join(' ')}`);
    }
  }

  console.log('   candidats :');
  for (const candidate of scenario.candidates) {
    const drop = result.dropped.find((d) => d.candidate.title === candidate.title);
    console.log(
      `     ${drop === undefined ? '✓ gardé  ' : '✗ écarté '} ${candidate.persona.padEnd(11)} ` +
        `score ${candidate.score.toFixed(2)}  ${short(candidate.title)}`,
    );
    console.log(`                 mots-clés : ${topicKeywords(candidate.title, config).join(' ')}`);
    if (drop !== undefined) console.log(`                 → ${describeCollision(drop.collision)}`);
  }

  if (!conforme) {
    console.log(`   ⚠️  attendu ${JSON.stringify(scenario.attendu)}`);
  }
  return conforme;
}

function main(): void {
  const config = loadTopicConfig();

  rule();
  console.log('Déduplication par sujet — le filtre qui s’intercale entre le scoring et la génération');
  console.log('Aucun réseau, aucun LLM, aucune base : fonctions pures sur des titres et des scores.');
  console.log(
    `Seuil : ${config.min_shared_keywords} mots-clés significatifs en commun = même sujet · ` +
      `${config.stopwords.length} mots vides`,
  );
  rule();

  let echecs = 0;
  for (const scenario of SCENARIOS) {
    if (!run(scenario, config)) echecs += 1;
  }

  console.log('');
  rule('LE SEUIL, MESURÉ');
  const paires: ReadonlyArray<readonly [string, string, string]> = [
    ['doublon réel', PIXEL_XL, PIXEL_COMPARATIF],
    ['téléphone / montre', 'Google Pixel 11 : ce que change le nouveau capteur', 'Google Pixel Watch : l’autonomie enfin corrigée'],
    ['deux Galaxy différents', 'Test du Samsung Galaxy S26 Ultra : notre avis complet', 'Test du Samsung Galaxy Z Fold 8 : notre avis complet'],
    ['Fairphone / iPhone', 'Le Fairphone 6 se répare en dix minutes chrono', 'iPhone 17 Pro : Apple revoit le châssis'],
  ];
  for (const [label, a, b] of paires) {
    const commun = sharedKeywords(topicKeywords(a, config), topicKeywords(b, config));
    const verdict = commun.length >= config.min_shared_keywords ? 'MÊME SUJET' : 'sujets distincts';
    console.log(
      `  ${label.padEnd(24)} ${String(commun.length).padStart(2)} en commun  ` +
        `${verdict.padEnd(17)} ${commun.length === 0 ? '—' : commun.join(', ')}`,
    );
  }
  console.log('');
  console.log('  2 mots communs = marque + gamme, soit une FAMILLE de produits (Pixel téléphone et Pixel Watch).');
  console.log('  3 mots communs = marque + gamme + modèle, soit une désignation de produit. D’où le seuil.');

  console.log('');
  rule('DÉTERMINISME');
  const verdicts = new Set(
    Array.from({ length: 100 }, () =>
      dedupeByTopic(SCENARIOS[0]?.candidates ?? [], [], config)
        .kept.map((c) => c.title)
        .join(' | '),
    ),
  );
  console.log(`  Le cas réel repassé 100 fois : ${verdicts.size} verdict distinct — ${[...verdicts][0] ?? ''}`);

  console.log('');
  rule();
  if (echecs === 0) {
    console.log(`${SCENARIOS.length} scénarios, ${SCENARIOS.length} conformes. Rien n’a été contacté, rien n’a été publié.`);
  } else {
    console.log(`⚠️  ${echecs} scénario(s) non conforme(s) — le calibrage a bougé.`);
    process.exitCode = 1;
  }
}

main();
