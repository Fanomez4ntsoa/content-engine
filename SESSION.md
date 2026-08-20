# Content Engine — SESSION.md

> État vivant du projet. Mis à jour à la fin de chaque lot.
> Pour le contexte figé (règles, frontière), voir `CLAUDE.md`.

## Situation générale

Le Content Engine est la partie « moteur IA » du projet. La partie « plateforme »
(l'Automation Gateway, côté Laravel) est **développée et testée**, mais **pas
encore déployée en prod** (choix assumé : on déploie tout ensemble quand le
moteur est prêt). Les deux communiquent via le contrat `docs/CONTRACT.md`.

Branche de travail actuelle : `feat/editorial-pipeline` (partie de `feat/llm-generation`).

## Lots du Content Engine

| Lot | Description | État |
|---|---|---|
| CE-Lot 1 | Client Gateway minimal (signer + envoyer, sans IA) | ✅ d9bb731 |
| CE-Lot 2 | Collecte des sources (RSS → normalisation → dédup) | ✅ 95e2a26 |
| CE-Lot 3 | LLM local Ollama (génération de drafts, JSON validé) | ✅ 07f781a |
| CE-Lot 4 | Pipeline éditorial (collecte → filtre → génère → envoie) | 🔄 en cours (4a) |
| CE-Lot 5 | Scheduling (collecte nocturne 02:00 + veille) | ⬜ |

## CE-Lot 1 — client Gateway (fait)

Client Gateway minimal, **prouvé bout-en-bout** contre le Gateway local :
- `201` (post_id=30) → rejeu `200 duplicate:true` (même post_id) → `/health 200`.
- Signature HMAC sur corps brut correcte du premier coup (aucun 401).
- Idempotency-Key = UUID v5 dérivé du contenu (stable par contenu).
- `fetch` natif, distingue les codes (503/429 jamais maquillés en succès).
- 50 tests verts, `tsc --noEmit` propre, `npm audit` 0 vulnérabilité.
- Outils : tsx (dev), vitest 4, zod (seule dépendance de prod).

## État du local laissé (mis à jour 2026-08-19)

| Élément | État |
|---|---|
| Kill switch | **refermé** (`settings.description = '0'`) — défaut fail-safe rétabli |
| `php artisan serve` | **coupé** (PID 211255) — plus rien sur `:8000` |
| Post de démo | **post_id 30 conservé**, `pending_review`, user 56 — à traiter sur `/admin/automation` |
| Plafond du jour | 1/5 consommé le 2026-08-18 (les tentatives sur kill switch fermé n'ont rien écrit) |
| `.env` du Content Engine | présent, gitignoré, `chmod 600` — contient une copie du secret Laravel |
| Ollama | **installé DANS WSL** (pas celui de Windows), service actif sur `127.0.0.1:11434` |
| Modèle LLM | `qwen2.5:7b-instruct-q5_K_M` **en place** (`ollama pull` fait, 5,07 Gio) — 5564 MiB de VRAM sur 11264 |
| `storage/sources.db` | **141 SourceItem**, aucun `published_at` nul — recollecté le 2026-08-19 |

Repères locaux : `lpdp-actu` → `user_id 56`, `daily_cap = 5`, `contract_version = v1`.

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

## Lot en cours — CE-Lot 4 (pipeline éditorial)

Collecte → filtre → génère → envoie. Trois dettes du CE-Lot 3 l'attendent (voir
plus bas). Relire la section « Personas éditoriales » : c'est ici que plusieurs
profils sont réellement passés à `generateDraft()`.

Le lot est découpé en trois sous-étapes, chacune prouvée avant la suivante :

| Sous-étape | Contenu | État |
|---|---|---|
| 4a | Personas + scoring de pertinence par persona | ✅ 4c2fef5 |
| 4b | Assemblage : sélection → génération → attribution de source | ✅ (ce commit) |
| 4c | Envoi réel bout-en-bout vers le Gateway | ⬜ |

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

Deux améliorations d'affichage à regrouper, car elles touchent toutes deux
contrat + schéma + affichage (autant faire les migrations d'un coup) :

1. **Badge persona dans le feed** : rendre visible qu'un post vient d'une persona
   LPDP (transparence dans le feed, pas seulement la bio du profil). Décidé au
   mini-lot personas (niveau minimal fait : nom + bio ; badge feed = Phase 10).

2. **Source structurée cliquable (option B)** : afficher « Source : Frandroid »
   cliquable au lieu de l'URL brute dans le body. Nécessite : amender le contrat
   §8 (source en champs structurés, plus dans le body), migration Posts
   (source_publisher + source_url), Gateway qui stocke, Vue qui affiche (lien
   sécurisé : https:// validé, rel=noopener, jamais v-html). Le Content Engine a
   DÉJÀ l'info (publisher + url du SourceItem, estampillée) — il suffit de la
   mettre dans le payload structuré au lieu du body. PAS de raccourcisseur externe
   (TinyURL/Bitly) : perte de transparence + dépendance fragile + tracking.

## Convention de reprise

À chaque reprise de session : lire ce fichier pour l'état, `CLAUDE.md` pour les
règles, `docs/CONTRACT.md` si on touche à l'envoi/signature. Ne pas re-deviner le
contexte.
