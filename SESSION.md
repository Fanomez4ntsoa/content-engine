# Content Engine — SESSION.md

> État vivant du projet. Mis à jour à la fin de chaque lot.
> Pour le contexte figé (règles, frontière), voir `CLAUDE.md`.

## Situation générale

Le Content Engine est la partie « moteur IA » du projet. La partie « plateforme »
(l'Automation Gateway, côté Laravel) est **développée et testée**, mais **pas
encore déployée en prod** (choix assumé : on déploie tout ensemble quand le
moteur est prêt). Les deux communiquent via le contrat `docs/CONTRACT.md`.

Branche de travail actuelle : `fix/image-brand-coherence` (partie de `feat/pexels-image`).

## Lots du Content Engine

| Lot | Description | État |
|---|---|---|
| CE-Lot 1 | Client Gateway minimal (signer + envoyer, sans IA) | ✅ d9bb731 |
| CE-Lot 2 | Collecte des sources (RSS → normalisation → dédup) | ✅ 95e2a26 |
| CE-Lot 3 | LLM local Ollama (génération de drafts, JSON validé) | ✅ 07f781a |
| CE-Lot 4 | Pipeline éditorial (collecte → filtre → génère → envoie) | ✅ 4a·4b·4c (4c : 716e252) |
| CE-Lot 5 | Scheduling (rattrapage au démarrage + veille) | 🔄 9bcef55 — commité, **boucle `--send` jamais lancée** |
| Correctif 1 | Garde-fou de langue (alphabet latin exigé sur les champs visibles) | 🔄 9eda468 + a68efc5 — actif en réel, défaut jamais reproduit |
| Correctif 2 | Déduplication par sujet (pas deux posts sur le même produit dans la journée) | ✅ f868f7a — commité |
| Correctif 3 | Périmètre : écarte les ordinateurs portables (on reste sur le mobile) | ✅ f5509b7 — commité |
| Visuel 1b | Source en champ structuré, retirée du body | ✅ 5c85980 — **prouvé en réel le 2026-08-25** |
| Visuel 3b | Illustration Pexels par persona (URL + photographe) | ✅ 28e28aa — **prouvé en réel le 2026-08-26** (posts 47-51) |
| Correctif 4 | Cohérence de marque de l'illustration (filtre négatif) | ✅ b2b0c7b — commité, né du constat de la démo 3b |

⚠️ Le lot 5 a corrigé l'intitulé du lot : **pas** de collecte nocturne à 02:00. La machine est un
PC de bureau éteint la nuit — voir `CLAUDE.md` D.15.

## CE-Lot 1 — client Gateway (fait)

Client Gateway minimal, **prouvé bout-en-bout** contre le Gateway local :
- `201` (post_id=30) → rejeu `200 duplicate:true` (même post_id) → `/health 200`.
- Signature HMAC sur corps brut correcte du premier coup (aucun 401).
- Idempotency-Key = UUID v5 dérivé du contenu (stable par contenu).
- `fetch` natif, distingue les codes (503/429 jamais maquillés en succès).
- 50 tests verts, `tsc --noEmit` propre, `npm audit` 0 vulnérabilité.
- Outils : tsx (dev), vitest 4, zod (seule dépendance de prod).

## État du local laissé (mis à jour 2026-08-25)

| Élément | État |
|---|---|
| Kill switch | **refermé** (`settings.description = '0'`) — défaut fail-safe rétabli après la démo 1b |
| `php artisan serve` | **laissé tournant** sur `:8000` — à couper à la main si besoin |
| Laravel | `feat/post-source`, arbre propre, HEAD `190730b8` (la source est une RÉVISION de la v1) |
| Posts de démo | **post_id 42 à 46**, `pending_review` — à traiter sur `/admin/automation`. 42 = `npm run demo` (user 56), 43-46 = pipeline réel sous les 3 personas |
| Plafond du jour | **5/5 consommé le 2026-08-25** — `remaining_today = 0`, rien d'autre ne partira aujourd'hui |
| `.env` du Content Engine | présent, gitignoré, `chmod 600` — contient une copie du secret Laravel |
| Ollama | **installé DANS WSL** (pas celui de Windows), service actif sur `127.0.0.1:11434` |
| Modèle LLM | `qwen2.5:7b-instruct-q5_K_M` **en place** (`ollama pull` fait, 5,07 Gio) — 5564 MiB de VRAM sur 11264 |
| `storage/sources.db` | **381 SourceItem**, aucun `published_at` nul — recollecté le 2026-08-25 |

Repères locaux : `lpdp-actu` → `user_id 56`, `daily_cap = 5`, `contract_version = v1`,
`cap_timezone = Europe/Paris` des deux côtés.

⚠️ Le compteur du scheduler (`storage/scheduler-state.json`) n'a **pas** été incrémenté par ces
5 dépôts : `npm run pipeline -- --send` ne tient pas le registre, seul `npm run schedule -- --send`
le fait. Un scheduler lancé aujourd'hui se croirait donc à 0/5 alors que le Gateway est à 5/5 — il
générerait pour se faire refuser en 429. Attendre demain, ou lancer le scheduler en connaissance
de cause.

## Vérifié dans le code du Gateway, pas seulement dans sa doc

- La signature d'un `GET /health` porte sur un **corps vide** (`$request->getContent()` → `""`).
  Le contrat ne le précisait pas ; confirmé en réel par un `/health` à 200.
- Signature comparée en minuscules (`strtolower`) — notre hex minuscule passe.
- `Idempotency-Key` absente → **400** ; au-delà de 100 caractères → **422**.
- `privacy` accepte `public | friends | private` ; `link.type` accepte `product | prestation`.
- `link.id` n'a **aucune contrainte FK** : un id inexistant est accepté silencieusement et rendra
  `linked_item: null`. La validité est à notre charge.
- `/health` n'est soumis ni au kill switch ni au plafond — il rapporte l'état, il ne le subit pas.

## CE-Lot 2 — collecte (fait)

Collecte RSS/Atom → `SourceItem` → SQLite, **prouvée sur les vrais flux** le 2026-08-18.

Flux retenus (vérifiés en réel, tous HTTP 200) :

| Flux | URL | Format |
|---|---|---|
| Frandroid | `https://www.frandroid.com/feed` | RSS 2.0, 15 entrées |
| Numerama | `https://www.numerama.com/feed/` | RSS 2.0, 15 entrées |
| Les Numériques | `https://www.lesnumeriques.com/rss.xml` | **Atom**, 40 entrées |

`01net` et `Journal du Geek` répondent aussi (30 entrées chacun) : gardés dans
`config/feeds.json` avec `enabled: false`, prêts à activer sans chercher l'URL.

Deux exécutions consécutives :

```
1er tour : 70 lus · 70 nouveaux ·  0 doublons · 0 écarté · 0 échec
2e  tour : 70 lus ·  1 nouveau  · 69 doublons · 0 écarté · 0 échec
```

Le `+1` du second tour n'est pas une fuite de la déduplication : c'est un article
réellement apparu dans le flux des Numériques entre les deux passages (~1 min
d'écart). Base finale : 71 items, 71 hash distincts, 71 id distincts.

Choix d'outils, dans la lignée du CE-Lot 1 :

| Choix | Raison |
|---|---|
| `better-sqlite3` et non `node:sqlite` | `node:sqlite` fonctionne sur Node 22.14 mais reste marqué expérimental (« might change at any time ») et émet un `ExperimentalWarning` à chaque exécution. Un worker qui tournera en cron (CE-Lot 5) ne doit pas reposer sur une API qui peut bouger en version mineure. Isolé dans `store.ts` : la bascule vers le natif, quand il sera stable, tient dans un fichier. |
| `rss-parser` | Normalise RSS 2.0 **et** Atom derrière la même forme — indispensable ici, les deux formats sont dans nos flux. Parser le XML à la main ferait buter sur `<link>texte</link>` vs `<link href="…"/>`. |
| `entities` déclarée explicitement | Elle était déjà là en transitive de `rss-parser`. Le décodage d'entités HTML n'est pas une table qu'on écrit à la main : un extrait truffé de `&agrave;` finirait dans le prompt du CE-Lot 3. |

Méthode de hash : `SHA-256(url normalisée)` — voir `CLAUDE.md` D.6 pour le
raisonnement et la limite assumée (articles syndiqués sous deux URL).


## Dernier lot fait — CE-Lot 3 (génération LLM)

`SourceItem + PersonaProfile → draft JSON validé`, **prouvé sur le vrai Ollama** le
2026-08-19. Aucun contact avec le Gateway : la génération est autonome.

### L'environnement, tel qu'il a fallu le monter

Ollama était installé côté **Windows** et écoutait sur son propre `127.0.0.1` :
injoignable depuis WSL2 en mode NAT. Résolu en installant Ollama **dans WSL**
(`curl -fsSL https://ollama.com/install.sh | sh`), et non en exposant celui de
Windows : un worker qui tournera en cron (CE-Lot 5) ne doit dépendre ni d'une
variable d'environnement Windows, ni d'une règle de pare-feu, ni de l'IP de
passerelle NAT — qui change à chaque redémarrage de WSL.

| | |
|---|---|
| Modèle | `qwen2.5:7b-instruct-q5_K_M` — 5,07 Gio de téléchargement |
| VRAM mesurée | **5564 MiB / 11264** (`ollama ps` : 100 % GPU, contexte 4096) |
| Première génération | 16,6 s (chargement du modèle en VRAM inclus) |
| Générations suivantes | **3,2 à 5,6 s** |

Qwen 2.5 plutôt que Mistral 7B ou Llama 3.1 8B : le plus discipliné des trois en
sortie structurée, et son GQA agressif (4 têtes KV) donne un cache de ~56 Kio par
token de contexte, deux fois moins que Llama 3.1 8B.

### Les choix qui ont tenu

| Choix | Raison |
|---|---|
| `fetch` natif, pas la lib `ollama` | La surface utile tient en un `POST /api/generate`. Même idiome que le CE-Lot 1, zéro dépendance de production ajoutée. |
| `format` = le **JSON Schema**, pas `format: "json"` | Ollama en fait une grammaire : le modèle devient incapable d'omettre un champ ou d'entourer sa réponse de prose. Sur ~25 générations réelles, **aucun JSON malformé**. |
| Le schéma en deux écritures (zod + littéral) | La grammaire ne sait contraindre ni « body non vide » ni « confidence dans [0,1] ». Un test verrouille l'accord des deux — sans lui, elles dériveraient. |
| Parsing strict, aucun sauvetage | `Voici la publication : {…}` est rejeté, pas rattrapé à la regex. |
| Une seule retentative, plafond dur | Au-delà, ce n'est plus du bruit mais un problème systématique. |
| `source_url` estampillé, jamais produit par le modèle | Une URL hallucinée serait une attribution de source fausse — ce que le contrat §8 fait porter sur nous. |
| Rejet éditorial ≠ panne d'Ollama | Le premier rend un `outcome`, le second **lève**. Les confondre ferait passer une centaine d'items pour « filtrés » sans qu'aucun n'ait été tenté. |

### L'itération du prompt, et ce qu'elle a appris

Le premier jet produisait des drafts valides mais mauvais. Trois enseignements,
tous consignés en pièges dans `CLAUDE.md` (D.7 à D.9) :

1. **La cible de longueur fabriquait l'invention.** Demander ~900 caractères sur
   un extrait de 128 force le modèle à broder. Cible supprimée, `BODY_MAX_LENGTH`
   devenu un plafond : corps moyen **466 → 180 caractères**, et disparition de
   « une enquête récente a évalué », « les résultats seront révélés prochainement ».
2. **Interdire un mot en le nommant le rend disponible.** « ni *selon {source_name}* »
   a produit « L'article de Frandroid examine… ». Le nom du média a été retiré du
   prompt : il n'y figure plus du tout.
3. **Raccourcir rend extractif.** Correction n°1 a fait bondir la reprise littérale
   (jusqu'à 14 mots consécutifs recopiés). La consigne chiffrée « pas plus de cinq
   mots consécutifs » n'a **pas** été respectée — un 7B ne compte pas les mots.

### `verbatim.ts` — le garde-fou anti-reprise littérale

Plus longue suite de mots consécutifs commune à `title + excerpt` et au `body`,
évaluée à son nombre de **mots ordinaires** : noms propres et porteurs de chiffres
sont exclus du score, parce qu'il n'existe aucune façon de parler du « Xiaomi Smart
Air Purifier 4 Compact » sans l'écrire — 10 mots bruts, mais **2 mots ordinaires**.

Seuil `MAX_VERBATIM_RUN = 7`, calé sur six mesures réelles : reformulations
honnêtes à 2, 2, 5 ; recopies à 8, 9, 11. Le seuil se pose dans le creux, au plus
près des recopies. Échantillon petit — à recaler sur un corpus plus large.

Un dépassement lève un `DraftRejected('verbatim_copy')`, que la retentative
existante rattrape.

### Preuve réelle

- **6 articles** régénérés après itération : 6 drafts valides du premier coup,
  scores de reprise 6, 5, 3, 5, 2, 2 — tous sous le seuil.
- **10 articles** jamais générés, garde-fou actif : **5 drafts, 5 rejets**
  (reprises de 8 à 11 mots ordinaires).
- 189 tests verts, `tsc --noEmit` propre. Aucun test n'appelle Ollama.

## CE-Lot 4 — pipeline éditorial (fait : 4a·4b·4c)

Collecte → filtre → génère → envoie. Trois dettes du CE-Lot 3 l'attendent (voir
plus bas). Relire la section « Personas éditoriales » : c'est ici que plusieurs
profils sont réellement passés à `generateDraft()`.

Le lot est découpé en trois sous-étapes, chacune prouvée avant la suivante :

| Sous-étape | Contenu | État |
|---|---|---|
| 4a | Personas + scoring de pertinence par persona | ✅ 4c2fef5 |
| 4b | Assemblage : sélection → génération → attribution de source | ✅ ed26819 |
| 4c | Envoi réel bout-en-bout vers le Gateway | ✅ 716e252 |

### CE-Lot 4b — assemblage (fait)

Chaîne complète prouvée en dry-run sur la vraie base le 2026-08-19 : collecte →
scoring → sélection → génération Ollama → corps publiable + clé d'idempotence.
**Aucun envoi** : `src/pipeline/` n'importe ni `gateway-client.ts` ni
`signature.ts`, et un test le vérifie sur le code, pas sur une promesse.

```
collecte : 70 lus · 0 nouveau · 70 doublons · 0 échec
scoring  : 141 articles · 19 au-dessus du seuil
5 générations · 5 drafts · 0 rejet · 50,7 s
répartition : premium 2 · réparation 2 · futur 1
```

| Choix | Raison |
|---|---|
| Ordre d'essai en **tour de rôle**, pas par score global | Mesuré en réel : le score global nu donnait **4 publications sur 5 à la même persona** (premium 4 · futur 1 · réparation 0). Le tour de rôle sert le meilleur de chaque persona avant le 2e de n'importe laquelle — sans jamais publier un article devant un meilleur article de la MÊME persona. |
| **L'équité passe avant le remplissage** | Une place qu'une persona ne peut pourvoir reste vide. Voir `CLAUDE.md` D.14 : quatre posts au lieu de cinq coûtent un post une fois ; un débordement à chaque trébuchement installe une dérive de voix cumulative. Le volume a un filet humain, la diversité n'en a aucun. |
| Comblement d'un rejet **dans** la persona | C'est le tour de rôle qui ramène son candidat suivant, jamais un repêchage par une autre persona. |
| `interests` **non transmis** au modèle | Ce sont des clés de mesure normalisées (`reparabilite`, `ecran casse`). Les servir comme « sujets de prédilection » fabriquerait du bourrage de mots-clés à partir d'un instrument de mesure. Le prompt reçoit `editorial_identity`. Piège D.13. |
| `house_style_rules` en configuration | Les 4 lignes rouges communes (pas d'avis personnel, pas de conseil d'achat, rumeur annoncée comme telle) étaient codées en dur dans `LPDP_ACTU`. Elles finissent dans le prompt : c'est de la donnée (D.7), et le schéma les rend obligatoires. |
| Attribution composée **ici**, dans le `body` | Contrat §8 : `source` et `meta` ne sont que journalisés côté serveur. La mention lisible est la dernière ligne du corps publié. Le schéma refuse un format qui perdrait le nom ou l'URL. |
| `rawBody` conservé, sérialisé une fois | Un test vérifie que `buildPostPayload()` reproduira les mêmes octets au 4c — sinon le 4c signerait un corps différent de celui dont la clé dérive (401, ou doublon). |

Vérifié sur les extraits sources : **aucune invention** dans les drafts produits
(« tipster » → « informateur », « se serait dévoilé avant l'heure » repris tel
quel, rumeur présentée comme rumeur).

### Décisions prises pour le 4a (avant écriture du code)

- **Trois personas** de départ, transparentes, qui POSTENT seulement (aucune
  interaction entre elles — contrat §10) : haut de gamme / réparation-reconditionné /
  futur tech & IA. Trois jeunes Français, deux prénoms féminins et un masculin.
- **Le scoring se fait par persona, pas dans l'absolu.** Un article n'est pas
  « pertinent » en soi : il l'est *pour quelqu'un*. C'est ce qui remplace le
  `confidence` du modèle, jugé inexploitable (voir les dettes).
- **Option A — une persona gagne l'article.** Le meilleur score l'emporte :
  un article = une persona = un post au maximum. Sous un seuil minimal, l'article
  est écarté ; c'est ce qui filtre le bruit non-tech des flux généralistes
  (cinéma, sport, espace, automobile).
- **Scoring déterministe, en code, aucun LLM.** Ollama n'est pas appelé de ce
  sous-lot, et le Gateway n'est pas contacté : le 4a trie, il ne produit ni
  n'envoie rien.
- **Personas et seuils en configuration**, pas en dur dans la logique.
- Les champs `frequency`, `allowed_groups` et `behavior` de la structure Persona
  existent (la forme cible du doc personas §7) mais restent **inutilisés** ici :
  ils appartiennent au scheduling (CE-Lot 5) et aux interactions (hors périmètre).

## CE-Lot 5 — scheduling (commité 9bcef55, boucle `--send` JAMAIS lancée)

Le dernier lot du moteur. Il **n'invente aucun composant** : il enveloppe le pipeline du 4c dans
une couche temporelle. `src/scheduler/` n'importe ni Ollama, ni la base, ni le Gateway — le cycle
lui est injecté, ce qui rend toute la logique temporelle testable sans attendre trois heures.

### Le modèle retenu, et pourquoi pas un cron

La contrainte machine a décidé de la conception : PC de bureau (Windows/WSL) allumé ~6h30-7h,
éteint ~21h. **Un cron nocturne ne se déclencherait jamais.** D'où deux mécanismes :

| | |
|---|---|
| Rattrapage au démarrage | Plus de `startup_catchup_hours` (4 h) depuis le dernier cycle → cycle immédiat. L'écart mesuré vaut la durée de l'extinction : le déclenchement s'aligne sur l'heure RÉELLE d'allumage. |
| Veille périodique | Un cycle toutes les `veille_interval_hours` (3 h), tant que le process tourne. Compté depuis la FIN du cycle précédent. |
| Arrêt | Naturel : le PC s'éteint, le process meurt. Pas de daemon. `last_run_at` persisté reprend le fil le lendemain. |

Process **au premier plan**, lancé à la main le matin (`npm run schedule -- --send`), arrêtable
par `Ctrl+C`. Pas de service système : pour un test de 2-3 jours, ce qui doit rester sous les yeux
ne doit pas devenir invisible.

### Les choix qui ont tenu

| Choix | Raison |
|---|---|
| Boucle **séquentielle**, pas de `setInterval` | Le chevauchement n'est pas empêché par un verrou, il est impossible **par construction** : la boucle `await` le cycle, puis seulement recalcule l'échéance suivante depuis sa fin. Un `setInterval` arme le tir suivant sans savoir si le précédent est retombé. Le verrou `busy` reste, en ceinture par-dessus les bretelles, parce que `runOnce()` est public. |
| Cycle **appelé en process**, pas en sous-process | Le sous-process aurait isolé les pannes, mais ne rend qu'un code de sortie — or le plafond de la journée a besoin du NOMBRE de posts créés. Résilience obtenue autrement : `runOnce()` ne lève jamais. |
| Plafond tenu sur la **journée**, pas par cycle | 3 posts le matin + 2 à 13 h = 5, pas 10. Le reste de la journée est sauté sans dépenser une seconde de GPU. |
| `/health` **avant** toute génération | Il n'est soumis ni au kill switch ni au plafond (D.10) : il dit `remaining_today` quand tout le reste refuserait. Le plafond effectif est le plus bas des deux. |
| Seuls les `201` décrémentent | Un `200 duplicate:true` n'écrit rien côté Laravel — le compter fermerait la journée sur un post fantôme. |
| Un `429` **ferme la journée**, un `503` non | Le plafond du Gateway ne rouvrira pas avant demain ; le kill switch peut rouvrir dans l'heure. |
| État en **fichier JSON**, pas dans `sources.db` | Le scheduler ne touche la base par aucun autre biais. Écriture atomique (tmp + `rename`) : le PC est coupé à l'interrupteur tous les soirs, un JSON tronqué est un incident ATTENDU. Un état illisible repart à neuf **en le disant** — repartir à zéro remet aussi le plafond du jour à zéro. |
| Frontière du jour = `Europe/Paris` | **Corrigé en cours de lot.** Le premier jet comptait en jour UTC, sur une hypothèse fausse (« le Gateway compte en `Asia/Dhaka` »). Vérifié dans le code Laravel : `AutomationQuota::dayWindow()` utilise `config('automation.cap_timezone')`, défaut `Europe/Paris`, le fuseau de l'AUDIENCE — le contrat §7 interdit explicitement `Asia/Dhaka`. En été minuit à Paris vaut 22:00 UTC : un compteur UTC aurait basculé 2 h trop tard et bloqué des places que le Gateway accordait, **sans produire ni erreur ni 429**. `cap_timezone` est désormais en config, sans valeur par défaut, verrouillé par une sentinelle. Voir `CLAUDE.md` D.17. |
| `npm run schedule` = **plan**, `--send` = boucle | Même sens que `npm run pipeline`. Le risque est ici plus grand : une exécution distraite ne dépose pas un post, elle en dépose toute la journée. |

### Preuve

- **43 tests** de la couche temporelle, horloge simulée : rattrapage (au-dessus / en dessous du
  seuil / jamais exécuté / horloge dans le futur), cadence de veille, anti-chevauchement (dont un
  cycle plus long que l'intervalle), plafond sur plusieurs cycles, 429, changement de jour,
  résilience (cycle qui lève, cycle en échec, disque plein), état corrompu. **Une journée entière
  s'exécute en 26 ms** — le temps est une dépendance injectée, pas un fait.
- Frontière du jour : un test rejoue l'instant exact du test Laravel
  `test_la_fenetre_du_jour_est_calculee_en_europe_paris` (2026-08-18 21:30 UTC → jour parisien du
  18), plus la bascule à 22:00 UTC, le changement d'heure, et la contre-preuve `Asia/Dhaka`.
- 333 tests verts au total, `tsc --noEmit` propre.
- `npm run schedule:demo` — sept scénarios à temps simulé avec le VRAI `Scheduler`.
- **Épreuve réelle** (Gateway pointé sur un port mort, aucun dépôt possible) : état d'hier lu
  (5/5, `gateway_closed`) → jour UTC roulé, plafond remis à 0/5 → rattrapage déclenché →
  `/health` en échec réseau → cycle `failed` **journalisé, pas fatal** → veille replanifiée à +3 h
  → `Ctrl+C` pendant l'attente → arrêt propre, état réécrit. Aucune seconde de GPU dépensée : la
  porte `/health` est avant la génération.

### Reste à faire sur ce lot

- **Commité en `9bcef55`**, non poussé. Le code est figé ; c'est la validation en réel qui
  reste à faire, pas l'écriture.
- La boucle réelle en `--send` n'a **jamais** été lancée contre le vrai Gateway : le Laravel local
  répondait sur `:8000` pendant le développement, et lancer un scheduler en envoi réel aurait
  déposé des posts irréversibles. C'est la première chose à faire à la validation.
- `veille_interval_hours: 3` et `startup_catchup_hours: 4` sont des valeurs de départ, pas des
  mesures. À recaler après la Phase 10 selon le rythme réel des flux français.
- **Au déploiement** : si `AUTOMATION_CAP_TIMEZONE` est renseigné dans le `.env` du Laravel de
  prod, `cap_timezone` de `config/scheduler.json` doit suivre. C'est un couple à tenir des deux
  côtés, au même titre que `AUTOMATION_SECRET`.

## Correctif 1 — garde-fou de langue (9eda468 + a68efc5, actif en réel, défaut non reproduit)

### Ce que le mini-test réel a montré

Sur ~8 posts déposés en deux jours, **un** est arrivé dans le feed avec du texte corrompu : le
modèle a coupé sa phrase française en plein milieu et soudé derrière un message d'erreur interne,
en chinois.

```
…Est-ce suffisant pour motiver un changement d'设备已停止响应，请尝试再次输入或修改您的问题。
如果您需要关于智能手机和科技的讨论话题…
```

(« L'appareil ne répond plus, veuillez réessayer ou reformuler votre question. Si vous avez besoin
de sujets sur les smartphones et la tech… »)

**Il est passé à travers tous les garde-fous, et c'était logique** — aucun ne regardait la langue :

| Garde-fou | Ce qu'il a vu |
|---|---|
| `LlmDraftSchema` (zod) | Une chaîne non vide, de bonne longueur, dans le bon champ. Conforme. |
| `verbatim.ts` | Une reprise de la source de **0 mot** — du chinois n'est copié d'aucun extrait français. |
| Grammaire d'Ollama (`format`) | Un JSON structurellement parfait. Elle contraint la FORME, pas le contenu. |

Intermittent (1 cas sur ~8), pas systématique. Mais irréversible une fois publié.

### Ce qui a été écrit

`src/generation/language.ts` — fonction pure, déterministe, sans réseau ni disque, isolée comme
`verbatim.ts` l'est pour l'anti-copie. Branchée dans `generateDraft()` après zod et **avant** la
mesure de reprise littérale. Nouveau motif de rejet : `foreign_script`.

### Le seuil, et pourquoi celui-là

**Liste blanche d'écritures, pas liste noire.** Toute lettre qui n'est ni `Script=Latin`, ni
`Common`, ni `Inherited` fait tomber le draft. Énumérer ce qu'on refuse (CJK, cyrillique, arabe)
aurait reproduit l'impasse déjà rencontrée en D.11 sur le hors-sujet : la liste grossit sans fin
et laisse toujours passer la famille suivante. La règle positive tient en une ligne et couvre
l'arménien, le géorgien, le tamoul et le reste sans les avoir jamais nommés.

**Zéro tolérance chiffrée**, moins trois lettres nommées : `μ` (U+03BC), `Ω` (U+03A9), `Ω`
(U+2126) — de la notation technique, pas de la langue. Trois raisons de ne pas poser un « ≤ 2 » :

1. **Le contrôle porte sur les LETTRES (`\p{L}`), pas sur les caractères.** C'est ce qui vide la
   question de sa substance : un emoji est un symbole, comme la flèche, l'exposant, l'euro, le
   tiret cadratin, les guillemets. Rien de tout cela n'est même examiné. La tolérance qu'on serait
   tenté d'accorder « pour un emoji » protégerait d'un cas qui ne peut pas se produire, en ouvrant
   une porte qui, elle, peut servir.
2. **Réduit aux lettres, il n'existe pas de cas légitime à une lettre.** Un texte français ne
   contient pas « exactement un idéogramme ». Les seules vraies lettres non latines du domaine
   sont de la notation, et une notation se nomme.
3. **Un seuil non mesuré n'est pas un seuil.** `MAX_VERBATIM_RUN = 7` est calé sur six mesures
   réelles et le dit. Ici aucun corpus ne dit combien de lettres non latines un draft honnête peut
   porter — poser « 2 » serait inventer une donnée.

Et le coût des deux erreurs n'est pas symétrique : un faux rejet coûte un post une fois (la
retentative existe, et D.14 a déjà tranché qu'une place non pourvue est un résultat normal) ;
un faux accepté met du texte corrompu dans le feed public, sous le nom d'une persona, et il y reste.

**Le français tech est épargné par construction**, pas par exception : « flagship », « display »,
« OLED », « gaming », « Snapdragon X2 Elite », « Galaxy Book6 Edge », « Tensor G6 » s'écrivent en
alphabet latin. Il n'y a aucune liste de mots anglais autorisés à tenir à jour.

### La détection des messages d'erreur en alphabet latin — ÉCARTÉE

Proposée en option, non retenue, et la raison est écrite en clair en bas de `language.ts` :

- c'est exactement la liste noire que le fichier vient d'éviter — chaque modèle, chaque version
  apporte une formulation de plus ;
- **aucune de ces phrases n'a été observée ici.** La seule corruption mesurée est en chinois, donc
  entièrement couverte. Coder contre un défaut jamais vu donne l'illusion d'une couverture ;
- le risque est réel et asymétrique : « veuillez réessayer », « I cannot » sont des suites de mots
  ordinaires. Sur un feed qui parle de pannes, de garanties et de SAV, un draft citant un message
  d'erreur de téléphone ou une consigne constructeur les écrirait légitimement.

Discipline conservée, celle de `MAX_VERBATIM_RUN` : si une corruption en alphabet latin est un
jour **observée**, elle devient une mesure, et on écrit le code que cette mesure justifie.

### Les décisions de branchement

| Choix | Raison |
|---|---|
| Champs visibles seulement (`title`, `body`, `question`) | `source_url` est estampillée depuis le SourceItem, donc lue sur un vrai flux : c'est la seule donnée du draft dont la provenance soit sûre, et un IDN y serait légitime. La soumettre à un contrôle de langue reviendrait à la soupçonner. |
| Contrôlé **avant** `verbatim.ts` | Sur un texte corrompu, la mesure de reprise est dénuée de sens : elle annoncerait « reprise : 0 » sur le draft le plus abîmé du lot. Le premier garde-fou franchi doit dire la vérité sur ce qui ne va pas. |
| Rejet par le chemin commun (`DraftRejected`) | Retentative existante, puis abandon de l'article. Aucun traitement particulier, aucun plantage : l'appelant compte des rejets, il n'a pas à connaître leur nature. Exactement ce que fait l'anti-copie. |
| Itération par **point de code** | Un idéogramme hors du plan multilingue de base tient sur deux unités UTF-16 ; une itération par unité ne verrait que des demi-caractères, invisibles pour `\p{L}`. Verrouillé par un test sur U+2000B. |
| Table de noms d'écritures pour le MESSAGE seul | Elle n'entre dans aucune décision. Elle peut donc rester incomplète sans qu'un caractère lui échappe : ce qu'elle ne sait pas nommer sort sous « écriture non latine » — et tombe quand même. Verrouillé par un test sur l'arménien. |

### Preuve

- **29 tests** ajoutés, dont le body corrompu réel du mini-test comme fixture. Faux positifs
  vérifiés explicitement : anglais tech, noms de produits, accents et ligatures, emoji, flèches,
  exposants, `μ`/`Ω`. Rejets vérifiés : chinois seul, français basculant sur une séquence chinoise,
  cyrillique, arabe, japonais, coréen, arménien (non nommé), idéogramme hors BMP.
- Chaîne complète : première tentative corrompue + seconde propre → **le draft passe** ; deux
  tentatives corrompues → rejet définitif, jamais de troisième essai.
- Déterminisme vérifié (100 appels, un seul verdict) — les motifs sont sans drapeau `g`, donc sans
  `lastIndex` qui traîne d'un appel à l'autre.
- **362 tests verts** au total (333 avant), `tsc --noEmit` propre.
- `npm run language:demo` — six cas dont le cas réel, sans Ollama ni réseau ni disque.

### Reste à faire sur ce correctif

- **Commité** : le code en `9eda468`, la doc (CLAUDE.md D.18) en `a68efc5`. Non poussé.
- Le garde-fou n'a **toujours pas** été vu rattraper un vrai hoquet : actif sur les 5 drafts du
  run réel du 2026-08-25, aucun `foreign_script`. Le défaut est intermittent (1 sur ~8) et ne se
  commande pas — continuer à observer plutôt que conclure.
- Le post corrompu déjà déposé dans le feed pendant le mini-test **n'est pas nettoyé par ce
  correctif** — il est en base côté Laravel. À traiter à la main sur `/admin/automation`.

## Correctif 2 — déduplication par sujet (commité `f868f7a`)

### Ce que le mini-test réel a montré

Deux posts sont sortis **le même jour, sous Chloé**, tous deux sur le Pixel 11 Pro :

```
Google Pixel 11 Pro XL : plus abouti et plus cher…
Google Pixel 11 Pro intégré à notre comparatif de 257 smartphones
```

Deux URL différentes, donc deux articles distincts. Pour le lecteur du feed, une redite.

**Aucune couche ne pouvait l'attraper, et chacune avait raison de son côté :**

| Couche | Ce qu'elle voyait |
|---|---|
| Dédup CE-Lot 2 | Deux `hash` différents — elle porte sur l'URL normalisée (D.6), et deux URL, ce sont bien deux articles. |
| Round-robin 4b | Deux candidats de la même persona : elle équilibre les **personas**, pas les sujets. |
| Scoring 4a | Deux bons scores. Un article est noté **pour une persona** (D.12), jamais par rapport aux autres candidats. |

### Ce qui a été écrit

- `src/editorial/topic.ts` — fonction pure, déterministe, sans réseau ni LLM. Isolée comme
  `verbatim.ts` et `language.ts` le sont pour leurs propres mesures.
- `config/topics.json` — seuil et mots vides, en configuration.
- Branché dans `runPipeline()` **entre le scoring et la génération** : après, parce que
  l'arbitrage a besoin du score ; avant, parce qu'un candidat écarté ne doit coûter aucun
  appel au LLM.
- `src/topic-demo.ts` (`npm run topic:demo`) — 5 scénarios, ne contacte rien.

### Le seuil, et pourquoi celui-là

**3 mots-clés significatifs communs dans le titre.** Un nombre absolu, pas une proportion —
les proportions se trompent précisément sur nos deux cas mesurés, parce qu'elles récompensent
les titres courts :

| Mesure | Doublon réel (Pixel/Pixel) | Contre-cas (Pixel / Pixel Watch) |
|---|---|---|
| Jaccard | 4/11 = **0,36** | 2/4 = **0,50** ❌ |
| Recouvrement (`∩` / min) | 4/7 = **0,57** | 2/3 = **0,67** ❌ |
| **Compte absolu** | **4** ✅ | **2** ✅ |

Et il se lit en une phrase : 2 mots communs = marque + gamme, donc une **famille** de produits
(« Google Pixel » couvre un téléphone et une montre) ; 3 = marque + gamme + modèle, donc un
**produit**.

Les mots vides sont la **grammaire d'un titre de presse**, pas une liste de sujets indésirables
(la distinction de D.11/D.18) : mots grammaticaux, vocabulaire de rubrique (« test », « avis »,
« comparatif » — sans lui, deux Galaxy différents partagent 5 mots), et les mots que tous nos
articles peuvent porter (« smartphone », « mobile »).

### Les trois décisions

1. **Fenêtre = la journée civile du plafond.** Pas une règle de date de plus : la mémoire est un
   champ du registre du jour du scheduler (`ledger.published_titles`), que `rollDay()` efface sur
   la frontière `cap_timezone` (D.17). Le lendemain, le sujet est libre.
2. **Le mieux scoré garde le sujet**, l'autre est écarté sans réattribution. Un sujet **déjà
   publié** n'est plus négociable — aucun score ne le déloge.
3. **La place perdue n'est reprise par personne** (même arbitrage que D.14).

### Comment « les sujets déjà publiés » sont récupérés

`ledger.published_titles` dans `storage/scheduler-state.json`. C'est la seule source fiable :
la base des sources sait ce qui a été **collecté**, pas ce qui a été **déposé** ; `/health` ne
rend qu'un compte (`count_today`), jamais la liste des posts, et le contrat est figé en v1.
Seuls les `201` y entrent (même règle que le compteur, D.16). Le champ porte `default([])` :
un état écrit avant ce correctif se charge sans remettre le compteur du jour à zéro.

⚠️ **Asymétrie connue, non traitée** : `npm run pipeline -- --send` **lit** le registre mais ne
l'**écrit** pas — pas plus qu'il n'incrémente `posted` aujourd'hui. Deux exécutions manuelles
dans la même journée peuvent donc se répéter. La voie tenue est `npm run schedule -- --send`.

### Ambiguïté levée explicitement

« Fenêtre de temps : la même journée » a été implémenté comme **le jour de PUBLICATION du post**,
pas comme l'écart entre les `published_at` des deux articles. Deux articles sur le même produit
parus à trois jours d'écart mais tous deux retenus dans le même tour partent **ensemble dans le
feed** — c'est exactement le défaut observé. Le filtre les déduplique donc. Ce qui « passe hors
fenêtre », c'est un sujet publié par NOUS un autre jour.

### Vérifications

401 tests verts (32 nouveaux dans `tests/topic.test.ts`, 8 côté scheduler), `tsc --noEmit`
propre, `npm run topic:demo` : 5 scénarios sur 5 conformes.

## Correctif 3 — périmètre mobile (commité `f5509b7`)

### Ce que le mini-test réel a montré

Un article sur le **Samsung Galaxy Book6 Edge** — un ordinateur portable — a été attribué à
Chloé (persona smartphone haut de gamme) et a produit un post.

Repassage de `storage/sources.db` (311 articles) avec le scoring actuel : sur les **14
candidats retenus, 2 étaient des ordinateurs**, tous deux chez `lpdp-premium`.

```
0.600 [lpdp-premium] À peine sortie, le nouveau laptop de Microsoft porté par le Snapdragon X2 Elite…
0.556 [lpdp-premium] Test Samsung Galaxy Book6 Edge : un 16 pouces OLED performant mais fermé…
```

Le scoring avait raison sur ses propres termes : `domain_terms` demande qu'un article nomme un
téléphone, et le titre disait « Samsung **Galaxy** Book6 Edge ». Un article de portable partage
en outre presque tout le vocabulaire d'un article de téléphone — OLED, Snapdragon, performances,
pouces. Aucune pondération ne pouvait les séparer.

### Ce qui a été écrit

- `src/editorial/scope.ts` — fonction pure, déterministe, sans réseau ni LLM.
- `off_scope_terms` dans `config/scoring.json` — 8 marqueurs, deux familles.
- Branché dans `scoreItem()` : score annulé, et **motif de rejet propre** `off_scope`, distinct
  d'`out_of_domain` (le Galaxy Book EST dans le domaine — c'est son objet qui n'y est pas).
- `src/scope-demo.ts` (`npm run scope:demo`) — 9 scénarios + repassage de la vraie base.

### La méthode, et ce que la mesure a réfuté

L'idée naturelle — « marqueur dans le TITRE = c'est le sujet ; dans l'extrait = c'est une
mention » — **est fausse ici, dans les deux sens** :

| | Titre | Extrait |
|---|---|---|
| Galaxy Book6 Edge (à écarter) | aucun mot d'ordinateur | « est un **PC portable** fin et léger » |
| « Le téléphone qui veut remplacer votre **ordinateur portable** » (à garder) | le marqueur | — |
| « DeX : transformez votre Galaxy en **ordinateur portable** » (à garder) | le marqueur | — |

Une règle du titre aurait manqué le seul article visé **et** écarté les deux à protéger.

La règle qui tient sur les données : **on retire du texte le morceau qui désigne l'ordinateur,
puis on regarde s'il reste un téléphone dans la phrase.** L'ancre de sauvetage est
`domain_terms` lui-même — pas une seconde liste à tenir à jour.

Le retrait est load-bearing : « Galaxy Book » **contient** « galaxy », un mot du domaine.
Vérifié — retirer « galaxy book » de la liste et l'article du mini-test repasse. Un test
sentinelle le verrouille.

### Ce qu'on n'a PAS mis, et pourquoi

- **« portable » seul** : en français c'est un téléphone. La base porte « conserver un ancien
  téléphone portable ». Seules les locutions complètes comptent.
- **« tablette »** : d'accord avec la suggestion. Trop proche du mobile, et le mot apparaît
  dans des articles téléphone légitimes — la base en porte un (« ce chargeur alimente un
  ordinateur portable, un smartphone et une tablette »). Mesuré en outre : la seule tablette de
  la base (« Test Boox Note Air5 C ») n'a jamais passé le seuil, l'exclure ne gagnerait rien de
  constaté contre un risque réel.
- **Les ordinateurs de bureau** : jamais observés au-dessus du seuil. Écrire une règle contre un
  défaut jamais mesuré, c'est la discipline de `MAX_VERBATIM_RUN` prise à l'envers.

### Vérification sur les vrais articles

```
base 311 articles · candidats AVANT 14 · APRÈS 12   (2 retirés — exactement les 2 ordinateurs)
sur les 311 articles, la règle en désigne 6 : tous des ordinateurs, 0 faux positif
```

Non touchés, alors qu'ils portent le vocabulaire : le chargeur « laptop + smartphone +
tablette », « téléphone portable de secours », l'enceinte « Bose **Portable** », la liseuse-
tablette Boox.

## Visuel Lot 1b — source en champ structuré (commité `5c85980`, PROUVÉ EN RÉEL le 2026-08-25)

L'attribution ne voyage plus dans le corps du post : elle part en `source.{publisher,url}` et la
plateforme la rend en lien cliquable « Source : Frandroid » sous le post. Deux changements
**atomiques** de notre côté — envoyer le champ, et retirer la ligne du `body`. Le raisonnement
complet est en `CLAUDE.md` D.21 ; ci-dessous, ce que la démo réelle a établi.

### Le pré-requis D.21 n'était pas théorique — il a failli mordre

`CLAUDE.md` D.21 annonce un piège que rien ne détecte à l'exécution : un Gateway sans la révision
répond **201** en jetant `source`, et comme le corps ne porte plus l'attribution, le post paraît
**sans aucune source** — sans erreur, sans journal. `/health` n'aide pas : `contract_version`
vaut `v1` avant comme après.

C'est exactement l'état dans lequel le Laravel se trouvait au moment du feu vert. Son HEAD
(`932febe1`) implémentait une **rupture `/automation/v2`**, v1 gelée et `source` explicitement
ignorée en v1 — alors que notre `.env` pointe sur `/automation/v1`. Les 5 dépôts seraient tous
passés en 201, sans source. Le commit de suivi `190730b8` (« la source est une RÉVISION de la v1,
pas un endpoint v2 ») a réaligné les deux côtés avant l'envoi.

**Leçon de méthode, à garder :** le pré-requis se vérifie dans le dépôt Laravel (branche, HEAD,
`routes/automation.php`, `migrate:status`), jamais sur la réponse HTTP ni sur une parole. Et la
preuve d'un dépôt réussi se lit **en base**, pas dans le `201`.

### La démo réelle

| Étape | Résultat |
|---|---|
| `npm run demo` | `201` post_id=**42** → rejeu `200 duplicate:true` même post_id → `/health 200` |
| `npm run pipeline -- --send` | collecte fraîche → 4 drafts → **4 × `201`** (post_id **43, 44, 45, 46**), tous `pending_review` |
| Bilan envoi | 4 créés · 0 doublon · 0 refus · **0 erreur** · 0 non tenté |
| Quota final | **5/5**, `remaining_today = 0` |

Les deux moitiés atomiques, relues en base sur les 5 posts :

```
42   | La Plateforme du Portable  | url OK | body "Source :" ? non | http ? non
43   | Les Numériques             | url OK | body "Source :" ? non | http ? non
44   | Frandroid                  | url OK | body "Source :" ? non | http ? non
45   | Les Numériques             | url OK | body "Source :" ? non | http ? non
46   | Les Numériques             | url OK | body "Source :" ? non | http ? non
```

`source_publisher` / `source_url` **persistés** partout (donc pas de contenu repris sans source),
et **aucun** corps ne porte « Source : » ni la moindre `http` (donc pas d'attribution en double).
Le LLM n'a écrit ni URL ni nom de média — la règle n°4 du prompt tient, et D.9 avec elle.

### Ce que ce run a montré d'autre, et qui ne relève pas du 1b

1. **Deux posts hors périmètre éditorial.** post_id 44 = Steam Deck OLED (une console portable),
   post_id 45 = un live Twitch (une émission, pas un produit). Le Correctif 3 ne vise que les
   **PC portables** : ces deux familles passent. C'est une mesure, pas une intuition — matière à
   un **Correctif 5** dans la méthode D.20 (retirer le morceau qui désigne l'objet, puis regarder
   s'il reste un téléphone). Ne pas l'écrire avant d'avoir compté sur la base, comme pour D.20.
   (Le numéro 4 est pris par la cohérence de marque des images — voir plus bas.)
2. **Le garde-fou anti-copie n'est pas déterministe, et c'est attendu.** L'article « Android
   Auto » a été rejeté `verbatim_copy` (14 mots ordinaires) au dry-run, puis accepté au run réel
   sous le même seuil — `OLLAMA_TEMPERATURE = 0.4`, les tirages diffèrent. Son corps reste assez
   extractif : rappel que `MAX_VERBATIM_RUN = 7` est calé sur **six** mesures, échantillon petit.
3. **Le Correctif 1 (langue) n'a rien eu à rattraper.** 5 drafts, aucun `foreign_script`. Le
   défaut est intermittent (1 sur ~8) et ne se commande pas — il reste à observer en réel.
4. **La répartition a tenu** : `lpdp-premium` 2 · `lpdp-reparation` 1 · `lpdp-futur` 1, avec une
   place non pourvue au dry-run laissée vide plutôt que reprise (D.14 appliqué, comme prévu).

### Reste à faire sur ce lot

- **Non poussé**, comme le reste de la chaîne.
- **Ordre de déploiement** (contrat §8.4, D.21) : Laravel `feat/post-source` doit être en prod
  **avant** que ce moteur n'y soit activé, et sa migration jouée à la main (`deploy_production`
  ne les joue pas). Aucune vérification à l'exécution n'est possible — c'est l'ordre qui protège.
- Les 5 posts de démo sont en `pending_review` : c'est sur `/admin/automation` que se vérifie le
  rendu du lien « Source : … », qui est le but visible du lot.

## Visuel Lot 3b — l'illustration Pexels (commité `28e28aa`, PROUVÉ EN RÉEL le 2026-08-26)

Côté Laravel, le lot 3a (`feat/post-image`, commit `3a4c53a4`) accepte `image: { url,
photographer }`, télécharge sous protection SSRF stricte (`images.pexels.com` seul), ré-héberge
sur R2 et affiche « Photo : X / Pexels ». Ce lot-ci fait l'émission côté moteur.

**Ce qui a été écrit :**
- `src/illustration/pexels.ts` — client `GET /v1/search`, `fetch` natif, zéro dépendance
  nouvelle. Clé en en-tête `Authorization`. Variante `large` (940 × 650). Lève une
  `PexelsError` typée (`unauthorized`, `rate_limited`, `network_error`…).
- `src/illustration/illustrate.ts` — mots-clés de la persona, puis UN repli générique, puis
  rien. Ne lève jamais. La photo est choisie d'après l'`id` de l'article, pas au hasard.
- `config/personas.json` — `image_keywords` par persona + `image_fallback_keywords` commun.
- `ImageSchema` dans `src/contract.ts` — hôte `images.pexels.com` exigé À L'IDENTIQUE.
- Intégration : dépendance `illustrate` injectée dans `runPipeline`, appelée APRÈS le draft
  retenu. Câblée dans `npm run pipeline` et `npm run schedule -- --send`.
- 40 tests, aucun réseau. `docs/CONTRACT.md` re-copié (commit `3a4c53a4`, blob `89db0dfe`).

**Ce que la mesure a tranché** (probes sur l'API réelle, 2026-08-26) :
- **L'anglais, et pas par goût.** « smartphone repair » → 8000 résultats, 8/8 sur des
  téléphones. « réparation téléphone » → 1507, et un panorama des toits de Nice en tête.
- **Le nom de l'objet ancre la recherche.** « repair shop » seul rend un garage automobile,
  « technology » seul des tablettes. Même leçon qu'en D.11 et D.20.
- **Pexels ne rend JAMAIS zéro résultat.** Une requête absurde (`zzqxwvblorptnk`) rend 581
  photos de mode et de cosplay. Le repli générique est donc un filet pour un tableau vide,
  pas le chemin courant — il ne se déclenchera quasiment jamais en pratique. C'est une
  limite connue du garde-fou, pas un défaut du code : rien ne protège contre une photo
  hors sujet rendue avec aplomb.

**La démo réelle a eu lieu — 5 posts illustrés déposés, `post_id` 47 à 51.** Ce qui a été
constaté de l'autre côté du contrat :

- les journaux Laravel portent `automation.image.stored` — donc le Gateway a bien **téléchargé**
  chaque image, il ne s'est pas contenté de créer le post. C'est le seul témoin qui fasse foi :
  un `201` ne prouve rien sur l'image (D.22.2), et la réponse ne porte volontairement aucun champ
  d'image ;
- les fichiers sont **ré-hébergés sur R2**, l'URL Pexels n'est jamais servie au public ;
- l'**attribution est affichée** (« Photo : X / Pexels »), comme l'exige la licence.

Les pré-requis de D.22 et du contrat §8bis.5 étaient donc bien réunis ce jour-là (Laravel sur
`feat/post-image`, migration 3a jouée, stockage média opérationnel, kill switch ouvert, secret
aligné). Ils restent à contrôler **à la main** avant toute nouvelle démo : `/health` ne distingue
PAS un Gateway à jour d'un Gateway antérieur, et c'est un angle mort permanent, pas une étape
franchie une fois pour toutes.

**Ce que cette démo a révélé, et qui a produit le Correctif 4.** Les images étaient cohérentes
avec la PERSONA mais pas avec l'ARTICLE : un post sur le Pixel 11 pouvait porter une photo
d'iPhone. Le lot 3b était donc juste sur ce qu'il prétendait faire — chercher une illustration par
mots-clés — et c'est la mesure sur ces 5 posts réels qui a montré ce qu'il ne faisait pas. Voir la
section suivante.

⚠️ **Le code de `28e28aa` est exactement celui qui a tourné à cette démo.** Le commit a été
reconstitué après coup, en retirant d'un arbre de travail mixte les modifications du Correctif 4 ;
`src/illustration/pexels.ts` et `illustrate.ts` ont été vérifiés **byte-identiques** à l'état
d'avant ces modifications, et les sites d'appel de `pipeline.ts` / `schedule.ts` avec eux.

## Correctif 4 — cohérence de marque des images (commité `b2b0c7b`)

**Le grief, et il vient d'une observation réelle.** Constaté sur les 5 posts illustrés
de la démo du 3b (`post_id` 47-51, 2026-08-26) : les images étaient choisies par
mot-clé générique de persona (« premium smartphone »…), et ces mots-clés ramènent
des téléphones de marque identifiable. Un post sur le Pixel 11 portait une photo
d'iPhone. Cohérent avec la persona, incohérent avec l'article — et décrédibilisant
pour un compte éditorial.

**Mesuré avant de coder** (2026-08-26, API Pexels réelle, 496 photos distinctes
issues des 10 mots-clés effectivement configurés) :

| Ce qui a été mesuré | Résultat |
|---|---|
| Marques dans les résultats de `premium smartphone` | **8 photos sur 15** nomment une marque |
| Où la marque est lisible | le **slug** : « iphone » 48 fois, contre 2 dans l'alt |
| Faux positifs sur le photographe | « Nothing Ahead », « Google DeepMind », « Bullet Honore » |
| Photos anonymes disponibles | **646 sur 799** — jamais moins de 10 survivantes sur 15 |
| Recherche PAR PRODUIT | **impossible** : numéro ignoré, 1 seule photo de Pixel sur Pexels |
| Extraction depuis le titre | fiable ; 8 articles sur 444 verraient l'extrait ajouter une marque |

**La solution** : un filtre NÉGATIF. On n'essaie pas de trouver la bonne marque
(prouvé impossible), on écarte celles qui ne sont pas celles de l'article. Voir
CLAUDE.md **D.23** pour le raisonnement complet et les cinq décisions.

**Ce qui a été livré** :

- `config/brands.json` — UNE table de marques, lue des deux côtés ;
- `src/illustration/brand.ts` — détection et filtre, réutilise `normalizeText` /
  `containsTerm` du scoring (pas de seconde implémentation) ;
- `src/illustration/pexels.ts` — transporte désormais `alt` et l'URL de page.
  L'URL de page est **exigée** par le schéma : la rendre optionnelle ferait
  dégénérer le filtre en silence si Pexels changeait d'enveloppe ;
- `src/illustration/illustrate.ts` — filtre AVANT le tirage, repli inchangé ;
- `tests/brand.test.ts` — 26 tests, fixtures tirées des réponses réelles ;
- `npm run brand:demo` — l'avant/après sur la vraie base.

**Démo réelle du 2026-08-26** : sur les 17 candidats du jour, **4 auraient reçu
une illustration de marque incohérente** (un Galaxy et un iPhone sur des articles
sans marque, un Samsung sur un article Apple, un Realme sur un article sans
marque). Les 13 autres sont inchangés — le filtre ne touche à rien quand il n'y
a rien à corriger.

**Ce qui reste ouvert** : Unsplash n'a pas pu être mesuré (pas de clé), et ses
API Guidelines **exigent le hotlinking** de `photo.urls` — ce qui contredit
frontalement l'architecture du Gateway, qui télécharge et ré-héberge (D.22).
À trancher avant tout chantier Unsplash. Question de droit des marques signalée,
non tranchée : illustrer un article avec un produit de marque identifiable relève
de l'usage informationnel, mais la licence de la banque ne couvre que la photo.

## Décision d'architecture à respecter — Personas éditoriales (NE PAS implémenter maintenant)

Un document dédié existe : `docs/lpdp-personas-virtuelles-animation-communaute.md`
(versionné dans CE dépôt). À lire au moment de concevoir le CE-Lot 3 (LLM) et
CE-Lot 4 (pipeline), PAS avant.

**Le principe.** Ne pas se contenter d'un seul compte visible « LPDP Actu (agent
automatisé) » (casse l'immersion). Prévoir plutôt plusieurs **personas
éditoriales transparentes** : identités humaines avec du caractère (ton, sujets
de prédilection), mais dont le profil indique clairement qu'elles sont animées
par LPDP. Transparentes, jamais présentées comme de vrais consommateurs
indépendants.

**Impact sur la conception (à anticiper, pas à coder maintenant) :**
- Le Content Engine doit être pensé « PersonaProfile → génération », pas
  « agent unique en dur ». Prévoir cette abstraction au CE-Lot 3/4 pour ne pas
  avoir à démonter du mono-agent ensuite.
- Le Gateway accepte déjà plusieurs agent_slug (whitelist = tableau). Ajouter
  les comptes se fait en config — MAIS créer 10-15 vrais comptes User (avatar,
  bio, mention de transparence) et l'affichage du badge est un vrai chantier
  Laravel, à part.

**Garde-fous (lignes rouges, à trancher au moment voulu) :**
- Transparence VISIBLE dans le feed, pas seulement sur le profil (sinon
  transparence de façade = revient au faux utilisateur indépendant).
- Interactions ENTRE personas (commentaires/réponses/réactions) = zone risquée,
  en tension avec le contrat §10 (interdit les interactions sociales
  automatisées) et avec la ligne rouge du doc lui-même (§16 : la confiance prime,
  plateforme reliée à une marketplace). → probablement EXCLUE du premier test.
- Jamais de faux achat, faux témoignage, fausse expérience personnelle,
  fausse recommandation commerciale.

**Pour le premier test 2-3 jours (Phase 10) :** rester minimaliste — 2-3
personas transparentes qui POSTENT seulement, sans dialoguer entre elles.
Valider que la transparence tient et que ça n'a pas l'air artificiel avant
d'ajouter la complexité des interactions.

## Dettes / points à ne pas perdre

- **`confidence` est inexploitable — à retraiter en CODE au CE-Lot 4.** Le modèle
  rend `0.8` sur absolument tous les articles, y compris un extrait de 90 caractères
  hors sujet où le prompt lui demande explicitement moins de 0,3. Mesuré sur 6
  générations, sans une seule exception. **Décision prise : on ne cherche pas à le
  corriger par le prompt** — un LLM est structurellement mauvais à s'auto-évaluer.
  Le filtrage de pertinence du CE-Lot 4 devra calculer son propre score
  (fraîcheur, recoupement avec les `topics` de la persona, source, longueur de
  l'extrait) et traiter `confidence` comme du bruit, voire le retirer du schéma.
- **Taux de rejet de ~50 % sur la reprise littérale, et la retentative ne sauve rien.**
  Sur 10 articles jamais générés : 5 drafts, 5 rejets, **0 rattrapé par la seconde
  tentative**. C'est cohérent avec la nature du défaut — recopier n'est pas une
  erreur stochastique mais une tendance systématique du modèle sur un extrait donné,
  et un second tirage à température 0,4 rouvre sur la même phrase. Acceptable en
  l'état : `daily_cap = 5` et la base porte 71 items, donc ~35 candidats pour 5
  places. À revoir si le CE-Lot 4 manque de matière — piste : varier la température
  à la retentative, ou faire porter la retentative sur une consigne d'angle différente.
- **Résidus de qualité éditoriale**, non bloquants, à surveiller : méta-référence
  « L'article examine… » (1 cas sur 6), filler évaluatif (« un bon plan pour »,
  « innovation prometteuse »), et un vendeur inventé (« chez Xiaomi ») sur un extrait
  de 90 caractères. Le titre produit n'est pas contrôlé par `verbatim.ts` — limite
  assumée, à revoir si un titre recopié apparaît.

- **Deux familles hors périmètre que le Correctif 3 ne couvre pas** — mesuré sur le run réel du
  2026-08-25, deux posts sur quatre : une **console portable** (Steam Deck OLED, post_id 44) et
  une **émission** (live Twitch des Nums, post_id 45). `scope.ts` ne vise que les PC portables, et
  `domain_terms` les laisse passer : le Steam Deck partage tout le champ lexical du mobile (OLED,
  reconditionné, portable), et le live Twitch NOMME de vrais téléphones (Pixel 11 Pro,
  Fairphone 6+) — il en parle, mais ce n'est pas un produit, c'est un programme. Deux causes
  différentes, donc peut-être deux règles. **Compter sur la base avant d'écrire quoi que ce soit**,
  comme l'a fait D.20 : la règle qui a tenu était celle que la mesure désignait, pas celle qui
  semblait évidente (la position du marqueur dans le titre a été réfutée dans les deux sens).
- **Décalage horaire visible** : les posts s'affichent avec ~+6h (Asia/Dhaka en
  dur côté Laravel `config/app.php`). Contourné, pas corrigé à la source. Pas un
  bug du Content Engine. Observé en réel le 2026-08-18 : `posted_on = 18:47:49`
  pour un `server_time_utc = 12:47:49`. C'est la convention `PostPublisher`
  (contrat §9), pas une erreur — ne pas « corriger ».
- **`docs/CONTRACT.md` est une copie** du contrat Laravel : la re-copier après
  chaque évolution côté Gateway. La copie initiale (`fd759742`) était périmée et
  affirmait que `posted_on` était en UTC — démenti par la démo. Remise à jour
  vers `77ecf8fe` le 2026-08-18. Détecter une dérive :
  `diff docs/CONTRACT.md ../laplateforme-du-portable/docs/automation-api-contract.md`
- **Côté Laravel (rappels de déploiement)** : migration à jouer à la main en
  prod, secret HMAC à générer sur le serveur, compte agent à créer en prod, kill
  switch à activer. Détail dans le dossier de continuité Laravel §32.2.
- **MR sécurité `/search/suggest`** (côté Laravel, branche dédiée) : à faire par
  l'utilisateur avant l'ouverture publique.

## Finition du feed automatisé — reporté Phase 10 (un seul lot transversal)

Trois améliorations d'affichage à regrouper, car elles touchent toutes
contrat + schéma + affichage (autant faire les migrations d'un coup) :

1. **Badge persona dans le feed** : rendre visible qu'un post vient d'une persona
   LPDP (transparence dans le feed, pas seulement la bio du profil). Décidé au
   mini-lot personas (niveau minimal fait : nom + bio ; badge feed = Phase 10).

2. ~~**Source structurée cliquable (option B)**~~ → **FAIT, sorti de la Phase 10.**
   Traité en avance parce qu'il était bloquant juridiquement, pas cosmétique :
   le corps ne portant plus l'attribution, tout dépôt sur un Gateway sans la
   révision publiait du contenu repris **sans source**. Livré en Visuel Lot 1a
   (Laravel : contrat §8, migration `source_publisher` + `source_url`, stockage,
   lien `https://` validé + `rel=noopener`, jamais `v-html`) et Visuel Lot 1b
   (ce dépôt, `5c85980`). Prouvé en réel le 2026-08-25 — voir la section dédiée
   plus haut. Le refus du raccourcisseur externe (TinyURL/Bitly) tient toujours :
   perte de transparence + dépendance fragile + tracking.

3. ~~**Images sur les posts**~~ → **FAIT ET PROUVÉ EN RÉEL, sorti de la Phase 10.** Livré en Visuel
   Lot 3a (Laravel : contrat §8bis, `image_path` + `image_photographer`, téléchargement
   SSRF-safe, R2, crédit affiché) et Visuel Lot 3b (ce dépôt). La voie retenue est bien celle
   qui était prévue — banque libre de droits (Pexels), recherche par mots-clés, **jamais**
   l'image de l'article source. Une précision par rapport à la prévision ci-dessous : cela
   n'a PAS rouvert `media` ni demandé une v2 du contrat — `image` est un champ distinct, et
   une révision rétro-compatible de la v1. Prouvé en réel le 2026-08-26 (posts 47-51,
   `automation.image.stored`, fichiers sur R2, crédit affiché) — et c'est cette démo qui a
   révélé l'incohérence de marque, d'où le Correctif 4. Texte d'origine, pour mémoire :
   casser la monotonie du feed texte-seul. NE PAS reprendre l'image de l'article source
   (contrefaçon, traçable, risqué). Voie retenue : banque d'images libres de
   droits (Unsplash/Pexels via API) — image générique pertinente par mots-clés,
   légale et gratuite. Rouvre le champ media (contrat v2) : transport, sécurité
   SSRF sur URL externe, stockage Laravel, affichage. Chantier transversal
   contrat + schéma + Gateway + Content Engine + affichage. À traiter APRÈS le
   mini-test, groupé avec source cliquable + badge persona.

## Convention de reprise

À chaque reprise de session : lire ce fichier pour l'état, `CLAUDE.md` pour les
règles, `docs/CONTRACT.md` si on touche à l'envoi/signature. Ne pas re-deviner le
contexte.

⚠️ **Mais ce fichier peut être PÉRIMÉ, et il l'a déjà été.** Ce qui a été fait à la
main entre deux sessions — une démo réelle, un dépôt, une migration jouée — n'y
figure pas encore. Avant d'affirmer qu'un lot n'est pas prouvé, DEMANDER plutôt que
recopier le « reste à faire » : le 2026-08-26, la démo bout en bout du Visuel 3b
était faite depuis plusieurs heures alors que ce fichier l'annonçait encore en
attente, et l'erreur est allée jusque dans un message de commit. C'est exactement le
piège que `CLAUDE.md` G décrit pour la copie du contrat — « une copie périmée est un
piège actif » —, et il vaut pour ce document-ci.
