/**
 * Le garde-fou de langue en action, sur le cas réel qui l'a fait écrire.
 *
 *   npm run language:demo
 *
 * NE CONTACTE RIEN : ni Ollama, ni le Gateway, ni la base. `findForeignScript`
 * est une fonction pure sur du texte — c'est précisément ce qui permet de la
 * montrer sans dépenser une seconde de GPU. Même frontière que
 * `npm run schedule:demo` (CLAUDE.md D.4).
 */
import { describeForeignScript, findForeignScriptInDraft, type VisibleText } from './generation/language.js';

interface Case {
  label: string;
  attendu: 'accepté' | 'rejeté';
  note: string;
  draft: VisibleText;
}

/**
 * Le body corrompu relevé TEL QUEL dans le feed pendant le mini-test réel.
 * Traduction du chinois : « L'appareil ne répond plus, veuillez réessayer ou
 * reformuler votre question. Si vous avez besoin de sujets de discussion sur
 * les smartphones et la tech… » — un message d'erreur interne du modèle, soudé
 * derrière une phrase française coupée en plein milieu.
 */
const CORRUPTED_BODY =
  "Est-ce suffisant pour motiver un changement d'设备已停止响应，请尝试再次输入或修改您的问题。" +
  '如果您需要关于智能手机和科技的讨论话题';

const CASES: readonly Case[] = [
  {
    label: 'LE CAS RÉEL — body relevé dans le feed pendant le mini-test',
    attendu: 'rejeté',
    note: 'Chaîne non vide, bonne longueur, tous les champs présents : zod l’accepte. Copié de nulle part : le garde-fou anti-reprise ne le voit pas.',
    draft: {
      title: 'Un capteur photo revu pour les scènes sombres',
      body: CORRUPTED_BODY,
      question: 'Changeriez-vous de téléphone pour un meilleur capteur photo ?',
    },
  },
  {
    label: 'Français tech, mots anglais et noms de produits',
    attendu: 'accepté',
    note: 'Ce qui rend le critère juste : l’anglais tech reste en alphabet latin.',
    draft: {
      title: 'Snapdragon X2 Elite : ce que le Galaxy Book6 Edge en fait',
      body:
        'Le nouveau flagship embarque un display OLED taillé pour le gaming, ' +
        'un Tensor G6 en second plan et Gemini exécuté en local. Comptez 1 299 € à la sortie.',
      question: 'Le gaming mobile justifie-t-il encore un tel budget ?',
    },
  },
  {
    label: 'Français, accents, ponctuation, symboles et emoji',
    attendu: 'accepté',
    note: 'Le contrôle porte sur les LETTRES : un emoji, une flèche, un exposant, un euro ne sont pas des lettres — ils ne sont même pas examinés.',
    draft: {
      title: 'Réparabilité : où en est-on vraiment ?',
      body:
        'L’écran reste la pièce la plus chère — 249 € en moyenne, soit 30 % du prix du neuf 😬. ' +
        'La charge passe de 0 → 50 % en 12 min, sur 6 cm² à 42 °C, avec un capteur de 1,4 μm.',
      question: 'Avez-vous déjà renoncé à une réparation à cause du prix ?',
    },
  },
  {
    label: 'Basculement de langue au milieu d’une phrase',
    attendu: 'rejeté',
    note: 'La forme la plus courante du hoquet : le modèle repart dans une autre écriture sans s’en apercevoir.',
    draft: {
      title: 'Une norme commune de charge rapide pour 2027',
      body: 'Le consortium a présenté sa feuille de route 请尝试再次输入 pour les trois ans à venir.',
      question: 'Un seul chargeur pour tous : enfin ?',
    },
  },
  {
    label: 'Corruption dans le TITRE, body propre',
    attendu: 'rejeté',
    note: 'Les trois champs visibles sont contrôlés, pas seulement le body.',
    draft: {
      title: 'Un pliable annoncé 안녕하세요 pour la rentrée',
      body: 'Le constructeur confirme un modèle pliable pour la rentrée, sans donner de prix.',
      question: 'Le pliable vous tente-t-il enfin ?',
    },
  },
  {
    label: 'Écriture que la table de noms ne sait PAS nommer (arménien)',
    attendu: 'rejeté',
    note: 'La décision ne consulte aucune liste d’écritures interdites : ce qui n’est pas latin tombe, nommable ou pas.',
    draft: {
      title: 'Un capteur revu pour les scènes sombres',
      body: 'Le module photo ԱԲԳԴԵ gagne en sensibilité, selon la fiche technique.',
      question: 'La photo de nuit compte-t-elle pour vous ?',
    },
  },
];

function rule(label = ''): void {
  const line = '─'.repeat(78);
  console.log(label ? `${label} ${line.slice(label.length + 1)}` : line);
}

function main(): void {
  rule();
  console.log('Garde-fou de langue — contrôle post-génération des champs visibles');
  console.log('Aucun réseau, aucun LLM, aucun disque : fonction pure sur du texte.');
  rule();

  let echecs = 0;

  for (const { label, attendu, note, draft } of CASES) {
    const finding = findForeignScriptInDraft(draft);
    const verdict = finding === null ? 'accepté' : 'rejeté';
    const conforme = verdict === attendu;
    if (!conforme) echecs += 1;

    console.log('');
    console.log(`${conforme ? '✓' : '✗'} ${label}`);
    console.log(`   attendu : ${attendu}   ·   obtenu : ${verdict}`);
    console.log(`   ${note}`);
    console.log(`   title    « ${draft.title} »`);
    console.log(`   body     « ${draft.body} »`);
    console.log(`   question « ${draft.question} »`);
    if (finding !== null) {
      console.log(`   → REJET  ${describeForeignScript(finding)}`);
      console.log(
        `   → détail  premier caractère « ${finding.character} » ` +
          `(U+${finding.character.codePointAt(0)?.toString(16).toUpperCase()}) ` +
          `à la position ${finding.index} du champ « ${finding.field} »`,
      );
    } else {
      console.log('   → OK     aucune lettre non latine dans les champs visibles.');
    }
  }

  console.log('');
  rule();
  console.log('Déterminisme — le même cas réel repassé 100 fois :');
  const verdicts = new Set(
    Array.from({ length: 100 }, () =>
      JSON.stringify(findForeignScriptInDraft({ ...CASES[0]!.draft })),
    ),
  );
  console.log(`   ${verdicts.size} verdict(s) distinct(s) sur 100 appels — attendu : 1.`);
  if (verdicts.size !== 1) echecs += 1;

  rule();
  if (echecs > 0) {
    console.error(`${echecs} cas non conforme(s).`);
    process.exitCode = 1;
    return;
  }
  console.log(`${CASES.length} cas, tous conformes. Le body du mini-test n'atteindrait plus le feed.`);
  console.log('Un rejet ici emprunte le chemin commun : retentative, puis abandon de l’article.');
}

main();
