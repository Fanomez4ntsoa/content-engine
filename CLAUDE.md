# CLAUDE.md — Content Engine

> Document de référence pour tout assistant IA intervenant sur ce dépôt.
> Contexte **figé** : règles permanentes, frontière, pièges. Pour l'état vivant du projet
> (lot en cours, dettes, prochaine étape), lire `SESSION.md`.
> Pour l'interface avec la plateforme, lire `docs/CONTRACT.md` — **il prévaut sur ce fichier**.

---

## 0. Comportement attendu de l'assistant

> Le projet est construit par lots : **un tuyau prouvé d'abord, l'intelligence ensuite.** C'est la méthode qui a produit le Gateway, elle s'applique ici à l'identique.

1. **Ne pas supposer en silence.** Consigne ambiguë → nommer ce qui est flou et demander. Ne jamais choisir une interprétation sans le dire.
2. **Code minimal.** Pas d'abstraction spéculative pour des besoins futurs (collecteurs, pipeline, files d'attente) tant que le lot ne les demande pas. Ce dépôt est jeune : chaque fichier doit se justifier aujourd'hui.
3. **Le contrat prévaut sur la consigne.** En cas d'écart entre une demande et `docs/CONTRACT.md`, signaler l'écart avant d'implémenter. Le contrat est la source de vérité de l'interface, il est figé en v1. L'attribution de source (§8) en est une **révision rétro-compatible**, pas une nouvelle version : même endpoint.
4. **Le réel prévaut sur le contrat.** Si le code du Gateway contredit sa propre doc, croire le code, et le dire.
5. **Rien de destructif sans accord.** Écriture en base Laravel, suppression de posts, bascule du kill switch : demander d'abord.

---

## A. Vue d'ensemble

- **Rôle** : worker Node.js/TypeScript qui dépose du contenu sur « La Plateforme du Portable » via l'Automation Gateway.
- **Totalement indépendant** du projet Laravel. Dépôts séparés, cycles de vie séparés.
- **Ce qu'il ne fait JAMAIS** : accéder à MySQL, utiliser SSH, utiliser un ORM, lire le code Laravel à l'exécution. Il ne connaît que l'API HTTPS signée.
- **Stack** : Node LTS (≥ 20.11, développé sous 22.14), TypeScript strict, ESM. `fetch` et `crypto` natifs.
- **Dépendance de production** : `zod` seulement.
- **Dev** : `tsx` (exécution TS), `vitest` (tests).

Le découpage en lots et l'avancement vivent dans `SESSION.md` — ne pas les dupliquer ici.
Règle permanente en revanche : **un lot ne contient que ce qu'il annonce.** Le Lot 1 est le tuyau,
sans IA ni collecte ; n'y ajouter ni RSS ni LLM parce que « ça servira au Lot 2 ».

---

## B. Structure

```
src/
  signature.ts          HMAC-SHA256 — crypto natif, zéro dépendance
  idempotency.ts        UUID v5 dérivé du contenu
  contract.ts           types + schémas zod du contrat v1
  config.ts             lecture de .env (API native Node, pas de dotenv)
  gateway-client.ts     depositPost() / health()
  demo.ts               CE-Lot 1 — démonstration bout en bout
  sources/              CE-Lot 2 — collecte
    feeds.ts            config/feeds.json, validée
    rss-collector.ts    RSS 2.0 et Atom derrière une même forme
    source-item.ts      normalisation, hash de déduplication
    store.ts            SQLite (better-sqlite3), UNIQUE sur hash
    collect.ts          orchestration d'un tour
  collect.ts            CE-Lot 2 — collecte réelle
  generation/           CE-Lot 3 — génération
    draft.ts            LlmDraftSchema / DraftSchema / parsing strict
    persona.ts          PersonaProfile + le profil lpdp-actu
    prompt.ts           chargement et rendu du template
    ollama-client.ts    fetch natif → POST /api/generate
    verbatim.ts         garde-fou anti-reprise littérale
    language.ts         Correctif 1 — garde-fou de langue (alphabet latin exigé)
    generator.ts        SourceItem + Persona → draft, ou rejet
  generate.ts           CE-Lot 3 — génération réelle
  editorial/            CE-Lot 4a — tri éditorial
    persona.ts          Persona + schéma zod, chargé de config/personas.json
    scoring.ts          normalisation du texte, match, fraîcheur, score
    assign.ts           option A : une persona gagne l'article, ou il est écarté
    topic.ts            Correctif 2 — déduplication par sujet (mots-clés du titre)
    scope.ts            Correctif 3 — périmètre : écarte les ordinateurs portables
  score.ts              CE-Lot 4a — tri réel des articles collectés
  pipeline/             CE-Lot 4b — assemblage
    settings.ts         plafond, budget de tentatives, licence déclarée
    profile.ts          Persona (4a) → PersonaProfile (Lot 3) — le point de jointure
    publication.ts      draft → corps publié + payload + clé d'idempotence
    run.ts              collecte → scoring → sélection → génération → assemblage
  pipeline.ts           CE-Lot 4b/4c — chaîne complète (dry-run par défaut, --send pour envoyer)
  delivery/             CE-Lot 4c — envoi
    deposit.ts          Publication → depositPost(), dispositions et arrêts
  illustration/         Visuel 3b — image d'illustration
    pexels.ts           client Pexels (fetch natif) — cherche, ne décide de rien
    illustrate.ts       mots-clés de la persona, puis repli générique
    brand.ts            Correctif 4 — filtre négatif de cohérence de marque
  scheduler/            CE-Lot 5 — couche temporelle
    settings.ts         config/scheduler.json : veille, seuil de rattrapage, plafond du jour
    state.ts            état persistant (dernier cycle + compteur du jour), écriture atomique
    cycle.ts            UN cycle = /health → pipeline → envoi
    loop.ts             rattrapage au démarrage + veille périodique, verrou anti-chevauchement
  schedule.ts           CE-Lot 5 — le scheduler réel (plan par défaut, --send pour la boucle)
  schedule-demo.ts      CE-Lot 5 — démonstration à temps simulé, sans réseau ni LLM
  language-demo.ts      Correctif 1 — le garde-fou de langue sur le cas réel, sans rien contacter
  topic-demo.ts         Correctif 2 — la dédup par sujet sur le cas réel, sans rien contacter
  scope-demo.ts         Correctif 3 — le périmètre sur le cas réel + la vraie base, sans rien contacter
  brand-demo.ts         Correctif 4 — l'avant/après de la cohérence de marque sur la vraie base
prompts/draft-fr.md     le template de génération (voir D.7)
config/feeds.json       la liste des flux
config/personas.json    les personas éditoriales
config/scoring.json     poids, fraîcheur, seuil, vocabulaire du domaine, marqueurs hors périmètre
config/pipeline.json    plafond de génération, budget de tentatives, licence déclarée
config/scheduler.json   cadence de veille, seuil de rattrapage, plafond quotidien
config/topics.json      seuil de recouvrement et mots vides de la dédup par sujet
config/brands.json      Correctif 4 — la table des marques, lue des DEUX côtés
                        (les mots-clés d'image vivent dans config/personas.json)
tests/                  vitest, aucun réseau ni LLM requis
docs/CONTRACT.md        copie du contrat v1 (voir G)
SESSION.md              état vivant du projet

```

---

## C. Protocoles obligatoires

1. **Branche de travail** : vérifier `git branch --show-current` avant toute modification. Ne jamais travailler sur `main`. Ne jamais pousser sans feu vert explicite. **Ne jamais commiter sans feu vert non plus**, et montrer le message avant de graver. Et ne pas réécrire l'historique pour corriger une imprécision de message : un commit décrit ce qu'on croyait AU MOMENT de graver, pas une vérité intemporelle — c'est le document d'état (`SESSION.md`) qui fait foi, et on l'y corrige. Plusieurs branches d'ici ont un amont : un amendement force un rebase en cascade pour un bénéfice cosmétique.
2. **Le corps brut, sérialisé UNE SEULE FOIS.** `const rawBody = JSON.stringify(payload)` — cette même chaîne sert à signer, à dériver la clé d'idempotence, et à constituer le corps HTTP. Passer un objet à `fetch` le re-sérialiserait : ordre des clés, espaces, échappement Unicode → octets différents de ceux signés → **401**. Le Gateway vérifie sur `$request->getContent()`, avant tout parsing.
3. **Timestamp en secondes**, jamais en millisecondes : `Math.floor(Date.now() / 1000)`. Fenêtre anti-rejeu de 300 s côté Gateway — une horloge non synchronisée donne des 401 intermittents.
4. **`Idempotency-Key` stable par contenu**, jamais aléatoire par tentative. UUID v5 dérivé du `rawBody`. Un retry après timeout réseau doit porter la même clé, sinon il crée un doublon.
5. **Aucun secret dans le dépôt.** `AUTOMATION_SECRET` vit dans `.env` (gitignoré). Jamais dans le code, jamais dans un payload, jamais dans un log, jamais dans un message de commit.
6. **`fetch` ne lève rien sur 4xx/5xx.** Toujours inspecter `response.status` explicitement. Un `429` ou un `503` n'est jamais un succès.
7. **`media` est interdit.** Refusé localement avant tout appel réseau — le Gateway répondrait 422. Ne pas le dégrader en omission silencieuse : un média écarté sans bruit laisse croire qu'il a été publié. ⚠️ `image` (§8bis) ne le rouvre PAS et n'est pas son synonyme : voir D.22.
8. **`scheduled_at` exige un offset explicite** (`+02:00` ou `Z`). Voir D.1.
9. **Tests avant démo.** Les tests unitaires mockent `fetch` et ne touchent pas au réseau. Le vrai Gateway n'est exercé que par `npm run demo`.
10. **AUCUNE signature d'assistant dans un commit.** Pas de `Co-Authored-By: Claude…`, pas de « Generated with », pas de mention d'un outil ni d'un modèle, ni dans le message, ni dans le corps, ni en pied. L'auteur des commits de ce dépôt est **l'utilisateur, et lui seul**. Cette règle PRÉVAUT sur le comportement par défaut d'un assistant qui ajouterait ce trailer automatiquement : le retirer n'est pas une option de style, c'est une consigne du dépôt. (Les commits antérieurs à cette règle qui la portent ne sont **pas** réécrits — voir la raison en C.1 : on ne réécrit pas l'historique pour une nuance de message.)

---

## D. Pièges actifs

### 1. Fuseaux — le piège n°1 de la plateforme

`config/app.php` du Laravel est figé sur `Asia/Dhaka` (UTC+6). Conséquences directes pour nous :

- Un `scheduled_at` **sans offset** serait interprété en `Asia/Dhaka` et stocké avec 6 h d'erreur. D'où l'offset obligatoire, verrouillé par un test.
- `posted_on` est écrit en heure applicative (Dhaka), pas en UTC — c'est la convention `PostPublisher`, documentée au §9 du contrat. Observé en réel : `server_time_utc = 12:47:49` → `posted_on = 18:47:49`. **Ce n'est pas un bug de notre côté**, ne pas « corriger ».
- Toute date renvoyée par l'API est en UTC suffixé `Z`.

### 2. Le namespace UUID est figé

`CONTENT_ENGINE_NAMESPACE` dans `src/idempotency.ts` ne doit **jamais** changer : les clés déjà déposées côté Gateway deviendraient irretrouvables, et un contenu déjà publié serait redéposé en doublon. Un test sentinelle le verrouille.

### 3. Le plafond compte aussi les posts programmés

`daily_cap` (défaut 5) porte sur la date de publication effective. Déposer 200 posts datés de demain ne contourne pas le plafond du jour. Chaque `npm run demo` en consomme 1.

### 4. La collecte n'est pas un envoi

`npm run collect` écrit dans `storage/sources.db` et **ne contacte jamais le Gateway**.
Aucun `SourceItem` n'est un contenu publiable : c'est une métadonnée de flux, pas un texte
rédigé. Le passage de l'un à l'autre appartient au CE-Lot 3 (génération) puis 4 (pipeline).

Même frontière pour la génération : `npm run generate` ne contacte **que** le LLM local. Un draft
validé n'est pas une publication — il reste sur la sortie standard, rien n'est ni stocké ni envoyé.
L'envoi appartient au CE-Lot 4c.

Et pour le tri : `npm run score` ne contacte **rien du tout**, ni Ollama ni le Gateway, et n'écrit
pas une ligne en base. Un article attribué à une persona n'est qu'un candidat — la génération
appartient au CE-Lot 4b.

`npm run pipeline` (CE-Lot 4b) va jusqu'au bout de la chaîne — collecte, tri, génération,
assemblage du corps publiable et de la clé d'idempotence — et **s'arrête là**. Le module
`src/pipeline/` n'importe pas `gateway-client.ts`, et un draft assemblé n'est pas un post :
c'est un payload prêt, non signé, non envoyé. L'envoi (CE-Lot 4c) vit dans `src/delivery/`,
hors de `src/pipeline/`, et n'est atteint qu'avec `--send`.

Même sens de la sécurité pour le scheduler : `npm run schedule` **n'exécute rien**, il annonce
seulement quand le prochain cycle partirait. La boucle exige `--send`, comme le pipeline et pour
une raison plus forte encore — un scheduler lancé par mégarde ne dépose pas un post, il en dépose
toute la journée. Et `npm run schedule:demo` ne contacte rien du tout : horloge et cycle simulés.

### 5. `excerpt` n'est pas l'article

Les flux FR servent l'article ENTIER dans `content:encoded`. On ne conserve que la
description, tronquée à 500 caractères. Ne pas « enrichir » l'extrait en allant chercher la
page : le lot interdit tout scraping. (Le contrat §8 faisait alors porter l'attribution sur le
`body` publié ; depuis sa révision elle voyage en champ structuré — voir D.21. L'interdiction
de scraper, elle, est inchangée.)

### 6. La déduplication porte sur l'URL, pas sur le texte

`hash = SHA-256(url_normalisée)`. Un éditeur qui corrige un titre ou réécrit un chapô
republie le MÊME article : hasher le texte en referait un item neuf à chaque retouche.
Corollaire : deux URL distinctes vers un article syndiqué ne sont pas détectées — limite
assumée. Elle a effectivement gêné, mais pas sous cette forme : ce sont deux articles
DIFFÉRENTS sur le même produit qui sont sortis coup sur coup. Voir D.19, qui ajoute un
second filtre au lieu d'élargir celui-ci — reconnaître un article republié et reconnaître
un sujet déjà traité ne sont pas la même mesure.

### 7. Le prompt est de la donnée, pas du code

`prompts/draft-fr.md` est un fichier, pas une chaîne dans un `.ts`. C'est là que se joue la
qualité de la génération : l'itérer doit être un geste d'édition de texte, relisible dans un
`git diff`. Même raisonnement que `config/feeds.json`.

Corollaire mesuré : **une cible de longueur dans le prompt fabrique de l'invention.** Demander
~900 caractères sur un extrait de 128 force le modèle à broder pour remplir. `BODY_MAX_LENGTH`
est présenté comme un PLAFOND, sans longueur à atteindre — ne pas réintroduire d'objectif chiffré.

### 8. Ce que le modèle ne sait pas faire sur lui-même se fait en code

Deux fois le même diagnostic, deux fois la même conclusion :

- **`confidence` est une constante.** Le modèle rend `0.8` quel que soit l'article — y compris
  sur un extrait de 90 caractères hors sujet, où le prompt lui demande explicitement moins de 0,3.
  Inexploitable comme signal de filtrage. Un LLM est structurellement mauvais à s'auto-évaluer.
- **La consigne « pas plus de cinq mots consécutifs » n'est pas respectée** — jusqu'à 14 mots
  recopiés d'affilée en réel. Un 7B ne compte pas les mots. D'où `verbatim.ts`, déterministe.

Ne pas « améliorer le prompt » pour régler ces deux points : c'est la mauvaise couche.

### 9. Interdire un mot en le nommant le rend disponible

Le prompt a porté « ni *selon {source_name}*, ni *d'après {source_name}* ». Résultat : le modèle
a écrit « L'article de Frandroid examine… ». Le nom du média a donc été **retiré du prompt** — il
n'y figure plus du tout, et un test le verrouille. Ce qu'un modèle n'a jamais lu, il ne peut pas
l'écrire. Ne pas le réintroduire « pour donner du contexte » : il n'en a aucun usage légitime,
l'attribution du contrat §8 n'étant jamais issue du modèle. (Depuis la révision §8 elle n'est
même plus composée : `source.publisher` et `source.url` partent tels quels du `SourceItem` —
voir D.21.)

### 10. Le kill switch est un fail-safe, pas une panne

`automation_enabled: false` → tout `POST` répond **503**. C'est le comportement voulu. `GET /health` reste servi (il rapporte l'état, il ne le subit pas) : l'interroger avant de générer évite de dépenser du temps de LLM pour rien.

### 11. Le hors-sujet se règle par le domaine, pas persona par persona

Écarter le bruit persona par persona, avec une liste d'exclusions chacune, ne passe pas à
l'échelle : « réparation » et « batterie » appartiennent aussi à l'automobile, « haut de gamme »
à Volvo, « IA » aux data centers. Chaque flux généraliste apporte une nouvelle famille de bruit,
et la liste grossit sans fin.

Ce qui marche tient en une ligne de configuration commune : **la plateforme parle de téléphones.**
`domain_terms` dans `config/scoring.json` — un article qui ne nomme aucun téléphone n'est le sujet
de personne, et son score est nul pour TOUTES les personas. Mesuré sur les 71 vrais articles :
58 écartés par cette seule règle, sans un seul faux négatif à la relecture.

Corollaire : ne pas y mettre de marque généraliste. `samsung` ferait entrer les téléviseurs,
`google` les enceintes et les rachats d'entreprises, `apple` les Mac mini. Les marques
autorisées sont celles qui ne vendent que des téléphones.

### 12. Le score du modèle ne remplace pas le score en code

Rappel de D.8 appliqué au CE-Lot 4a : la pertinence d'un article est calculée **avant** toute
génération, en code déterministe, à partir des centres d'intérêt de la persona et de
`published_at`. Le `confidence` rendu par le LLM ne participe à aucune décision.

Corollaire de conception : un article n'est pas pertinent dans l'absolu, il l'est **pour une
persona**. Ne pas réintroduire un score unique par article — il ne saurait pas dire que
« Fairphone » est excellent pour la persona réparation et sans intérêt pour la persona haut
de gamme.

### 13. Les mots-clés de scoring ne sont pas des sujets de rédaction

`Persona.interests` sert à MESURER : termes normalisés, sans accents, parfois tronqués
(« reparabilite », « ecran casse », « seconde vie »). Les passer au prompt comme « sujets de
prédilection » reviendrait à demander au modèle de les recaser dans son texte — on fabriquerait
du bourrage de mots-clés à partir d'un instrument de mesure.

Ce que le modèle reçoit, c'est `editorial_identity`, écrite pour être lue par un humain.
`toPersonaProfile()` ne transmet aucun `interests`, et un test le verrouille.

### 14. Le plafond de génération est un maximum, jamais un objectif

Face à un rejet du garde-fou anti-copie, deux règles s'opposent : remplir les cinq places, ou
tenir la répartition entre personas. **L'équité passe avant le remplissage.** Une persona qui
n'a plus de candidat perd sa place — la journée compte un post de moins, et aucune autre
persona ne déborde son `max_per_persona`.

Publier quatre posts au lieu de cinq ne coûte qu'un post, une fois. Laisser une persona
déborder chaque fois qu'une autre trébuche installe une dérive **cumulative** : au bout d'une
semaine, un seul compte a écrit le feed, et c'est précisément ce que les personas éditoriales
existent pour éviter. Le volume a un filet — la validation humaine sur `/admin/automation`.
La diversité éditoriale n'en a aucun.

Corollaire : ne pas « optimiser » le taux de remplissage du pipeline. Une place non pourvue
n'est pas une perte à corriger, c'est le résultat attendu.

### 15. Le scheduler n'est pas un cron — la machine s'éteint la nuit

Le modèle « collecte nocturne à 02:00 » suppose un serveur allumé 24/7. Ce n'est **pas** cette
machine : PC de bureau allumé vers 6h30-7h, éteint vers 21h. Un créneau fixe nocturne ne se
déclencherait jamais, et un `cron` système n'a rien à réveiller.

D'où le couple **rattrapage / veille** :

- au démarrage, si plus de `startup_catchup_hours` se sont écoulées depuis le dernier cycle, on
  rattrape **immédiatement**. L'écart mesuré vaut la durée de l'extinction : le déclenchement
  s'aligne donc sur l'heure RÉELLE d'allumage, 6h30 comme 9h ;
- ensuite, un cycle toutes les `veille_interval_hours`, tant que le process tourne.

Deux corollaires à ne pas défaire :

1. **Le seuil de rattrapage (N) doit rester supérieur à l'intervalle de veille (M)**, et le
   « sinon » du rattrapage compte depuis MAINTENANT, pas depuis `last_run_at`. Sinon N devient un
   synonyme de M, et fermer puis rouvrir le terminal relance une génération complète à chaque fois.
   Un `refine` zod le verrouille.
2. **L'arrêt est naturel** : le PC s'éteint, le process meurt avec lui. Pas de daemon, pas de
   process fantôme. Le lendemain, `last_run_at` persisté reprend le fil. Ne pas « améliorer » cela
   en service système : ce serait rendre invisible et non arrêtable ce qui doit rester sous les yeux.

Aucune logique de fuseau **pour décider quand tourner** : la fraîcheur travaille déjà en UTC sur
`published_at`, et le fuseau local ne change que l'heure d'exécution, pas quels articles sont
retenus. Une seule exception, et elle n'est pas de la logique locale mais un réglage copié de
l'autre côté du contrat : la frontière du jour du plafond — voir D.17.

### 16. Le plafond du moteur ne remplace pas celui du Gateway — il lui évite du travail

Deux plafonds coexistent, et ils ne mesurent pas la même chose :

- **celui du Gateway** (`daily_cap`, contrat §7) fait foi. Il compte des posts déposés, y compris
  les programmés (D.3) et ceux d'une autre exécution. Il répond `429`. Sa frontière de jour est
  celle de `cap_timezone` — voir D.17.
- **celui du moteur** (`daily_post_cap`) est un budget local, tenu sur la journée entière et non
  par cycle. Il n'existe que pour ne pas dépenser du GPU sur des drafts qui se feraient refuser :
  la génération est payée AVANT la réponse HTTP.

Trois règles qui en découlent :

1. **Le plafond effectif d'un cycle est le plus bas des deux**, `remaining_today` de `/health`
   compris — et `/health` est interrogé AVANT toute génération, puisqu'il n'est soumis ni au kill
   switch ni au plafond (D.10).
2. **Seuls les `201` décrémentent le compteur.** Un `200 duplicate:true` n'a rien écrit côté
   Laravel ; le compter fermerait la journée sur un post fantôme.
3. **Un `429` reçu ferme la journée côté moteur** (`gateway_closed`), et les cycles suivants sont
   sautés sans appeler `/health` ni Ollama. S'acharner ne collectionnerait que des refus
   identiques. Un `503` (kill switch), lui, ne ferme rien : il peut rouvrir dans l'heure.

Corollaire : le compteur enregistre ce qui a RÉELLEMENT été déposé, jamais une valeur rognée au
plafond. Sous-compter rouvrirait la journée sur des places déjà prises.

### 17. Les deux plafonds doivent être d'accord sur QUAND un jour commence

Trois fuseaux circulent dans ce projet, et il est très facile de prendre le mauvais :

| Fuseau | Ce qu'il gouverne | Ce qu'il NE gouverne PAS |
|---|---|---|
| `Etc/UTC` | le fuseau serveur en prod, `published_at`, la fraîcheur du scoring | **pas** la frontière du plafond |
| `Asia/Dhaka` | `config('app.timezone')` du Laravel, donc l'écriture de `posted_on` (D.1) | **pas** la frontière du plafond — le contrat §7 l'interdit explicitement |
| `Europe/Paris` | **la frontière du jour civil du plafond**, des DEUX côtés | rien d'autre |

Côté Laravel, `AutomationQuota::dayWindow()` rend l'instant dans
`config('automation.cap_timezone')` (défaut `Europe/Paris`, env `AUTOMATION_CAP_TIMEZONE`), prend
son `startOfDay()` **local**, puis reconvertit en UTC. C'est le fuseau de l'**audience** : une
frontière calculée en `Asia/Dhaka` ferait basculer le compteur à 19 h heure de Paris.

Le moteur porte donc `cap_timezone` dans `config/scheduler.json`, et il doit rester
**rigoureusement identique** à celui du Laravel — même exigence que pour `AUTOMATION_SECRET`. Un
test sentinelle le verrouille, et le champ n'a **aucune valeur par défaut** : un défaut silencieux
est précisément ce qui laisserait la dérive s'installer.

Ce qu'un désaccord coûte, et pourquoi il est difficile à voir : en été, minuit à Paris vaut 22:00
UTC la veille. Un compteur en jour UTC basculerait **2 h après** celui du Gateway (1 h en hiver).
Pendant cette fenêtre, le Gateway accorde des places que le moteur refuse de remplir. La dérive ne
produit **ni erreur, ni 429** — seulement des posts qui n'ont pas été écrits.

Deux corollaires :

- **Utiliser `Intl`, jamais un décalage codé en dur.** Un jour de changement d'heure dure 23 ou
  25 h. C'est exactement pour cela que le Laravel écrit `addDay()` et non `addHours(24)`.
- **Le sens de l'écart est toujours le même** (Paris bascule avant UTC), donc le moteur ne peut que
  se sous-servir, jamais se sur-servir. Ce n'est pas une raison de le laisser : c'est un bug
  silencieux, et le seul qui protège encore est le `429`.

### 18. Un texte structurellement valide peut n'être plus du français

Mesuré en réel pendant le mini-test : ~8 posts sur deux jours, **un** post arrivé dans le feed
avec une phrase coupée net et un message d'erreur interne du modèle, en chinois, soudé derrière
(« …motiver un changement d'设备已停止响应，请尝试… »). Intermittent, pas systématique — un hoquet
du 7B. Un seul suffit à salir le feed.

Il est passé partout, et c'était logique : zod voit une chaîne non vide de bonne longueur, et
`verbatim.ts` mesure la reprise de la SOURCE — du chinois n'est copié d'aucun extrait français,
son score de reprise est **nul**. Aucun des deux ne regardait la langue.

D'où `language.ts`, troisième application de D.8 : **une liste blanche d'écritures**, jamais une
liste noire. Énumérer ce qu'on refuse (CJK, cyrillique, arabe) est la même impasse que les
exclusions persona par persona de D.11 — il resterait l'arménien, le géorgien, le tamoul, et la
prochaine famille qu'un modèle exhumera. La règle positive tient en une ligne : **on écrit en
alphabet latin.** Toute lettre qui n'est ni latine, ni `Common`, ni `Inherited` fait tomber le draft.

Trois corollaires à ne pas défaire :

1. **Le contrôle porte sur les LETTRES (`\p{L}`), pas sur les caractères.** C'est ce qui épargne
   le français tech sans une seule exception à écrire : « flagship », « display », « Snapdragon X2
   Elite » sont en alphabet latin. Et un emoji, une flèche, un exposant, l'euro sont des SYMBOLES —
   ils ne sont même pas examinés. La tolérance qu'on serait tenté d'accorder « pour un emoji » n'a
   donc pas d'objet.
2. **Zéro tolérance chiffrée**, moins trois lettres nommées (`μ`, `Ω`, `Ω` — de la notation, pas de
   la langue). Un `≤ 2` serait une constante que rien ne mesure, alors que `MAX_VERBATIM_RUN` est
   calé sur des mesures réelles et le dit. Une exception nommée se relit dans un `git diff`.
3. **La langue se contrôle AVANT la reprise littérale.** Sur un texte corrompu, la mesure de
   reprise est dénuée de sens : elle annoncerait « reprise : 0 » sur le draft le plus abîmé du lot.

Ce qui n'est PAS attrapé, et c'est assumé : une corruption restée en alphabet latin. La détection
de phrases méta (« as an AI », « veuillez réessayer ») a été **écartée délibérément** — c'est la
liste noire qu'on vient d'éviter, aucune de ces phrases n'a jamais été observée ici, et « veuillez
réessayer » est une suite de mots ordinaires sur un feed qui parle de pannes et de SAV. On
échangerait un faux négatif jamais constaté contre des faux positifs plausibles. Si une corruption
latine est un jour observée, elle devient une mesure, et on écrit le code que cette mesure justifie.

Enfin, le contrôle ne touche **que** les champs visibles (`title`, `body`, `question`). Pas
`source_url` : elle est estampillée depuis le SourceItem, donc lue sur un vrai flux — c'est la
seule donnée du draft dont la provenance soit sûre, et un IDN y serait légitime.

### 19. Deux articles différents sur le même produit sont un doublon pour le lecteur

Mesuré en réel pendant le mini-test : deux posts sortis le même jour sous Chloé, tous deux
sur le Pixel 11 Pro — « Google Pixel 11 Pro XL : plus abouti et plus cher… » et « Google
Pixel 11 Pro intégré à notre comparatif de 257 smartphones ». Deux URL, deux articles, un
seul sujet. Le feed y lit une redite.

Rien ne pouvait l'attraper, et chaque couche avait raison de son côté : la déduplication du
CE-Lot 2 porte sur l'URL (D.6) et voit bien deux articles distincts ; le round-robin du 4b
équilibre les **personas**, pas les sujets ; le scoring note un article **pour une persona**
(D.12), jamais par rapport aux autres candidats. D'où `editorial/topic.ts`, un filtre placé
**entre le scoring et la génération** — après, parce que l'arbitrage a besoin du score ;
avant, parce qu'un candidat écarté ne doit coûter aucun appel au LLM.

Quatre décisions, et elles se tiennent :

1. **« Même sujet » se mesure sur les mots-clés du TITRE**, jamais de l'extrait : c'est le
   titre qui nomme le produit, l'extrait cite trois concurrents en passant. Le critère est un
   **nombre absolu** de mots-clés communs — 3 —, pas une proportion. Jaccard et le
   recouvrement donnent tous deux au contre-exemple un score PLUS HAUT qu'au vrai doublon
   (0,50 contre 0,36 ; 0,67 contre 0,57), parce qu'ils récompensent les titres courts. Le
   compte absolu les sépare franchement : 4 contre 2. Et il se lit en une phrase — 2 mots
   communs, c'est marque + gamme, donc une FAMILLE (« Google Pixel » couvre un téléphone et
   une montre) ; 3, c'est marque + gamme + modèle, donc un produit.
2. **La fenêtre est la journée civile, et c'est celle du plafond.** Pas une seconde règle de
   date à tenir d'accord avec la première : la mémoire du filtre est un champ du registre du
   jour du scheduler (`published_titles`), que `rollDay()` remet à neuf sur la frontière
   `cap_timezone` (D.17). Le lendemain, le sujet est libre — l'actualité évolue.
3. **Le mieux scoré garde le sujet, l'autre est écarté**, sans réattribution à une autre
   persona : il ne s'agit pas de trouver une autre plume pour le même téléphone. Un sujet
   **déjà publié**, lui, n'est plus négociable — aucun score ne le déloge.
4. **La place perdue n'est reprise par personne.** Même arbitrage qu'en D.14, et pour la même
   raison : quatre posts variés valent mieux que cinq dont deux sur le même produit.

Le vocabulaire est en configuration (`config/topics.json`), et les mots vides y sont **la
grammaire d'un titre de presse, pas une liste de sujets indésirables** — la distinction de
D.11 et D.18. Trois familles fermées : les mots grammaticaux ; le vocabulaire de rubrique
(« test », « avis », « comparatif », « prix »), qui décrit la forme et non le sujet — sans
lui, deux Galaxy différents partagent cinq mots et passent pour le même ; et les mots que
TOUS nos articles peuvent porter (« smartphone », « mobile »), qui ne distinguent rien
puisque `domain_terms` garantit déjà qu'on parle de téléphones.

Deux corollaires à ne pas défaire :

- **Le sens de l'erreur est choisi.** Un faux « même sujet » écarte définitivement du bon
  contenu ; un doublon manqué coûte un post redondant, une fois. On penche donc vers le faux
  négatif — d'où le recouvrement franc plutôt qu'un air de famille, et d'où « plus » rangé
  parmi les mots vides (l'adverbe est bien plus fréquent dans nos flux que le qualificatif
  d'un « Galaxy S26 Plus »).
- **Seuls les `201` entrent au registre.** Même règle que le compteur de D.16 : un
  `200 duplicate:true` n'a rien mis dans le feed, et l'inscrire ferait garder un sujet au nom
  d'un post que le cycle n'a pas publié.

Ce qui n'est PAS attrapé, et c'est assumé : deux articles sur le même produit dont aucun
titre ne le nomme de la même façon (« Le successeur du 10 Pro se montre » face à « Google
Pixel 11 Pro : les specs »). Il faudrait une base de connaissance produit, ou un LLM — et le
second est précisément ce que D.8 interdit à cette couche.

### 20. Le domaine dit de quoi on parle ; il ne dit pas que l'objet est un téléphone

Mesuré pendant le mini-test : un article sur le **Samsung Galaxy Book6 Edge** — un ordinateur
portable — a été attribué à Chloé et a produit un post. Repassage de la base : sur les
14 candidats retenus, **deux étaient des ordinateurs** (le Galaxy Book et un Surface Laptop),
tous deux chez la même persona.

Le scoring avait raison sur ses propres termes. `domain_terms` exige qu'un article nomme un
téléphone (D.11) ; le titre disait « Samsung **Galaxy** Book6 Edge ». Et un article de portable
partage presque tout le vocabulaire d'un article de téléphone : OLED, Snapdragon, performances,
autonomie, pouces. **Aucune pondération ne pouvait les séparer — c'est le sujet qui diffère,
pas le champ lexical.** D'où `editorial/scope.ts`, qui s'AJOUTE au garde-fou de domaine sans le
remplacer, et son motif de rejet propre, `off_scope` : un Galaxy Book est bien *dans* le
domaine, c'est son objet qui est hors périmètre. Les confondre ferait lire « ne parle pas de
téléphone » sur un article qui en parle beaucoup.

**Ce que la mesure a réfuté, et c'est le cœur du correctif.** L'idée naturelle est de se fier à
la POSITION du marqueur — dans le titre c'est le sujet, dans l'extrait c'est une mention. Les
données la contredisent dans les deux sens :

- le titre du cas réel ne porte **aucun** mot générique d'ordinateur ; « PC portable » n'est que
  dans l'extrait. Une règle du titre l'aurait manqué ;
- les articles à protéger, eux, le portent **en plein titre** : « Le téléphone qui veut
  remplacer votre ordinateur portable », « DeX : transformez votre Galaxy en ordinateur
  portable ». Une règle du titre les écarterait.

La règle qui tient sur les données se dit en une phrase : **on retire du texte le morceau qui
désigne l'ordinateur, puis on regarde s'il reste un téléphone dans la phrase.** L'ancre est
`domain_terms` lui-même — la question est déjà celle de D.11, une seconde liste divergerait de
la première au premier constructeur ajouté.

Trois corollaires à ne pas défaire :

1. **Le retrait n'est pas un détail d'implémentation.** « Galaxy Book » CONTIENT « galaxy », qui
   est un mot du domaine : sans retirer d'abord la gamme nommée, le cas réel se sauve tout seul
   avec le mot même qui le désigne. Vérifié — retirer « galaxy book » de la liste, et l'article
   du mini-test repasse. Un test sentinelle le verrouille.
2. **« portable » seul n'est PAS un marqueur, et ne doit jamais le devenir.** En français c'est
   un téléphone — la base porte « conserver un ancien téléphone portable ». Seules les locutions
   complètes comptent : « ordinateur portable », « pc portable ».
3. **« tablette » non plus.** Trop proche du mobile (même OS, mêmes usages), et le mot apparaît
   dans des articles téléphone légitimes — la base en porte un : « ce chargeur alimente un
   ordinateur portable, un smartphone et une tablette ». Mesuré en outre : la seule tablette de
   la base n'a jamais passé le seuil. L'exclure ne gagnerait rien de constaté contre un risque
   réel.

Le sens de l'erreur est choisi, et c'est le même qu'en D.19 : **en cas de doute, on garde.**
Écarter un vrai smartphone est une perte sèche que personne ne verra ; laisser passer un
ordinateur coûte un post que la validation humaine recale. L'ancre est donc volontairement
facile à déclencher — un portable qui parle aussi de 5G passe. Mesure de contrôle sur les
311 articles de la base : la règle en désigne **6**, tous des ordinateurs, aucun faux positif.

### 21. L'attribution de source : deux changements atomiques, et un pré-requis muet

Depuis le Visuel Lot 1b, l'attribution ne voyage plus dans le corps du post : elle part en
champ structuré (`source.publisher` + `source.url`) et la plateforme la rend en lien cliquable
« Source : Frandroid » sous le post.

**L'endpoint ne change pas.** `source` était déjà au contrat §4.1, déjà optionnel, déjà envoyé
depuis le CE-Lot 4b. Côté Gateway, seul son TRAITEMENT change — validé et persisté au lieu
d'être journalisé. C'est une révision rétro-compatible, pas une version : le contrat n'a aucun
mécanisme pour signaler une version (ni en-tête, ni champ), seul le préfixe d'URL en tient
lieu, et le changer pour un champ préexistant ne ferait que faire diverger deux configurations.

Deux changements de notre côté, **atomiques** :

1. `source.{publisher,url}` est envoyé dans le payload (inchangé depuis le CE-Lot 4b) ;
2. `composeBody()` ne colle plus la ligne « Source : … — url » en fin de corps.

| Ce qui manque | Conséquence |
|---|---|
| 2 sans 1 | Contenu repris **sans aucune source** — le pire, juridiquement |
| 1 sans 2 | Attribution affichée **deux fois** : le texte du corps + le lien |

**⚠️ Et un troisième piège, que rien ne peut détecter à l'exécution.** Déposer sur un Gateway
qui n'a pas encore la révision : il répond **201** et jette `source`. Comme le corps ne porte
plus l'attribution, le post paraît sans la moindre source — sans erreur, sans journal, sans
rien. Et `/health` ne sert à rien ici : `contract_version` vaut `v1` avant comme après la
révision, les deux serveurs sont **indiscernables par l'API**.

C'est le prix d'une révision rétro-compatible, et il se paie à l'ORDRE DE DÉPLOIEMENT :
**Laravel d'abord, ce moteur ensuite** (contrat §8.4). Ne pas chercher à automatiser cette
vérification par un appel à `/health` — il n'y a rien à y lire.

Corollaire pour le prompt : la règle n°4 (« n'écris ni lien ni attribution ») vaut **plus**
qu'avant, pas moins. Ce que le modèle écrirait ferait désormais doublon avec un lien rendu par
la plateforme, pas avec une ligne de texte. Ne pas la relâcher.

Et ne pas réintroduire `attribution_format` en configuration : `.strict()` sur
`PipelineConfigSchema` le refuse volontairement. Un format resté en place laisserait croire
qu'une attribution est encore composée quelque part, alors que plus aucun code ne la lit.


### 22. L'illustration : `image` n'est pas `media`, et un `201` ne prouve rien

Depuis le Visuel Lot 3b, chaque post retenu part avec une illustration optionnelle —
`image.{url,photographer}` — que le Gateway TÉLÉCHARGE, ré-héberge sur son propre stockage et
affiche créditée « Photo : X / Pexels ». L'URL Pexels n'est jamais servie au public.

**1. `image` ne rouvre pas `media`, et confondre les deux serait grave.** `media` reste
interdit (contrat §10), et ce n'est pas une subtilité de nommage : les deux champs répondent
à deux risques distincts. `media` était la porte des images de PRESSE — reproduire
l'illustration d'un éditeur dont on cite l'article, c'est-à-dire de la contrefaçon, et c'est
ce risque-là qui l'a fait fermer. `image` n'admet qu'une banque libre de droits, liste blanche
serveur à l'appui, et impose l'attribution. Les fusionner rouvrirait `media` en douce, sans
que personne ait décidé d'assumer ce qu'il coûtait.

**Corollaire, et c'est la règle absolue du lot : JAMAIS l'image de l'article source.** Le
`SourceItem` n'en porte d'ailleurs aucune, et il ne faut pas l'y ajouter — l'URL envoyée sort
toujours d'une recherche par mots-clés génériques. `ImageSchema` l'exige sur
`images.pexels.com`, hôte comparé À L'IDENTIQUE (`new URL().hostname`, jamais un `startsWith`
ni un suffixe `*.pexels.com` : `https://images.pexels.com@evil.tld` a pour hôte réel
`evil.tld`).

**2. Un `201` NE PROUVE PAS que l'image a été retenue.** Le Gateway crée le post même quand le
téléchargement échoue — CDN muet, hôte refusé, taille dépassée, contenu invalide — et la
réponse ne porte volontairement aucun champ d'image (contrat §8bis.3). Ne pas chercher à
« vérifier » l'image dans la réponse : il n'y a rien à y lire, exactement comme `/health` ne
dit rien de la révision (D.21). Ce qui fait foi, c'est `automation.image.stored` /
`automation.image.rejected` dans les journaux Laravel, et l'écran de validation humaine.

**3. Rien n'est jamais bloqué faute de photo.** Panne réseau, quota épuisé, clé absente, zéro
résultat : le payload part sans `image`, et il est valide. Le client Pexels LÈVE (il n'a pas à
savoir que l'illustration est facultative), `findIllustration()` transforme, et le pipeline
assemble sans image. Ne pas inverser cet arbitrage : perdre une publication éditoriale parce
qu'une banque d'images a hoqueté serait un mauvais échange — le texte est le contenu, l'image
un ornement.

**4. Les mots-clés d'image sont en ANGLAIS, et c'est une mesure.** Comparé sur l'API réelle le
2026-08-26 : « smartphone repair » → 8000 résultats, les 8 premiers sur des téléphones ;
« réparation téléphone » → 1507 résultats, et un panorama des toits de Nice en tête. Pexels
indexe ses légendes en anglais ; une requête française passe par une traduction approximative
et un fonds cinq fois plus petit. Le contenu du post reste évidemment en français.

Et — même leçon qu'en D.11 et D.20 — **chaque mot-clé doit nommer l'objet.** Mesuré le même
jour : « repair shop » seul rend un GARAGE AUTOMOBILE, « technology » seul des tablettes. Ce
n'est pas le thème qui ancre la recherche, c'est le mot « smartphone » ou « phone ».

**5. `image_keywords` et `interests` ne se confondent jamais.** C'est D.13 appliqué dans
l'autre sens : `interests` sert à MESURER (« reparabilite », « ecran casse » — normalisés,
sans accents, parfois tronqués) et ne décrit aucune photo ; `image_keywords` sert à CHERCHER
une image et n'est pas un sujet de rédaction. `toPersonaProfile()` ne transmet ni l'un ni
l'autre au modèle, et un test le verrouille.

**6. La photo est choisie D'APRÈS L'ARTICLE, jamais tirée au sort.** Sans variation, les cinq
posts d'une journée porteraient la même image par persona : on aurait cassé la monotonie du
texte pour installer celle de l'image. Avec un tirage aléatoire, rejouer une exécution sur le
même article changerait de photo pour rien. Ce n'est pas ce qui fait tenir la clé
d'idempotence — le draft varie déjà à température 0,4 — mais une seconde source de variation
gratuite n'apporterait rien.

**7. La recherche vient APRÈS la génération.** Un draft sur deux se fait rejeter (reprise
littérale, écriture non latine) : chercher la photo d'abord dépenserait du quota Pexels pour un
texte qui ne partira pas. Même raisonnement qu'en D.16 pour le GPU, à l'échelle près.

Enfin, **le même pré-requis muet qu'en D.21, en moins grave.** `contract_version` vaut `v1`
avant comme après §8bis : un Gateway antérieur jette `image` et répond 201. Le post paraît sans
illustration, sans erreur, sans journal. C'est bénin — aucun contenu n'est perdu, contrairement
à la source — mais cela se paie au même endroit : **Laravel d'abord, ce moteur ensuite.**

### 23. On ne cherche pas la bonne marque — on écarte les mauvaises

Mesuré : les images étaient choisies par mot-clé générique de persona, et ces
mots-clés ramènent des téléphones de marque IDENTIFIABLE. Sur l'API réelle,
« premium smartphone » rend **8 photos sur 15** dont les métadonnées nomment une
marque (iPhone 12 Pro, Galaxy S22). Un article sur le Pixel 11 pouvait donc
s'illustrer d'un iPhone. Repassage des 17 candidats d'une journée réelle :
**4 auraient reçu une marque incohérente.**

**Ce que la mesure a réfuté, et c'est le cœur du correctif.** L'idée naturelle
est de chercher LA BONNE marque — la photo du produit dont parle l'article.
C'est impossible sur Pexels, et pas faute de savoir formuler la requête :

- **le numéro de modèle n'est pas honoré.** « Google Pixel 11 », « Google
  Pixel 42 » et « Google Pixel 999 » rendent les mêmes trois photos de tête. Le
  4ᵉ résultat de « Pixel 11 » est un téléphone quelconque affichant le logo
  **Android 11** — le nombre a accroché une version d'OS ;
- **le fonds produit n'existe pas.** Sur 80 résultats par marque : **1** photo
  nommant un modèle de Pixel, 3 un Galaxy, 2 un iPhone, **0** un Fairphone ;
- **donc le repli « génération précédente » n'a pas d'objet** : il n'y a rien
  vers quoi se replier. Et l'unique photo de Pixel sortant en tête de CHAQUE
  requête Pixel, s'en servir installerait la monotonie que D.22.6 écarte.

D'où le sens du filtre, et il est **négatif** : on écarte les photos qui nomment
une marque absente du titre. C'est ce que le stock permet — **646 photos
anonymes sur 799** résultats mesurés, et jamais moins de 10 survivantes sur les
15 d'une page. Cinquième application de D.8 : aucun LLM ne juge une marque.

Cinq décisions, et elles se tiennent :

1. **La marque se lit dans le SLUG, et accessoirement dans l'alt.** Mesuré sur
   496 photos : « iphone » apparaît **48 fois dans le slug contre 2 dans l'alt**,
   « samsung » 14 contre 3. Le slug est le titre d'origine du contributeur, l'alt
   une description générée qui évite les noms de marques. Ne lire que l'alt
   manquerait presque tout.
2. **Le nom du PHOTOGRAPHE n'est jamais lu.** Trois faux positifs réels dans le
   corpus : « Nothing Ahead », « Google DeepMind », « Bullet Honore ». Ce sont
   des gens.
3. **UNE table pour les deux côtés** (`config/brands.json`) : le même « pixel »
   reconnaît la marque d'un titre français et celle d'un slug anglais. Deux
   listes divergeraient au premier constructeur ajouté — c'est D.11. Et
   `domain_terms` ne peut pas servir ici : il répond à « cet article parle-t-il
   de téléphones ? », pas « de quelle marque ? », et porte « android », « 5g »,
   « forfait ».
4. **Le TITRE seul, jamais l'extrait.** Re-mesuré sur les 444 articles : lire
   l'extrait ajoute des marques à 8 d'entre eux, et le cas qui tranche est « Le
   test du smartphone Google Pixel 11 Pro a rejoint notre comparatif » — titre →
   `google`, titre + extrait → `google, oppo`. Lire l'extrait ferait AUTORISER
   une photo d'Oppo sur un article Pixel. Même décision qu'en D.19, même raison.
5. **Le sens de l'erreur est INVERSE de D.19 et D.20, et c'est délibéré.** Là-bas
   on garde en cas de doute, parce qu'écarter un bon article est une perte sèche.
   Ici on écarte : le stock anonyme est tel qu'une photo de trop ne coûte rien,
   alors qu'une marque concurrente est le défaut qu'on corrige. C'est pourquoi
   « apple » figure dans la table malgré le fruit.

**Trois choses volontairement absentes de la table, chacune mesurée.**
« android » : c'est un SYSTÈME, 19 photos anonymes du corpus le portent dans leur
slug et l'inscrire les écarterait toutes. « note » et « mi » : zéro occurrence, et
des mots trop courants. « moto » seul : en français c'est un **deux-roues**, et
nos titres sont français — seules « motorola » et « moto g » comptent.

**Le repli ne coûte aucune ligne, et c'est voulu.** Une page vidée par le filtre
est traitée comme une page vide : la seconde requête — le repli générique du
Visuel 3b — sert d'élargissement. Si elle ne donne rien non plus, **pas
d'image**. JAMAIS une marque concurrente faute de mieux : ce serait publier
exactement ce que le correctif retire, et un post sans photo est explicitement
valide (§8bis.3).

**⚠️ Ce correctif NE ROUVRE PAS le piège « objet » de D.20**, et c'est
structurel, pas une précaution. Un article sur la Pixel Watch nomme bien
`google` ; le filtre en tire la seule conséquence qu'il sache tirer — écarter
Apple et Samsung — et **la requête reste le mot-clé de la persona, inchangée**.
Le filtre ne sait qu'ÔTER : il n'ajoute aucune recherche, donc il ne peut pas
aller chercher un téléphone pour une montre. Un test le verrouille.

Ce qui n'est PAS attrapé, et c'est assumé : une photo de marque que ses
métadonnées ne nomment pas. Le Pixel 9 en tête de « Google Pixel » est reconnu
parce que son slug le dit ; un iPhone photographié sans être nommé passe pour
anonyme. Il faudrait reconnaître un produit sur une image — c'est-à-dire
précisément ce que D.8 interdit à cette couche.

---

## E. Commandes

```bash
npm install
npm test            # vitest, aucun réseau
npm run typecheck   # tsc --noEmit
npm run demo        # CE-Lot 1 : démonstration réelle contre le Gateway
npm run collect     # CE-Lot 2 : collecte réelle des flux vers storage/sources.db
npm run generate    # CE-Lot 3 : génération réelle d'un draft (exige Ollama, PAS le Gateway)
npm run score       # CE-Lot 4a : tri des articles par persona (ni Ollama, ni Gateway)
npm run pipeline    # CE-Lot 4b : chaîne complète en DRY-RUN (exige Ollama, PAS le Gateway)
npm run schedule       # CE-Lot 5 : PLAN — dit quand le prochain cycle partirait, puis sort
npm run schedule -- --send   # CE-Lot 5 : la boucle réelle, jusqu'à Ctrl+C (exige Ollama ET le Gateway)
npm run schedule:demo  # CE-Lot 5 : une journée entière à temps simulé (ni réseau, ni LLM, ni disque)
npm run language:demo  # Correctif 1 : le garde-fou de langue sur le cas réel (fonction pure, ne contacte rien)
npm run topic:demo     # Correctif 2 : la dédup par sujet sur le cas réel (fonction pure, ne contacte rien)
npm run scope:demo     # Correctif 3 : le périmètre, cas réels + repassage de la vraie base (lecture seule)
npm run brand:demo     # Correctif 4 : cohérence de marque, avant/après sur la vraie base (lit Pexels, n'écrit rien)
```

`npm run generate` accepte un sélecteur : `-- <uuid>` pour un SourceItem précis, `-- 3` pour le
3e plus récent. Sans argument, le plus récent.

`npm run score` accepte `-- 20` (les 20 plus récents) et `-- --details` (le détail des termes
trouvés). Il ne lit que la base et les deux fichiers de configuration, n'écrit rien.

`npm run pipeline` cherche une illustration Pexels pour chaque draft retenu si `PEXELS_API_KEY`
est renseignée, et l'annonce sinon. Il accepte `-- --no-collect` (partir du stock en base, aucun réseau) et
`-- --json` (afficher le payload assemblé). Il collecte par défaut : sans cela, il trierait un
stock que la fraîcheur a déjà condamné. `-- --send` déclenche l'envoi réel (CE-Lot 4c).

`npm run schedule -- --send` reste **au premier plan** : on le lance à la main le matin, on le
laisse dans un terminal, `Ctrl+C` l'arrête après le cycle en cours. Pas de service système.

---

## F. Variables d'environnement

Voir `.env.example`. `.env` est gitignoré.

| Variable | Rôle |
|---|---|
| `GATEWAY_URL` | Base du Gateway, préfixe de version inclus. Local : `http://127.0.0.1:8000/automation/v1` |
| `AUTOMATION_SECRET` | **Strictement identique** à celui du `.env` Laravel, sinon 401 |
| `AUTOMATION_AGENT_SLUG` | `lpdp-actu`, whitelisté dans `config/automation.php` du Laravel, sinon 403 |
| `GATEWAY_TIMEOUT_MS` | Optionnel, défaut `10000` |
| `OLLAMA_MODEL` | **Requis** pour `npm run generate`. Tag inclus. Sans défaut : un nom de modèle par défaut serait un nom codé en dur qui ne dit pas son nom |
| `OLLAMA_URL` | Optionnel, défaut `http://127.0.0.1:11434` |
| `OLLAMA_TIMEOUT_MS` | Optionnel, défaut `120000`. Large et assumé : ~10-25 s par draft sur GTX 1080 Ti, plus le chargement du modèle en VRAM au tout premier appel |
| `OLLAMA_NUM_CTX` | Optionnel, défaut `4096`. Pèse directement sur la VRAM |
| `OLLAMA_TEMPERATURE` | Optionnel, défaut `0.4`. **Pas 0** : à 0 le modèle est déterministe, et la retentative unique du générateur rendrait mot pour mot la même sortie invalide |
| `PEXELS_API_KEY` | **Optionnelle** — sans elle, les posts partent sans illustration (contrat §8bis.3), et le pipeline l'annonce au démarrage. Seul chargeur du dépôt qui rende `null` plutôt que de lever |
| `PEXELS_URL` | Optionnel, défaut `https://api.pexels.com` |
| `PEXELS_TIMEOUT_MS` | Optionnel, défaut `8000`. Court et assumé, à l'inverse d'Ollama : une photo est un ornement, pas une raison de faire attendre le pipeline |
| `PEXELS_PER_PAGE` | Optionnel, défaut `15`. Photos parmi lesquelles une seule est retenue |

Les variables `OLLAMA_*`, `PEXELS_*` et celles du Gateway sont **indépendantes** :
`loadOllamaConfig()` n'exige aucun secret HMAC, parce que la génération ne contacte pas le
Gateway, et `loadPexelsConfig()` n'exige rien du tout.

---

## G. Le contrat et sa copie

`docs/CONTRACT.md` est une **copie byte-identique** de `docs/automation-api-contract.md` du projet
Laravel, au commit `3a4c53a4` (blob `89db0dfe`). Ce dépôt étant indépendant, il embarque sa source
de vérité d'interface plutôt que de dépendre d'un chemin local.

**Ne pas l'éditer ici.** Toute évolution part du projet Laravel, puis se re-copie. Vérifier une dérive :

```bash
diff docs/CONTRACT.md ../laplateforme-du-portable/docs/automation-api-contract.md
```

Une copie périmée est un piège actif : la version `fd759742` affirmait que `posted_on` était stocké
en UTC, ce que la démo du 2026-08-18 a démenti (voir D.1). Re-copier après chaque évolution du
contrat, ne pas se fier à une copie de mémoire.

Le contrat est **figé en v1**. Toute rupture donnera un `/automation/v2` sans toucher à celui-ci. L'attribution de source (§8) et l'illustration (§8bis) sont des **révisions** de la v1, pas des ruptures : même endpoint, `contract_version` inchangé (voir D.21 et D.22).

---

## H. Prérequis côté Laravel pour la démo

Le Content Engine ne peut rien prouver seul. Avant `npm run demo` :

0. Laravel à jour du **Visuel Lot 1a** (branche `feat/post-source`) et sa migration jouée
   (`php artisan migrate`). ⚠️ Rien ne le vérifie à l'exécution : un Gateway antérieur
   répond 201 en jetant `source` (voir D.21). C'est un pré-requis à contrôler à la main.
0 bis. Pour une démo AVEC illustration : Laravel à jour du **Visuel Lot 3a**
   (branche `feat/post-image`), sa migration jouée, et un stockage média fonctionnel en
   local. Même angle mort qu'au point 0 (voir D.22), conséquence moindre : sans la
   révision, le post paraît simplement sans photo.
1. `php artisan serve` lancé (le Gateway répond sur `:8000`).
2. `AUTOMATION_SECRET` identique des deux côtés.
3. `lpdp-actu` whitelisté dans `config/automation.php` (pointe vers `user_id 56` en local).
4. Kill switch ouvert : `UPDATE settings SET description = '1' WHERE type = 'automation_enabled';`
   Aucun cache à vider — `automation_enabled()` lit la table à chaque appel.
5. Après la démo : refermer le kill switch (`'0'`) pour rendre le local au défaut fail-safe.

Les posts déposés arrivent en `pending_review`, invisibles du feed, et attendent une validation humaine sur `/admin/automation`.
