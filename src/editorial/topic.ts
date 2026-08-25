import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { normalizeText } from './scoring.js';

/**
 * Correctif 2 — DÉDUPLICATION PAR SUJET.
 *
 * POURQUOI CE FICHIER EXISTE. Mini-test réel : deux posts sont sortis le même
 * jour, sous la même persona, tous deux sur le Pixel 11 Pro.
 *
 *   « Google Pixel 11 Pro XL : plus abouti et plus cher… »
 *   « Google Pixel 11 Pro intégré à notre comparatif de 257 smartphones »
 *
 * Deux URL différentes, donc deux articles différents pour la déduplication du
 * CE-Lot 2 — elle porte sur l'URL normalisée (CLAUDE.md D.6), et c'est le bon
 * critère POUR CE QU'ELLE FAIT : reconnaître qu'un éditeur a republié le même
 * article. Elle n'a jamais prétendu reconnaître deux articles distincts sur le
 * même produit. Le round-robin du 4b, lui, équilibre les PERSONAS, pas les
 * sujets : rien dans la chaîne ne regardait de quoi on venait de parler.
 *
 * Ce module regarde exactement cela, et rien d'autre. Il ne touche ni au
 * scoring (4a) ni à la génération (CE-Lot 3) : il s'intercale entre les deux et
 * retire des candidats. Déterministe et en code — aucun LLM n'est consulté pour
 * juger d'une ressemblance, quatrième application de CLAUDE.md D.8.
 */

export const TopicConfigSchema = z
  .object({
    _comment: z.string().optional(),
    /**
     * Nombre de mots-clés significatifs communs à partir duquel deux titres
     * parlent du MÊME sujet. Voir `sameTopic()` pour le calibrage mesuré.
     *
     * Le plancher structurel est 2 : un seul mot partagé ne peut jamais suffire
     * (« Android », « Samsung » et « 5G » traversent la moitié des flux). La
     * valeur retenue est 3, et c'est un test sur les deux cas réels qui la
     * verrouille, pas ce schéma — un seuil se justifie par une mesure.
     */
    min_shared_keywords: z.number().int().min(2),
    /**
     * Les mots qui ne portent aucune identité de sujet.
     *
     * ⚠️ CE N'EST PAS UNE LISTE NOIRE DE SUJETS. La distinction est celle de
     * CLAUDE.md D.11 et D.18 : énumérer les sujets indésirables ne converge
     * jamais, énumérer la GRAMMAIRE d'un titre de presse est un ensemble fermé.
     * Trois familles, et le fichier de configuration les sépare :
     *
     *  1. les mots grammaticaux français (« le », « de », « pour »…) ;
     *  2. le vocabulaire de rubrique (« test », « avis », « comparatif »,
     *     « prix », « meilleurs ») — il décrit la FORME de l'article, jamais son
     *     sujet. Sans lui, « Test du Galaxy S26 Ultra : notre avis complet » et
     *     « Test du Galaxy Z Fold 8 : notre avis complet » partageraient cinq
     *     mots et passeraient pour le même produit ;
     *  3. les mots que TOUS nos articles peuvent porter (« smartphone »,
     *     « mobile », « appareil »). `domain_terms` garantit déjà que chaque
     *     article retenu parle de téléphones — un mot vrai partout ne distingue
     *     rien ici. C'est le raisonnement de D.11 pris par l'autre bout.
     */
    stopwords: z.array(z.string().min(1)).min(1),
  })
  .strict();

export type TopicConfig = z.infer<typeof TopicConfigSchema>;

export const DEFAULT_TOPICS_PATH = resolve(process.cwd(), 'config/topics.json');

export function loadTopicConfig(path = DEFAULT_TOPICS_PATH): TopicConfig {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`Configuration des sujets introuvable : ${path}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (cause) {
    throw new Error(`Configuration des sujets illisible (JSON invalide) : ${path} — ${(cause as Error).message}`);
  }

  const result = TopicConfigSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`Configuration des sujets invalide : ${path}\n${result.error.message}`);
  }
  return result.data;
}

/**
 * Les mots-clés significatifs d'un titre, dédoublonnés, dans l'ordre de lecture.
 *
 * Le titre, et pas l'extrait : c'est le titre que la rédaction écrit pour dire
 * DE QUOI elle parle, et c'est là que se trouvent les noms de produits. Un
 * extrait mentionne trois concurrents en passant — le scoring s'en accommode
 * parce qu'il pondère (D.7 : `title_weight` vaut trois fois `excerpt_weight`),
 * un test d'identité de sujet, lui, y noierait le signal.
 *
 * `normalizeText()` est celui du scoring, réutilisé tel quel : accents repliés,
 * casse repliée, ponctuation transformée en séparateur. Un même texte doit
 * donner les mêmes mots des deux côtés du moteur — deux normalisations
 * différentes finiraient par diverger sur un cas que personne ne verrait passer.
 *
 * Deux filtres seulement, et ils se relisent :
 *
 *  - les mots vides tombent (voir `TopicConfigSchema.stopwords`) ;
 *  - les tokens d'UNE lettre tombent, mais pas les chiffres d'un caractère. Une
 *    lettre isolée est un débris d'élision (« l'iPhone » donne « l iphone »,
 *    « d'Apple » donne « d apple ») ; un chiffre isolé est un numéro de modèle
 *    (le « 8 » de « Galaxy Z Fold 8 »), c'est-à-dire exactement le marqueur que
 *    ce module cherche.
 */
export function topicKeywords(title: string, config: TopicConfig): string[] {
  const stop = new Set(config.stopwords.map((word) => normalizeText(word).trim()));
  const seen = new Set<string>();
  const keywords: string[] = [];

  for (const token of normalizeText(title).trim().split(' ')) {
    if (token === '') continue;
    if (token.length === 1 && !/[0-9]/.test(token)) continue;
    if (stop.has(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    keywords.push(token);
  }
  return keywords;
}

/** Mots-clés présents des deux côtés, dans l'ordre du premier titre. */
export function sharedKeywords(a: readonly string[], b: readonly string[]): string[] {
  const other = new Set(b);
  return a.filter((keyword) => other.has(keyword));
}

/**
 * LE SEUIL — et pourquoi 3.
 *
 * Le critère est un NOMBRE ABSOLU de mots-clés communs, pas une proportion. Ce
 * n'est pas un raccourci : les proportions usuelles se trompent précisément sur
 * les deux cas mesurés, parce qu'elles récompensent les titres courts.
 *
 *   Jaccard (|∩| / |∪|)        cas réel 4/11 = 0,36   contre-cas 2/4 = 0,50
 *   Recouvrement (|∩| / min)   cas réel 4/7  = 0,57   contre-cas 2/3 = 0,67
 *
 * Dans les deux cas, le contre-exemple (« Google Pixel 11 » / « Google Pixel
 * Watch », deux produits différents) score PLUS HAUT que le vrai doublon. Aucun
 * seuil sur ces mesures ne peut les séparer dans le bon sens. Le compte absolu,
 * lui, les sépare franchement : 4 contre 2.
 *
 * D'où la lecture du seuil, qui est une phrase et non un nombre magique :
 *
 *   2 mots communs = MARQUE + GAMME. C'est une famille de produits, pas un
 *     produit. « Google Pixel » est partagé par un téléphone et une montre, et
 *     « Samsung Galaxy » par une centaine d'appareils.
 *   3 mots communs = MARQUE + GAMME + MODÈLE, une désignation complète. Le
 *     doublon réel en partage quatre : google, pixel, 11, pro.
 *
 * 3 est donc la plus petite valeur qui sépare les deux cas MESURÉS, et elle
 * s'énonce sans parler de chiffres. Au-delà (4), on manquerait un doublon dès
 * que l'un des deux titres est court — « iPhone 17 : le test » n'a que deux
 * mots-clés à offrir.
 *
 * LE SENS DE L'ERREUR EST CHOISI. Un faux « même sujet » écarte du bon contenu
 * définitivement ; un vrai doublon manqué coûte un post redondant, une fois. On
 * penche donc vers le faux négatif, et deux décisions le montrent : le compte
 * exige un recouvrement franc plutôt qu'un simple air de famille, et « plus »
 * est un mot vide (adverbe français bien plus fréquent, dans nos flux, que le
 * qualificatif d'un « Galaxy S26 Plus ») — deux « S26 Plus » se manqueront
 * plutôt que de risquer d'emporter un article voisin.
 */
export function sameTopic(a: readonly string[], b: readonly string[], config: TopicConfig): boolean {
  return sharedKeywords(a, b).length >= config.min_shared_keywords;
}

/** Ce qui a fait écarter un candidat : contre quoi, et sur quels mots. */
export interface TopicCollision {
  /** Le titre GARDÉ, celui qui occupe le sujet. */
  against: string;
  /** Les mots-clés communs qui ont emporté la décision. */
  shared: string[];
  /** `published` = déjà déposé aujourd'hui ; `batch` = un autre candidat du même tour. */
  origin: 'published' | 'batch';
}

export interface TopicDrop<T> {
  candidate: T;
  collision: TopicCollision;
}

export interface TopicDedupResult<T> {
  /** Les candidats retenus, DANS LEUR ORDRE D'ENTRÉE. */
  kept: T[];
  dropped: Array<TopicDrop<T>>;
}

/**
 * Ce que le filtre a besoin de savoir d'un candidat, et rien de plus.
 *
 * Volontairement structurel plutôt que couplé à `Assignment` : le module reste
 * testable sur des objets de deux champs, et le pipeline lui passe ce qu'il
 * veut. Le titre est celui de l'ARTICLE SOURCE — pas celui du draft, qui
 * n'existe pas encore à cette étape et qui, écrit par le modèle, ne nomme même
 * pas toujours le produit.
 */
export interface TopicSubject {
  title: string;
  /** Score de pertinence du CE-Lot 4a. À sujet égal, le plus haut gagne. */
  score: number;
}

/**
 * Écarte les candidats qui parlent d'un sujet déjà pris.
 *
 * DEUX SOURCES DE COLLISION, et le filtre couvre les deux dans la même passe :
 *
 *  1. `publishedTitles` — les articles déjà DÉPOSÉS aujourd'hui, lus dans le
 *     registre du jour du scheduler. C'est le cas « un cycle de 7 h a publié un
 *     Pixel, le cycle de 13 h en propose un autre ».
 *  2. les candidats entre eux — le cas « deux Pixel dans le même tour », qui est
 *     celui du mini-test.
 *
 * Les déjà-publiés sont examinés EN PREMIER : ils ne sont pas rejouables, alors
 * qu'un candidat du lot est encore négociable. Un candidat qui entrerait en
 * collision avec les deux est donc écarté au nom du plus fort des deux motifs.
 *
 * L'ARBITRAGE : le meilleur score garde le sujet. On descend donc les candidats
 * par score DÉCROISSANT, et le premier arrivé prend la place. À score
 * rigoureusement égal, l'ordre d'entrée départage — un tri stable et un
 * départage fixe valent mieux qu'un ordre dépendant du moteur : le pipeline doit
 * être reproductible d'une exécution à l'autre (même exigence que `assign()`).
 *
 * ⚠️ L'ordre de SORTIE n'est pas celui du parcours. `kept` rend les candidats
 * dans leur ordre d'entrée, parce que cet ordre est celui du tour de rôle entre
 * personas (CLAUDE.md D.14) : le rendre trié par score reviendrait à défaire
 * l'équité éditoriale au passage, sans que personne ne l'ait demandé.
 *
 * Fonction PURE : ni horloge, ni base, ni réseau. La fenêtre de temps ne se
 * décide pas ici — voir `publishedTitles` du pipeline.
 */
export function dedupeByTopic<T extends TopicSubject>(
  candidates: readonly T[],
  publishedTitles: readonly string[],
  config: TopicConfig,
): TopicDedupResult<T> {
  const published = publishedTitles.map((title) => ({ title, keywords: topicKeywords(title, config) }));
  const taken: Array<{ title: string; keywords: string[]; origin: 'published' | 'batch' }> = published.map((p) => ({
    ...p,
    origin: 'published' as const,
  }));

  const ranked = candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => b.candidate.score - a.candidate.score || a.index - b.index);

  const keptIndexes = new Set<number>();
  const dropped: Array<TopicDrop<T>> = [];

  for (const { candidate, index } of ranked) {
    const keywords = topicKeywords(candidate.title, config);
    const collision = taken.find((held) => sameTopic(keywords, held.keywords, config));

    if (collision === undefined) {
      keptIndexes.add(index);
      taken.push({ title: candidate.title, keywords, origin: 'batch' });
      continue;
    }

    dropped.push({
      candidate,
      collision: {
        against: collision.title,
        shared: sharedKeywords(keywords, collision.keywords),
        origin: collision.origin,
      },
    });
  }

  return { kept: candidates.filter((_, index) => keptIndexes.has(index)), dropped };
}

/** Motif d'écartement, lisible dans un journal comme dans un test. */
export function describeCollision(collision: TopicCollision): string {
  const where = collision.origin === 'published' ? 'déjà publié aujourd’hui' : 'gardé ce tour-ci';
  return `même sujet que « ${collision.against} » (${where}) — en commun : ${collision.shared.join(', ')}`;
}

/*
 * CE QUI N'EST PAS ATTRAPÉ, ET C'EST ASSUMÉ.
 *
 * Deux articles sur le même produit dont AUCUN titre ne le nomme de la même
 * façon — « Le successeur du 10 Pro se montre » face à « Google Pixel 11 Pro :
 * les specs ». Il faudrait une base de connaissance des produits pour les
 * rapprocher, ou un LLM : les deux sortent du périmètre, et le second est
 * exactement ce que D.8 interdit à cette couche.
 *
 * La discipline reste celle de `MAX_VERBATIM_RUN` et du garde-fou de langue :
 * ce module est calé sur deux cas réellement observés. Si un doublon d'une autre
 * forme est un jour mesuré, il devient une mesure, et on écrira le code que
 * cette mesure justifie — pas avant.
 */
