/**
 * Garde-fou de langue : le texte publié doit s'écrire en alphabet latin.
 *
 * POURQUOI CE FICHIER EXISTE. Mini-test réel, ~8 posts sur deux jours : un post
 * a atteint le feed avec une phrase française coupée en plein milieu et un
 * message d'erreur interne du modèle, en chinois, soudé derrière :
 *
 *   « …Est-ce suffisant pour motiver un changement d'设备已停止响应，请尝试… »
 *
 * Le texte a franchi TOUS les garde-fous existants, et c'est logique :
 *
 *  - zod voit une chaîne non vide, de bonne longueur, dans le bon champ ;
 *  - `verbatim.ts` mesure la reprise de la SOURCE, pas la langue du produit —
 *    du chinois n'est copié de nulle part, son score de reprise est nul.
 *
 * Troisième occurrence du diagnostic D.8 de CLAUDE.md : ce que le modèle ne
 * sait pas faire sur lui-même se fait ici, en code déterministe. Un 7B qui
 * hoquette ne s'aperçoit pas qu'il a changé d'écriture — il ne peut donc pas
 * s'en empêcher sur consigne. Ne pas « améliorer le prompt » pour ce point.
 *
 * CE GARDE-FOU S'AJOUTE, IL NE REMPLACE RIEN. Il ne mesure pas la même chose
 * que `verbatim.ts` : l'un dit « ce texte n'est pas de nous », l'autre « ce
 * texte n'est pas du français ».
 */

/**
 * UNE LISTE BLANCHE D'ÉCRITURES, PAS UNE LISTE NOIRE.
 *
 * Le réflexe serait d'énumérer ce qu'on refuse : CJK, cyrillique, arabe. C'est
 * exactement l'erreur déjà commise puis corrigée en D.11 — une liste
 * d'exclusions ne converge jamais. Il resterait l'arménien, le géorgien, le
 * bengali, le tamoul, l'éthiopien, le thaï, et la prochaine famille qu'un
 * modèle exhumera un jour.
 *
 * La règle positive tient en une ligne et couvre tout d'un coup : **la
 * plateforme écrit en alphabet latin.** Une lettre qui n'est pas latine n'a
 * aucun usage légitime ici, quelle que soit son écriture d'origine — connue de
 * nous ou pas.
 *
 * `Common` et `Inherited` sont admis parce qu'ils ne portent aucune langue :
 * ce sont les caractères partagés par toutes les écritures. Le signe micro
 * `µ` (U+00B5) y est classé lettre, par exemple.
 */
const ALLOWED_LETTER = /\p{Script=Latin}|\p{Script=Common}|\p{Script=Inherited}/u;

/** Tout ce qui n'est pas une lettre échappe au contrôle. Voir `LE SEUIL` ci-dessous. */
const LETTER = /\p{L}/u;

/**
 * LE SEUIL : zéro lettre non latine, moins une liste nommée de trois exceptions.
 *
 * Pas de tolérance chiffrée (« deux caractères isolés passent »), et c'est un
 * choix, pas un oubli. Trois raisons :
 *
 * 1. LE CONTRÔLE PORTE SUR LES LETTRES, PAS SUR LES CARACTÈRES. C'est ce qui
 *    vide la question de sa substance. Un emoji est un symbole (`\p{So}`), le
 *    tiret cadratin, les guillemets, l'euro, les flèches, les exposants, les
 *    chiffres : rien de tout cela n'est une lettre, donc rien n'est même
 *    REGARDÉ. La tolérance qu'on serait tenté d'accorder « pour un emoji »
 *    n'a pas d'objet — elle protégerait contre un cas qui ne peut pas se
 *    produire, en ouvrant une porte qui, elle, peut servir.
 *
 * 2. UNE FOIS RÉDUIT AUX LETTRES, IL N'EXISTE PAS DE CAS LÉGITIME À UNE LETTRE.
 *    Un texte français ne contient pas « exactement un idéogramme ». Les seules
 *    vraies lettres non latines du domaine sont de la NOTATION — le micro et
 *    l'ohm — et une notation se nomme. Une exception nommée est relisible dans
 *    un `git diff` et se discute ; un `≤ 2` ne dit ni ce qu'il protège ni quand
 *    il a fini de le protéger.
 *
 * 3. UN SEUIL NON MESURÉ N'EST PAS UN SEUIL. `MAX_VERBATIM_RUN = 7` est calé
 *    sur six mesures réelles et le dit. Ici, aucun corpus ne dit combien de
 *    lettres non latines un draft honnête peut porter — la seule mesure dont
 *    nous disposions est le cas corrompu, à plusieurs dizaines. Poser « 2 »
 *    serait inventer une donnée.
 *
 * Et le coût des deux erreurs n'est pas symétrique. Un faux rejet coûte un
 * post, une fois : la retentative existe, et D.14 a déjà tranché qu'une place
 * non pourvue est un résultat normal, pas une perte à corriger. Un faux
 * accepté met du texte corrompu dans le feed public, sous le nom d'une persona,
 * et il y reste. À incertitude égale, on rejette.
 *
 * Ce qui n'est PAS attrapé, et c'est assumé : une corruption qui resterait en
 * alphabet latin (un basculement vers l'anglais, une phrase méta du modèle).
 * Voir la note « DÉTECTION DES MESSAGES D'ERREUR » en bas de fichier.
 */
const TECHNICAL_LETTERS = new Set([
  'μ', // μ — micro, dans « μSD », « μm ». Le « µ » U+00B5 est déjà Common.
  'Ω', // Ω — oméga, lu comme l'ohm dans les fiches techniques.
  'Ω', // Ω — le signe ohm dédié, canoniquement distinct du précédent.
]);

/**
 * Nom lisible de l'écriture rencontrée.
 *
 * POUR LE MESSAGE SEULEMENT — jamais pour décider. La décision est prise par
 * `ALLOWED_LETTER`, qui n'énumère rien. Cette table peut donc rester
 * incomplète sans qu'un seul caractère lui échappe : ce qu'elle ne sait pas
 * nommer est déjà rejeté, et sort sous l'étiquette générique.
 */
const SCRIPT_LABELS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\p{Script=Han}/u, 'chinois (idéogrammes Han)'],
  [/\p{Script=Hiragana}|\p{Script=Katakana}/u, 'japonais (kana)'],
  [/\p{Script=Hangul}/u, 'coréen (hangul)'],
  [/\p{Script=Cyrillic}/u, 'cyrillique'],
  [/\p{Script=Arabic}/u, 'arabe'],
  [/\p{Script=Hebrew}/u, 'hébreu'],
  [/\p{Script=Greek}/u, 'grec'],
  [/\p{Script=Devanagari}/u, 'devanagari'],
  [/\p{Script=Thai}/u, 'thaï'],
];

const GENERIC_LABEL = 'écriture non latine';

/** Nombre de caractères montrés de part et d'autre de la faute dans le message. */
const CONTEXT_RADIUS = 30;

export interface ForeignScriptFinding {
  /** Position, en unités de code UTF-16, de la première lettre fautive. */
  index: number;
  /** La première lettre fautive, telle quelle. */
  character: string;
  /** Nom lisible de son écriture. Diagnostic seulement. */
  script: string;
  /** Toutes les lettres fautives du texte, dans l'ordre, doublons compris. */
  count: number;
  /** La plus longue suite de lettres fautives consécutives. */
  run: string;
  /** Un extrait du texte autour de la faute, pour le message de rejet. */
  context: string;
}

/** `true` si cette lettre a le droit de figurer dans un texte publié. */
function isAllowedLetter(character: string): boolean {
  return ALLOWED_LETTER.test(character) || TECHNICAL_LETTERS.has(character);
}

function labelFor(character: string): string {
  for (const [pattern, label] of SCRIPT_LABELS) {
    if (pattern.test(character)) return label;
  }
  return GENERIC_LABEL;
}

/**
 * Extrait lisible autour de la faute, ellipses comprises.
 *
 * Les retours à la ligne sont aplatis : un message de rejet tient sur une ligne
 * de journal, sinon il devient illisible là où on le lira vraiment.
 */
function contextAround(text: string, index: number): string {
  const start = Math.max(0, index - CONTEXT_RADIUS);
  const end = Math.min(text.length, index + CONTEXT_RADIUS);
  const excerpt = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${excerpt}${end < text.length ? '…' : ''}`;
}

/**
 * Première lettre non latine d'un texte, ou `null` si le texte est propre.
 *
 * Fonction PURE et déterministe : même texte, même verdict, sans horloge, sans
 * réseau, sans état. C'est ce qui la rend testable sur le cas réel sans Ollama.
 *
 * L'itération se fait par POINT DE CODE (`for…of`), pas par unité de code : un
 * idéogramme hors du plan multilingue de base tient sur deux unités UTF-16, et
 * l'inspecter demi-caractère par demi-caractère ne rendrait que des paires de
 * substitution isolées, que `\p{L}` ne reconnaît pas.
 */
export function findForeignScript(text: string): ForeignScriptFinding | null {
  let first: { index: number; character: string } | null = null;
  let count = 0;
  let index = 0;
  let currentRun = '';
  let longestRun = '';

  for (const character of text) {
    if (LETTER.test(character) && !isAllowedLetter(character)) {
      if (first === null) first = { index, character };
      count += 1;
      currentRun += character;
      if (currentRun.length > longestRun.length) longestRun = currentRun;
    } else {
      currentRun = '';
    }
    index += character.length;
  }

  if (first === null) return null;
  return {
    index: first.index,
    character: first.character,
    script: labelFor(first.character),
    count,
    run: longestRun,
    context: contextAround(text, first.index),
  };
}

/**
 * Les champs de texte VISIBLE d'un draft, et eux seuls.
 *
 * `source_url` n'est pas ici, et ce n'est pas un oubli : une URL peut porter un
 * IDN ou un chemin percent-encodé parfaitement légitime, et surtout elle n'est
 * pas produite par le modèle — elle est estampillée depuis le SourceItem
 * (`draft.ts`), donc lue sur un vrai flux. La faire passer par un contrôle de
 * langue reviendrait à soupçonner la seule donnée du draft qui soit de source
 * sûre. Même raisonnement pour les slugs et le nom de modèle.
 */
export interface VisibleText {
  title: string;
  body: string;
  question: string;
}

export interface FieldFinding extends ForeignScriptFinding {
  /** Le champ fautif, pour que le message de rejet dise OÙ. */
  field: keyof VisibleText;
}

/**
 * Contrôle les trois champs visibles, dans l'ordre où un lecteur les rencontre.
 *
 * S'arrête au premier champ fautif : un draft est rejeté ou ne l'est pas, et
 * énumérer les autres fautes ne changerait aucune décision.
 */
export function findForeignScriptInDraft(draft: VisibleText): FieldFinding | null {
  for (const field of ['title', 'body', 'question'] as const) {
    const finding = findForeignScript(draft[field]);
    if (finding !== null) return { ...finding, field };
  }
  return null;
}

/** Message de rejet, lisible dans un journal comme dans un test. */
export function describeForeignScript(finding: FieldFinding): string {
  const plural = finding.count > 1 ? 's' : '';
  return (
    `Écriture non latine dans « ${finding.field} » : ${finding.count} lettre${plural} ` +
    `en ${finding.script} (suite la plus longue : « ${finding.run} ») — « ${finding.context} »`
  );
}

/** `true` si le draft ne contient que de l'alphabet latin dans ses champs visibles. */
export function isLatinScript(draft: VisibleText): boolean {
  return findForeignScriptInDraft(draft) === null;
}

/*
 * DÉTECTION DES MESSAGES D'ERREUR EN ALPHABET LATIN — ÉCARTÉE, DÉLIBÉRÉMENT.
 *
 * L'idée serait de refuser aussi les phrases méta d'un modèle qui déraille
 * (« as an AI », « veuillez réessayer », « I cannot »). Elle n'est pas retenue,
 * pour trois raisons qui tiennent ensemble :
 *
 * 1. C'est la liste noire que ce fichier vient précisément d'éviter. Chaque
 *    modèle, chaque version, chaque langue de repli apporte une formulation de
 *    plus ; la liste grossit sans jamais se refermer. D.11 a déjà tranché ce
 *    débat sur le hors-sujet, et la conclusion se transpose telle quelle.
 *
 * 2. Aucune de ces phrases n'est mesurée. La seule corruption OBSERVÉE en réel
 *    est celle du mini-test, et elle est en chinois — donc entièrement couverte
 *    par la règle ci-dessus. Écrire du code contre un défaut qu'on n'a jamais
 *    vu, c'est se donner l'illusion d'une couverture tout en ajoutant du risque.
 *
 * 3. Ce risque est réel, lui, et asymétrique par rapport au précédent. « I
 *    cannot » ou « veuillez réessayer » sont des suites de mots ordinaires : un
 *    draft citant une consigne constructeur, un message d'erreur d'un téléphone
 *    ou une réponse de SAV les écrirait légitimement. Sur un feed qui parle de
 *    pannes, de garanties et de réparations, ce n'est pas une hypothèse
 *    d'école. On échangerait un faux négatif jamais constaté contre des faux
 *    positifs plausibles.
 *
 * La discipline reste celle de `MAX_VERBATIM_RUN` : si une corruption en
 * alphabet latin est un jour OBSERVÉE, elle devient une mesure, et on écrit le
 * code que cette mesure justifie — pas avant.
 */
