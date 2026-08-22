import { describe, expect, it } from 'vitest';
import {
  describeForeignScript,
  findForeignScript,
  findForeignScriptInDraft,
  isLatinScript,
} from '../src/generation/language.js';

/**
 * LA PIÈCE À CONVICTION.
 *
 * Fragment relevé TEL QUEL dans le body d'un post qui a atteint le feed pendant
 * le mini-test réel (~8 posts sur deux jours, un seul cas). Le modèle a coupé sa
 * phrase française sur « un changement d' » et soudé derrière un message
 * d'erreur interne en chinois — « l'appareil ne répond plus, veuillez
 * réessayer… si vous avez besoin de sujets sur les smartphones et la tech ».
 *
 * Ne pas « nettoyer » cette constante : c'est la seule mesure dont ce
 * garde-fou dispose, et le test qui compte.
 */
const CORRUPTED_BODY =
  "Est-ce suffisant pour motiver un changement d'设备已停止响应，请尝试再次输入或修改您的问题。" +
  '如果您需要关于智能手机和科技的讨论话题';

/** Le même draft, mais propre : ce que le second tirage aurait dû produire. */
const CLEAN_DRAFT = {
  title: 'Un capteur photo revu pour les scènes sombres',
  body:
    "Le constructeur annonce un capteur retravaillé pour les prises de vue en faible lumière. " +
    "Est-ce suffisant pour motiver un changement d'appareil ?",
  question: 'Changeriez-vous de téléphone pour un meilleur capteur photo ?',
};

describe('findForeignScript — le cas réel du mini-test', () => {
  it('rejette le body corrompu relevé dans le feed', () => {
    const finding = findForeignScript(CORRUPTED_BODY);
    expect(finding).not.toBeNull();
    expect(finding?.script).toBe('chinois (idéogrammes Han)');
  });

  it('désigne le premier idéogramme, juste après la phrase coupée', () => {
    const finding = findForeignScript(CORRUPTED_BODY);
    expect(finding?.character).toBe('设');
    // La phrase française s'arrête sur « changement d' » : la faute commence là.
    expect(CORRUPTED_BODY.slice(0, finding?.index)).toMatch(/changement d'$/);
  });

  it('rapporte la faute dans « body » quand elle est dans le body', () => {
    const finding = findForeignScriptInDraft({ ...CLEAN_DRAFT, body: CORRUPTED_BODY });
    expect(finding?.field).toBe('body');
  });

  it('rend un message de rejet qui dit le champ, l’écriture et le contexte', () => {
    const finding = findForeignScriptInDraft({ ...CLEAN_DRAFT, body: CORRUPTED_BODY });
    const message = describeForeignScript(finding!);
    expect(message).toContain('body');
    expect(message).toContain('chinois');
    expect(message).toContain("changement d'");
    // Le nombre de lettres fautives, pas seulement « il y en a ».
    expect(message).toMatch(/\d+ lettres/);
  });
});

describe('findForeignScriptInDraft — les faux rejets à ne pas commettre', () => {
  it('accepte du français tech truffé de mots anglais', () => {
    expect(
      isLatinScript({
        ...CLEAN_DRAFT,
        body: 'Le nouveau flagship Snapdragon X2 Elite offre un display OLED taillé pour le gaming.',
      }),
    ).toBe(true);
  });

  it('accepte les noms de produits et de marques', () => {
    expect(
      isLatinScript({
        title: 'Galaxy Book6 Edge et Tensor G6 : ce que Gemini change',
        body: 'Le Galaxy Book6 Edge embarque un Tensor G6, et Gemini y tourne en local.',
        question: 'Le Tensor G6 vous suffirait-il au quotidien ?',
      }),
    ).toBe(true);
  });

  it('accepte les accents, ligatures et ponctuation française', () => {
    expect(
      isLatinScript({
        title: 'Réparabilité : où en est-on vraiment ?',
        body:
          'Le cœur du problème reste l’écran — pièce la plus chère, à 249 € en moyenne. ' +
          '« Ça coûte le prix d’un téléphone d’occasion », résume l’étude, à 30 % du neuf.',
        question: 'Avez-vous déjà renoncé à une réparation à cause du prix ?',
      }),
    ).toBe(true);
  });

  it('accepte un emoji : un symbole n’est pas une lettre', () => {
    // Le contrôle porte sur `\p{L}`. Un emoji est un `\p{So}` — il n'est même
    // pas examiné. C'est ce qui rend toute tolérance chiffrée inutile.
    expect(isLatinScript({ ...CLEAN_DRAFT, body: 'Un très bon rapport qualité-prix 👍 pour ce modèle.' })).toBe(true);
  });

  it('accepte les flèches, exposants et symboles techniques', () => {
    expect(
      isLatinScript({
        ...CLEAN_DRAFT,
        body: 'La charge passe de 0 → 50 % en 12 min, sur une surface de 6 cm² à 42 °C ±2.',
      }),
    ).toBe(true);
  });

  it('accepte la notation micro et ohm, nommées en exception', () => {
    // μ (U+03BC), Ω (U+03A9) et Ω (U+2126) sont de la notation, pas de la langue.
    expect(isLatinScript({ ...CLEAN_DRAFT, body: 'Un capteur de 1,4 μm et une résistance de 8 Ω (soit 8 Ω).' })).toBe(
      true,
    );
  });
});

describe('findForeignScript — les écritures non latines', () => {
  it('rejette un texte entièrement en chinois', () => {
    expect(findForeignScript('这是一个关于智能手机的讨论话题。')).not.toBeNull();
  });

  it('rejette un français qui bascule sur une séquence chinoise', () => {
    const finding = findForeignScript('Le téléphone est annoncé pour 2027 请尝试再次输入 selon le constructeur.');
    expect(finding).not.toBeNull();
    expect(finding?.run).toBe('请尝试再次输入');
  });

  it('rejette le cyrillique, l’arabe, le japonais et le coréen', () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['Le modèle привет est annoncé.', 'cyrillique'],
      ['Le modèle مرحبا est annoncé.', 'arabe'],
      ['Le modèle こんにちは est annoncé.', 'japonais (kana)'],
      ['Le modèle 안녕하세요 est annoncé.', 'coréen (hangul)'],
    ];
    for (const [text, script] of cases) {
      expect(findForeignScript(text)?.script, text).toBe(script);
    }
  });

  it('rejette une écriture qu’il ne sait pas nommer, sous étiquette générique', () => {
    // La décision ne consulte AUCUNE liste d'écritures : ce qui n'est pas
    // nommable est rejeté quand même. C'est tout l'intérêt de la liste blanche.
    const finding = findForeignScript('Le modèle ԱԲԳ est annoncé.'); // arménien
    expect(finding).not.toBeNull();
    expect(finding?.script).toBe('écriture non latine');
  });

  it('rejette un idéogramme hors du plan multilingue de base', () => {
    // U+2000B tient sur DEUX unités UTF-16 : une itération par unité de code
    // ne verrait que des demi-caractères, que `\p{L}` ne reconnaît pas.
    const finding = findForeignScript('Un caractère rare : \u{2000B} ici.');
    expect(finding).not.toBeNull();
    expect(finding?.character).toBe('\u{2000B}');
    expect(finding?.count).toBe(1);
  });

  it('accepte un texte propre, quel que soit le champ', () => {
    expect(findForeignScript('Un texte parfaitement latin.')).toBeNull();
    expect(findForeignScript('')).toBeNull();
  });
});

describe('findForeignScriptInDraft — les trois champs visibles', () => {
  it('contrôle aussi le title', () => {
    expect(findForeignScriptInDraft({ ...CLEAN_DRAFT, title: 'Un titre 已停止 corrompu' })?.field).toBe('title');
  });

  it('contrôle aussi la question', () => {
    expect(findForeignScriptInDraft({ ...CLEAN_DRAFT, question: 'Et vous, 您的问题 ?' })?.field).toBe('question');
  });

  it('signale le premier champ fautif dans l’ordre de lecture', () => {
    const finding = findForeignScriptInDraft({
      title: 'Titre 已停止',
      body: CORRUPTED_BODY,
      question: 'Question 您的问题 ?',
    });
    expect(finding?.field).toBe('title');
  });

  it('laisse passer un draft entièrement propre', () => {
    expect(findForeignScriptInDraft(CLEAN_DRAFT)).toBeNull();
  });
});

describe('le garde-fou est déterministe', () => {
  it('rend exactement le même verdict à chaque appel', () => {
    // Les motifs d'étiquetage sont sans drapeau `g` : pas de `lastIndex` qui
    // traîne d'un appel à l'autre. Un garde-fou qui alterne ne garde rien.
    const first = findForeignScript(CORRUPTED_BODY);
    for (let i = 0; i < 5; i += 1) {
      expect(findForeignScript(CORRUPTED_BODY)).toEqual(first);
      expect(isLatinScript(CLEAN_DRAFT)).toBe(true);
    }
  });

  it('ne dépend ni de l’ordre des textes contrôlés, ni d’un état partagé', () => {
    expect(isLatinScript(CLEAN_DRAFT)).toBe(true);
    expect(isLatinScript({ ...CLEAN_DRAFT, body: CORRUPTED_BODY })).toBe(false);
    expect(isLatinScript(CLEAN_DRAFT)).toBe(true);
  });
});
