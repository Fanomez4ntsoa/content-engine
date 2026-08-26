import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { containsTerm, normalizeText } from '../editorial/scoring.js';
import type { Photo } from './pexels.js';

/**
 * Correctif 4 — LA COHÉRENCE DE MARQUE de l'illustration.
 *
 * POURQUOI CE FICHIER EXISTE. Les images sont cherchées par mot-clé générique de
 * persona (« premium smartphone »), et ces mots-clés ramènent des téléphones de
 * marque IDENTIFIABLE. Mesuré le 2026-08-26 sur l'API réelle : « premium
 * smartphone » rend 8 photos sur 15 dont les métadonnées nomment une marque —
 * iPhone 12 Pro, Galaxy S22. Un article sur le Pixel 11 pouvait donc s'illustrer
 * d'un iPhone, ce qu'aucun compte éditorial crédible ne fait.
 *
 * CE QUE LA MESURE A RÉFUTÉ, et qui explique la forme de ce module. L'idée
 * naturelle est de chercher LA BONNE marque — la photo du produit dont parle
 * l'article. C'est impossible sur Pexels, et ce n'est pas une question de
 * requête :
 *
 *  - le numéro de modèle n'est pas honoré. « Google Pixel 11 », « Google Pixel
 *    42 » et « Google Pixel 999 » rendent les mêmes trois photos de tête ; le
 *    quatrième résultat de « Pixel 11 » est un téléphone quelconque affichant le
 *    logo ANDROID 11 ;
 *  - le fonds produit n'existe pas. Sur 80 résultats par marque, UNE seule photo
 *    nomme un modèle de Pixel, trois un Galaxy, deux un iPhone, zéro un
 *    Fairphone.
 *
 * D'où le sens du filtre : **on ne cherche pas la bonne marque, on écarte les
 * mauvaises.** C'est ce que le stock permet — 646 photos anonymes sur 799
 * résultats mesurés. Déterministe et en code, cinquième application de
 * CLAUDE.md D.8 : aucun LLM n'est consulté pour reconnaître une marque.
 *
 * ⚠️ CE MODULE NE ROUVRE PAS LE PIÈGE « OBJET » DE D.20. Un article sur la Pixel
 * Watch nomme bien « google », et le filtre en tire la seule conséquence qu'il
 * sache tirer : écarter les photos Apple et Samsung. Il ne va PAS chercher un
 * téléphone Pixel — la requête reste le mot-clé de la persona, inchangé. Le
 * filtre ne sait qu'ÔTER ; il n'ajoute aucune recherche, donc il ne peut pas
 * inventer un objet. Un test le verrouille.
 */

export const BrandConfigSchema = z
  .object({
    _comment: z.string().optional(),
    _comment_absents: z.string().optional(),
    _comment_erreur: z.string().optional(),
    /**
     * Marque → les mots qui la nomment. UNE table, lue des deux côtés.
     *
     * La symétrie n'est pas une élégance, c'est la garantie : c'est le même
     * « pixel » qui reconnaît la marque d'un titre français et celle du slug
     * d'une photo. Deux listes finiraient par diverger, et le filtre écarterait
     * alors des marques qu'il ne sait plus reconnaître dans les articles — ou
     * l'inverse (CLAUDE.md D.11).
     *
     * Deux caractères au minimum : « lg » et « mi » sont à la frontière, et
     * seul le premier a été mesuré comme réel.
     */
    brands: z.record(z.string().min(1), z.array(z.string().min(2)).min(1)),
  })
  .strict();

export type BrandConfig = z.infer<typeof BrandConfigSchema>;
export type BrandTable = BrandConfig['brands'];

export const DEFAULT_BRANDS_PATH = resolve(process.cwd(), 'config/brands.json');

export function loadBrandConfig(path = DEFAULT_BRANDS_PATH): BrandConfig {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`Configuration des marques introuvable : ${path}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (cause) {
    throw new Error(`Configuration des marques illisible (JSON invalide) : ${path} — ${(cause as Error).message}`);
  }

  const result = BrandConfigSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`Configuration des marques invalide : ${path}\n${result.error.message}`);
  }
  return result.data;
}

/**
 * Les marques nommées dans un texte, dédoublonnées.
 *
 * `normalizeText` et `containsTerm` viennent du scoring (4a) : ce sont eux qui
 * plient les accents et exigent un mot ENTIER. La frontière de mot n'est pas un
 * détail — le photographe « Bullet Honore » contient « honor » en sous-chaîne,
 * et un `includes()` en ferait une photo Honor. Réutiliser ces deux fonctions
 * plutôt que d'en réécrire une variante est la même règle que partout ici : une
 * seconde implémentation divergerait.
 */
export function detectBrands(text: string, table: BrandTable): string[] {
  const normalized = normalizeText(text);
  const found: string[] = [];
  for (const [brand, tokens] of Object.entries(table)) {
    if (tokens.some((token) => containsTerm(normalized, token))) found.push(brand);
  }
  return found;
}

/**
 * La marque dont parle l'article — SON TITRE, jamais son extrait.
 *
 * C'est la décision de D.19 reprise telle quelle, et elle a été re-mesurée pour
 * ce correctif-ci sur les 444 articles de la base. Lire l'extrait ajouterait des
 * marques à 8 articles, et le cas qui tranche est celui-ci :
 *
 *   « Le test du smartphone Google Pixel 11 Pro a rejoint notre comparatif… »
 *      titre           → [google]
 *      titre + extrait → [google, oppo]
 *
 * L'extrait d'un comparatif cite les concurrents en passant. Les lire ferait
 * AUTORISER une photo d'Oppo sur un article Pixel — c'est-à-dire exactement le
 * défaut qu'on corrige, réintroduit par la porte de derrière.
 *
 * Un titre peut ne nommer AUCUNE marque : c'est le cas ordinaire, pas une
 * erreur. Mesuré sur les 17 candidats retenus d'une journée réelle : 9 n'en
 * nomment aucune.
 */
export function articleBrands(title: string, table: BrandTable): string[] {
  return detectBrands(title, table);
}

/**
 * Les marques nommées par les métadonnées d'une photo : son texte alternatif ET
 * le slug de sa page.
 *
 * Les deux, parce que la mesure dit que le signal est surtout dans le SECOND.
 * Le slug est le titre d'origine du contributeur (« silver-iphone-6-on-white-
 * table »), l'alt une description générée qui évite les noms de marques
 * (« Overhead view of digital devices on a white table »). Sur 496 photos :
 * iphone 48 fois dans le slug contre 2 dans l'alt, samsung 14 contre 3, apple
 * 9 contre 1. Ne lire que l'alt manquerait la quasi-totalité des marques.
 *
 * Le nom du PHOTOGRAPHE n'est jamais lu. Mesuré, et ce sont trois vrais faux
 * positifs : « Nothing Ahead », « Google DeepMind », « Bullet Honore ». Ce sont
 * des gens, pas des marques.
 */
export function photoBrands(photo: Photo, table: BrandTable): string[] {
  return detectBrands(`${photo.alt} ${photo.page}`, table);
}

/**
 * LE FILTRE NÉGATIF. Écarte les photos qui nomment une marque AUTRE que celle de
 * l'article.
 *
 * Trois cas, et le troisième est celui qui compte :
 *
 *  1. photo anonyme (aucune marque détectée) → GARDÉE. C'est la majorité, et
 *     c'est ce qui permet au filtre de ne rien appauvrir ;
 *  2. photo dont toutes les marques sont nommées par l'article → GARDÉE. Un
 *     Galaxy sur un article Galaxy est cohérent ;
 *  3. photo nommant une marque absente du titre → ÉCARTÉE. C'est le grief : un
 *     iPhone sur un article Pixel.
 *
 * Corollaire du cas 3, et il est voulu : un article qui ne nomme AUCUNE marque
 * ne garde que des photos anonymes. Afficher une marque au hasard sur un article
 * générique est le même défaut de crédibilité, simplement moins visible.
 *
 * Le filtre ne classe pas et ne réordonne pas — il retire, et l'ordre de Pexels
 * est préservé pour que `pick()` reste stable (voir `illustrate.ts`).
 */
export function filterByBrand(
  photos: readonly Photo[],
  brandsOfArticle: readonly string[],
  table: BrandTable,
): Photo[] {
  const allowed = new Set(brandsOfArticle);
  return photos.filter((photo) => photoBrands(photo, table).every((brand) => allowed.has(brand)));
}
