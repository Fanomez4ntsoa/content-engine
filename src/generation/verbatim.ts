/**
 * Détection de reprise littérale.
 *
 * POURQUOI EN CODE ET NON DANS LE PROMPT. Le template a porté la consigne
 * « aucune suite de plus de cinq mots consécutifs de l'extrait » : mesurée sur
 * six générations réelles, elle n'est PAS respectée — jusqu'à 14 mots copiés
 * d'affilée. Un 7B ne compte pas les mots consécutifs. Même diagnostic que pour
 * `confidence` : ce que le modèle ne sait pas faire sur lui-même se fait ici,
 * de façon déterministe et testable.
 *
 * L'enjeu n'est pas cosmétique : le contrat §8 fait porter sur nous
 * l'attribution du contenu publié, et recopier la prose d'un éditeur relève du
 * droit d'auteur, pas du style.
 */

/**
 * Le score porte sur les mots ORDINAIRES d'une suite reprise, jamais sur son
 * nombre de mots brut.
 *
 * « le purificateur d'air Xiaomi Smart Air Purifier 4 Compact » fait neuf mots,
 * mais six d'entre eux sont le nom du produit : il n'existe aucune façon d'en
 * parler sans les écrire. Les compter reviendrait à rejeter un draft
 * irréprochable. Ne sont comptés que les mots qu'on aurait pu formuler
 * autrement — ceux-là seuls révèlent une recopie.
 */
export interface VerbatimRun {
  /** Nombre de mots ordinaires de la plus longue suite reprise. */
  score: number;
  /** La suite reprise, telle qu'elle apparaît dans le texte produit. */
  run: string;
  /** Nombre total de mots de cette suite, noms propres et chiffres compris. */
  length: number;
}

/**
 * Seuil calé sur six générations réelles (voir SESSION.md).
 *
 * Mesures observées, en mots ordinaires :
 *
 *   2, 2, 5   reformulations honnêtes — la plus longue est « la meilleure durée de vie »
 *   8         clause recopiée — « est au cœur d'une nouvelle technologie prometteuse »
 *   9, 11     phrases entières recopiées
 *
 * Le creux se situe entre 5 et 8. Le seuil s'y pose au plus près des recopies :
 * 7 mots ordinaires tolérés, le 8e déclenche le rejet. Deux mots de marge
 * au-dessus de la plus longue reformulation honnête observée, et la clause de
 * 8 mots — qui est bien une recopie, pas une tournure inévitable — tombe.
 *
 * Huit mots ORDINAIRES d'affilée, c'est de la prose, plus une contrainte
 * technique : le nom de produit le plus long du corpus (« Xiaomi Smart Air
 * Purifier 4 Compact », 10 mots bruts) ne pèse que 2 mots ordinaires.
 *
 * L'échantillon est petit (6 générations). C'est une constante, à recaler sur
 * un corpus plus large quand le CE-Lot 4 en produira un.
 */
export const MAX_VERBATIM_RUN = 7;

/** Fins de phrase, pour distinguer une majuscule de nom propre d'une majuscule de position. */
const SENTENCE_ENDINGS = '.!?:;…\n';

interface ScannedWord {
  word: string;
  /** Première majuscule de la phrase : elle ne prouve rien sur la nature du mot. */
  sentenceInitial: boolean;
}

/**
 * Découpe en mots, en retenant la position de chacun.
 *
 * L'apostrophe sépare — « d'Avengers » fait deux mots, et « Avengers » n'est
 * alors PAS en tête de phrase, donc bien reconnu comme nom propre.
 */
function scan(text: string): ScannedWord[] {
  const found: ScannedWord[] = [];
  const pattern = /[\p{L}\p{N}]+/gu;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    const before = text.slice(0, match.index).trimEnd();
    const previous = before.at(-1);
    found.push({
      word: match[0],
      sentenceInitial: previous === undefined || SENTENCE_ENDINGS.includes(previous),
    });
  }
  return found;
}

function words(text: string): string[] {
  return scan(text).map((entry) => entry.word);
}

/** Casse et accents ne doivent pas suffire à masquer une recopie. */
function normalize(word: string): string {
  return word.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

/**
 * Mots que l'on ne peut pas reformuler : noms propres et porteurs de chiffres.
 *
 * Repérés par la MAJUSCULE dans la source — mais une majuscule de DÉBUT DE
 * PHRASE ne prouve rien : « Un » ouvrant un titre n'est pas un nom propre. La
 * compter comme telle offrait un mot gratuit à chaque phrase recopiée, et une
 * recopie de titre passait sous le seuil. Seule une majuscule en position
 * interne vaut nom propre.
 *
 * Un mot suffit à se qualifier : s'il apparaît une seule fois en majuscule
 * ailleurs qu'en tête de phrase, il est irréductible partout.
 */
export function irreducibleWords(source: string): Set<string> {
  const set = new Set<string>();
  for (const { word, sentenceInitial } of scan(source)) {
    if (/\p{N}/u.test(word) || (!sentenceInitial && /^\p{Lu}/u.test(word))) {
      set.add(normalize(word));
    }
  }
  return set;
}

/**
 * Plus longue suite de mots consécutifs commune à la source et au texte produit,
 * évaluée à son nombre de mots ordinaires.
 *
 * Programmation dynamique classique du plus long suffixe commun, à ceci près
 * qu'on maximise le SCORE et non la longueur : une suite de dix noms propres ne
 * doit jamais l'emporter sur cinq mots de prose recopiée.
 */
export function longestVerbatimRun(source: string, body: string): VerbatimRun {
  const irreducible = irreducibleWords(source);
  const sourceWords = words(source).map(normalize);
  const bodyOriginal = words(body);
  const bodyWords = bodyOriginal.map(normalize);

  let best: VerbatimRun = { score: 0, run: '', length: 0 };
  let previousLength = new Int32Array(bodyWords.length + 1);
  let previousScore = new Int32Array(bodyWords.length + 1);

  for (let i = 1; i <= sourceWords.length; i += 1) {
    const currentLength = new Int32Array(bodyWords.length + 1);
    const currentScore = new Int32Array(bodyWords.length + 1);

    for (let j = 1; j <= bodyWords.length; j += 1) {
      if (sourceWords[i - 1] !== bodyWords[j - 1]) continue;

      const length = (previousLength[j - 1] ?? 0) + 1;
      const score = (previousScore[j - 1] ?? 0) + (irreducible.has(bodyWords[j - 1] ?? '') ? 0 : 1);
      currentLength[j] = length;
      currentScore[j] = score;

      if (score > best.score || (score === best.score && length > best.length)) {
        best = { score, length, run: bodyOriginal.slice(j - length, j).join(' ') };
      }
    }
    previousLength = currentLength;
    previousScore = currentScore;
  }

  return best;
}

/** `true` si le texte produit recopie la source au-delà du seuil toléré. */
export function isTooExtractive(source: string, body: string, max = MAX_VERBATIM_RUN): boolean {
  return longestVerbatimRun(source, body).score > max;
}
