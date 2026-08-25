import { containsTerm, normalizeText } from './scoring.js';

/**
 * Correctif 3 — LE PÉRIMÈTRE : on parle de téléphones, pas d'ordinateurs.
 *
 * POURQUOI CE FICHIER EXISTE. Mesuré pendant le mini-test : un article sur le
 * Samsung Galaxy Book6 Edge — un ordinateur portable — a été attribué à Chloé
 * (persona smartphone haut de gamme) et a produit un post.
 *
 * Le scoring avait raison sur ses propres termes. `domain_terms` demande qu'un
 * article nomme un téléphone (D.11) ; le titre disait « Samsung **Galaxy**
 * Book6 Edge », et « galaxy » est un mot du domaine. Un article de portable
 * partage d'ailleurs presque tout le vocabulaire d'un article de téléphone :
 * OLED, Snapdragon, performances, autonomie, pouces. Aucune pondération ne les
 * sépare — c'est le SUJET qui diffère, pas le champ lexical.
 *
 * Cette règle S'AJOUTE au garde-fou de domaine, elle ne le remplace pas :
 * `domain_terms` reste la liste blanche qui dit de quoi on parle, celle-ci
 * retire ensuite le petit nombre de cas où l'objet nommé n'est pas un téléphone.
 * Déterministe et en code, comme les trois correctifs précédents (D.8).
 */

/**
 * CE QUE LA MESURE A RÉFUTÉ, ET C'EST LE CŒUR DU CORRECTIF.
 *
 * L'idée naturelle est de se fier à la POSITION du marqueur : dans le titre,
 * c'est le sujet ; dans le seul extrait, c'est une mention. Les données de la
 * base la réfutent, et dans les deux sens.
 *
 * Dans un sens — le cas réel n'a AUCUN mot d'ordinateur dans son titre :
 *
 *   Titre   : « Test Samsung Galaxy Book6 Edge : un 16 pouces OLED performant
 *              mais fermé à toute évolution »
 *   Extrait : « Le Galaxy Book6 Edge est un PC portable fin et léger… »
 *
 * Le vocabulaire générique (« ordinateur portable », « PC portable »,
 * « laptop ») n'apparaît que dans l'extrait. Une règle du titre bâtie sur ces
 * termes aurait manqué le seul article qu'on cherche à attraper.
 *
 * Dans l'autre sens — les contre-cas à protéger portent le marqueur EN PLEIN
 * TITRE : « Le téléphone qui veut remplacer votre ordinateur portable »,
 * « DeX : transformez votre Galaxy en ordinateur portable ». Une règle du titre
 * les écarterait tous les deux.
 *
 * Ce qui sépare réellement les deux familles se lit sur les données, et ce
 * n'est pas la position :
 *
 *   Galaxy Book6 Edge     marqueurs « pc portable », « galaxy book »  ·  aucun téléphone nommé
 *   Surface Laptop 8      marqueurs « laptop », « pc portable »       ·  aucun téléphone nommé
 *   « ce smartphone rivalise avec un PC portable »   ·  « smartphone »
 *   « transformez votre Galaxy en ordinateur portable »  ·  « galaxy »
 *   « ce chargeur alimente un ordinateur portable, un smartphone… »  ·  « smartphone » (cas réel de la base)
 *
 * D'où la règle, en une phrase : **on retire du texte le morceau qui désigne
 * l'ordinateur, et on regarde s'il reste un téléphone dans la phrase.**
 *
 * Le retrait n'est pas un détail d'implémentation, c'est ce qui fait tenir la
 * règle : « Galaxy Book » CONTIENT « galaxy », qui est un mot du domaine. Sans
 * retirer d'abord la gamme nommée, le cas réel se sauverait tout seul avec le
 * mot même qui le désigne — vérifié : retirer « galaxy book » de la liste, et
 * l'article du mini-test repasse.
 */

/** Ce qui a fait sortir un article du périmètre. */
export interface ScopeFinding {
  /** Les marqueurs trouvés, dans l'ordre de la configuration. */
  terms: string[];
  /**
   * Le marqueur figure-t-il dans le titre ?
   *
   * DIAGNOSTIC SEULEMENT, jamais une condition. Le champ existe pour montrer
   * dans la démo que la position ne discrimine rien : les articles gardés
   * comme les articles écartés le portent parfois dans le titre.
   */
  inTitle: boolean;
}

/** Ce que la règle a besoin de lire dans `config/scoring.json`. */
export interface ScopeConfig {
  off_scope_terms: string[];
  domain_terms: string[];
}

/**
 * Motif d'exclusion, avec une tolérance que `containsTerm` n'a pas.
 *
 * `containsTerm` (scoring) tolère le pluriel français simple, et rien d'autre —
 * délibérément : la morphologie est de la donnée, pas une devinette du code.
 * Ici il faut UNE tolérance de plus, et elle est nommée : **le numéro de modèle
 * collé au nom de gamme**. Les titres écrivent « Galaxy Book6 », « Book5 »,
 * jamais « Galaxy Book 6 ». Sans `[0-9]*`, le terme « galaxy book » manquerait
 * précisément l'article qui a motivé ce fichier.
 *
 * Elle ne s'applique QU'ICI, sur une liste de dix termes relus à la main. La
 * généraliser au scoring ferait trouver « pixel 11 » sous « pixel1 ».
 */
function offScopePattern(term: string): RegExp {
  return new RegExp(` ${normalizeText(term).trim()}[0-9]*(s|x)? `);
}

/**
 * Retire du texte normalisé toutes les occurrences d'un marqueur.
 *
 * La boucle plutôt qu'un `replace` global : deux occurrences voisines partagent
 * leur espace de séparation (« pc portable pc portable »), et un `/g` en
 * manquerait une sur deux. Dix termes sur ~600 caractères — le coût est nul et
 * la correction est évidente à la lecture.
 */
function strip(text: string, term: string): string {
  const pattern = offScopePattern(term);
  let result = text;
  while (pattern.test(result)) result = result.replace(pattern, ' ');
  return result;
}

/**
 * L'article est-il hors périmètre ? `null` = il reste dans le périmètre.
 *
 * Fonction PURE : ni horloge, ni base, ni réseau, ni LLM.
 *
 * L'ancre de sauvetage est `domain_terms` LUI-MÊME, et non une seconde liste de
 * mots « téléphone » à tenir à jour à côté. Deux raisons :
 *
 *  1. la question posée est exactement celle de D.11 — « reste-t-il un
 *     téléphone dans cette phrase ? » —, et elle a déjà sa réponse en
 *     configuration. Une liste parallèle divergerait de la première au premier
 *     constructeur ajouté ;
 *  2. elle est LARGE (une trentaine de termes, « forfait » et « 5g » compris),
 *     donc elle sauve facilement. C'est le sens d'erreur voulu : un ordinateur
 *     qui parle aussi de 5G passe, un vrai téléphone n'est jamais écarté par
 *     accident. Voir « LE SENS DE L'ERREUR » plus bas.
 */
export function findOffScope(title: string, excerpt: string, config: ScopeConfig): ScopeFinding | null {
  const text = normalizeText(`${title} ${excerpt}`);
  const terms = config.off_scope_terms.filter((term) => offScopePattern(term).test(text));
  if (terms.length === 0) return null;

  // Le texte PRIVÉ de ce qui désigne l'ordinateur. C'est là-dedans, et pas dans
  // le texte d'origine, qu'on cherche un téléphone.
  let stripped = text;
  for (const term of terms) stripped = strip(stripped, term);

  const anchor = config.domain_terms.some((term) => containsTerm(stripped, term));
  if (anchor) return null;

  const titleText = normalizeText(title);
  return { terms, inTitle: terms.some((term) => offScopePattern(term).test(titleText)) };
}

/** Motif d'exclusion, lisible dans un journal comme dans un test. */
export function describeOffScope(finding: ScopeFinding): string {
  return (
    `hors périmètre : ${finding.terms.join(', ')} — aucun téléphone nommé une fois ce terme retiré ` +
    `(marqueur ${finding.inTitle ? 'dans le titre' : "dans l'extrait seulement"})`
  );
}

/*
 * LE SENS DE L'ERREUR — ASYMÉTRIQUE, ET CHOISI.
 *
 * Écarter un vrai smartphone est une perte sèche : l'article ne sera jamais
 * publié, et personne ne saura qu'il manquait. Laisser passer un ordinateur
 * coûte un post à recaler, et il existe déjà un filet pour cela — la validation
 * humaine sur `/admin/automation`, où rien n'est publié sans un clic. Les deux
 * erreurs ne pèsent donc pas le même poids, et la règle penche du côté prudent :
 *
 *  - la liste de marqueurs est COURTE et sans ambiguïté. « portable » seul n'y
 *    est PAS, et ne doit jamais y entrer : en français c'est un téléphone
 *    (« conserver un ancien téléphone portable » est dans la base). Seules les
 *    locutions complètes comptent — « ordinateur portable », « pc portable » ;
 *  - « tablette » n'y est pas non plus. Trop proche du mobile (même OS, mêmes
 *    usages), et le mot apparaît dans des articles téléphone parfaitement
 *    légitimes — la base en porte un : « Ce chargeur alimente un ordinateur
 *    portable, un smartphone et une tablette ». Mesuré, en outre : la seule
 *    tablette de la base (« Test Boox Note Air5 C ») n'a jamais passé le seuil,
 *    l'exclure ne gagnerait donc rien de constaté contre un risque réel ;
 *  - l'ancre de sauvetage est volontairement facile à déclencher (voir
 *    `findOffScope`) ;
 *  - les ordinateurs de BUREAU ne sont pas visés. Aucun n'a jamais atteint le
 *    seuil ; écrire une règle contre un défaut jamais observé, c'est la
 *    discipline de `MAX_VERBATIM_RUN` prise à l'envers.
 *
 * Et ce qui n'est PAS attrapé, comme toujours, est assumé : un ordinateur dont
 * ni le titre ni l'extrait ne portent le moindre mot d'ordinateur. Il faudrait
 * connaître les gammes de tous les constructeurs — une taxonomie, c'est-à-dire
 * la liste noire sans fin que D.11 et D.18 ont déjà refusée deux fois. La
 * validation humaine reste le filet, et c'est son rôle.
 */
