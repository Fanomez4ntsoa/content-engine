# Content Engine — SESSION.md

> État vivant du projet. Mis à jour à la fin de chaque lot.
> Pour le contexte figé (règles, frontière), voir `CLAUDE.md`.

## Situation générale

Le Content Engine est la partie « moteur IA » du projet. La partie « plateforme »
(l'Automation Gateway, côté Laravel) est **développée et testée**, mais **pas
encore déployée en prod** (choix assumé : on déploie tout ensemble quand le
moteur est prêt). Les deux communiquent via le contrat `docs/CONTRACT.md`.

Branche de travail actuelle : `feat/source-collection` (partie de `feat/gateway-client`).

## Lots du Content Engine

| Lot | Description | État |
|---|---|---|
| CE-Lot 1 | Client Gateway minimal (signer + envoyer, sans IA) | ✅ d9bb731 |
| CE-Lot 2 | Collecte des sources (RSS → normalisation → dédup) | ✅ prouvé, non commité |
| CE-Lot 3 | LLM local Ollama (génération de drafts, JSON validé) | ⬜ |
| CE-Lot 4 | Pipeline éditorial (collecte → filtre → génère → envoie) | ⬜ |
| CE-Lot 5 | Scheduling (collecte nocturne 02:00 + veille) | ⬜ |

## CE-Lot 1 — client Gateway (fait)

Client Gateway minimal, **prouvé bout-en-bout** contre le Gateway local :
- `201` (post_id=30) → rejeu `200 duplicate:true` (même post_id) → `/health 200`.
- Signature HMAC sur corps brut correcte du premier coup (aucun 401).
- Idempotency-Key = UUID v5 dérivé du contenu (stable par contenu).
- `fetch` natif, distingue les codes (503/429 jamais maquillés en succès).
- 50 tests verts, `tsc --noEmit` propre, `npm audit` 0 vulnérabilité.
- Outils : tsx (dev), vitest 4, zod (seule dépendance de prod).

## État du local laissé (fin de session 2026-08-18)

| Élément | État |
|---|---|
| Kill switch | **refermé** (`settings.description = '0'`) — défaut fail-safe rétabli |
| `php artisan serve` | **coupé** (PID 211255) — plus rien sur `:8000` |
| Post de démo | **post_id 30 conservé**, `pending_review`, user 56 — à traiter sur `/admin/automation` |
| Plafond du jour | 1/5 consommé le 2026-08-18 (les tentatives sur kill switch fermé n'ont rien écrit) |
| `.env` du Content Engine | présent, gitignoré, `chmod 600` — contient une copie du secret Laravel |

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

## Dernier lot fait — CE-Lot 2 (collecte)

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


## Prochain lot — CE-Lot 3 (LLM local Ollama)

Génération de brouillons à partir des `SourceItem` collectés, en JSON validé.
Lire la section « Personas éditoriales » ci-dessous AVANT de concevoir ce lot :
elle contraint la forme de l'abstraction (`PersonaProfile → génération`, pas un
agent unique en dur).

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

## Convention de reprise

À chaque reprise de session : lire ce fichier pour l'état, `CLAUDE.md` pour les
règles, `docs/CONTRACT.md` si on touche à l'envoi/signature. Ne pas re-deviner le
contexte.
