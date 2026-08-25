# Automation API Contract — Content Engine ⇄ Automation Gateway

> **Projet :** La Plateforme du Portable
> **Interface :** contrat entre le `Content Engine` (machine externe) et l'`Automation Gateway` (intégré au projet Laravel).
> **Version du contrat :** `v1` — endpoint unique `/automation/v1`.
> **Statut :** figé pour le MVP. Une rupture de compatibilité donnerait un `/automation/v2` ; une **révision rétro-compatible** reste en `v1` et est datée et justifiée à l'endroit qu'elle modifie.
> **Révisions de la v1 :** §9 (convention de `posted_on`, clôture du Lot 3) — §8 (**attribution de source acceptée, persistée et affichée**, 2026-08-25).
> **Portée v1 :** publications texte uniquement. Aucune image, aucun autre type de contenu (§10).

---

## 0. Ce que ce document gèle

Ce contrat définit l'unique moyen par lequel le Content Engine dépose du contenu sur la plateforme. Il est la source de vérité de l'interface : le Content Engine et le Gateway peuvent être développés en parallèle à partir de ce seul document.

Rappels d'architecture (déjà décidés, non rediscutés ici) :

- Le Content Engine **n'écrit jamais** dans MySQL, n'utilise ni SSH ni Eloquent. Il ne connaît que cette API HTTPS.
- Le Gateway **valide, authentifie, plafonne, dédoublonne, puis délègue** à un service interne. Il ne réimplémente pas la Communauté.
- Toute publication passe d'abord par `pending_review` (validation humaine obligatoire pendant le MVP).
- Un kill switch peut refuser tout nouveau dépôt à tout moment.

---

## 1. Environnement & transport

| Élément | Valeur |
|---|---|
| Protocole | HTTPS uniquement |
| Base URL (prod) | `https://laplateformeduportable.<tld>/automation/v1` |
| Méthode d'appel | serveur-à-serveur (pas de navigateur, pas de CORS, pas de session, pas de cookie) |
| Encodage | `Content-Type: application/json`, UTF-8 |
| Fuseau serveur (prod) | **UTC** (`Etc/UTC`, confirmé). Toute logique interne raisonne en UTC. |
| Cron | `schedule:run` actif (confirmé) |
| Worker queue | actif via Supervisor (confirmé) |

Le préfixe `/automation` est servi hors du groupe `web` (ni CSRF, ni session, ni Inertia) et hors de `routes/api.php` (désactivé côté projet). Il n'est **pas** exposé au CORS : c'est volontaire.

---

## 2. Authentification — HMAC partagé

Le Gateway n'utilise ni session ni token Sanctum. Chaque requête est signée avec un secret partagé (HMAC-SHA256), aligné sur le seul motif machine-à-machine déjà éprouvé en production sur ce projet.

### 2.1 En-têtes obligatoires

| En-tête | Description |
|---|---|
| `X-Automation-Timestamp` | Horodatage Unix (secondes, UTC) de l'émission de la requête. |
| `X-Automation-Signature` | `sha256=<hmac hex>` (voir calcul ci-dessous). |
| `Idempotency-Key` | UUID **stable par contenu** (voir §3). Obligatoire. |
| `Content-Type` | `application/json` |

### 2.2 Calcul de la signature

```text
message   = timestamp + "." + rawBody
signature = hex( HMAC_SHA256( secret, message ) )
header    = "sha256=" + signature
```

- `rawBody` = **les octets exacts** du corps JSON transmis, avant toute resérialisation. Le Content Engine doit signer précisément ce qu'il envoie ; le Gateway vérifie sur le corps brut reçu, avant parsing.
- `secret` = valeur partagée, stockée en `.env` côté serveur (`AUTOMATION_SECRET`) et côté Content Engine. Jamais dans le dépôt, jamais dans le payload.
- Comparaison via `hash_equals` (temps constant).

### 2.3 Fenêtre anti-rejeu

La requête est rejetée (`401`) si `| now_utc − timestamp | > 300 s` (5 minutes). Le couple {fenêtre temporelle + `Idempotency-Key` unique en base} empêche le rejeu.

### 2.4 Résolution de l'auteur

Le payload porte un `agent_slug`, **jamais** un `user_id`. Le Gateway résout `agent_slug → user_id` via une whitelist en configuration (`config/automation.php`). Un `agent_slug` inconnu → `403`. Conséquence de sécurité : une clé compromise ne peut publier que sous les comptes automatisés whitelistés, jamais sous l'identité d'un membre réel.

---

## 3. Idempotence

Un renvoi réseau (timeout puis retry) ne doit jamais créer de doublon.

- Le Content Engine génère un `Idempotency-Key` **dérivé du contenu** (ex. `uuid5` d'un hash `url_source + template`), **pas** une valeur aléatoire par tentative. Deux tentatives d'envoi du même contenu portent la même clé ; deux contenus différents portent des clés différentes.
- Côté serveur, la clé est persistée dans `posts.automation_source_id` avec **contrainte `UNIQUE` en base**. C'est cette contrainte — et non une vérification applicative — qui garantit l'unicité sous concurrence.
- Si l'insertion viole l'unicité : le Gateway retrouve le post existant et répond `200` avec le même corps que la création initiale, en ajoutant `"duplicate": true`. Jamais une erreur.

---

## 4. Endpoints

### 4.1 `POST /automation/v1/posts`

Dépose une publication texte. Elle arrive en `pending_review` et attend la validation humaine.

**Requête**

```http
POST /automation/v1/posts
Content-Type: application/json
X-Automation-Timestamp: 1755454800
X-Automation-Signature: sha256=9a1f...c2
Idempotency-Key: 3f6b0c2e-5d41-53a7-9e10-8c2a7b19d4aa
```

```json
{
  "agent_slug": "lpdp-actu",
  "type": "post",
  "body": "Texte de la publication, déjà reformulé et prêt à publier.",
  "privacy": "public",
  "scheduled_at": "2026-08-18T09:00:00+02:00",
  "link": {
    "type": "product",
    "id": 1234
  },
  "source": {
    "url": "https://exemple.fr/article-original",
    "publisher": "Exemple",
    "license": "quote"
  },
  "meta": {
    "topic": "actualites",
    "model": "nom-du-modele-local",
    "generated_at": "2026-08-18T02:13:00Z"
  }
}
```

**Champs**

| Champ | Type | Requis | Règle |
|---|---|---|---|
| `agent_slug` | string | oui | Doit exister dans la whitelist config. Sinon `403`. |
| `type` | string | oui | **v1 : `"post"` uniquement.** Toute autre valeur → `422`. |
| `body` | string | oui | 1 à 5000 caractères (limite existante de la plateforme). |
| `privacy` | string | non | `public` \| `friends` \| `private`. Défaut `public`. |
| `scheduled_at` | string ISO 8601 | non | **Offset explicite obligatoire** (`+02:00` ou `Z`). Doit être dans le futur (UTC). Voir §5. Absent = pas de programmation ; publication immédiate à l'approbation. |
| `link.type` | string | non | `product` \| `prestation`. |
| `link.id` | integer | non | Réutilise `linked_id`. ⚠️ Pas de contrainte FK côté base : un `id` inexistant est accepté silencieusement et rendra simplement `linked_item: null` à l'affichage. Le Content Engine est responsable de la validité de l'`id`. |
| `source` | object | non | Attribution (§8). **Validé, persisté et affiché** depuis la révision du 2026-08-25. Reste **optionnel**. S'il est fourni, `source.publisher` **et** `source.url` sont exigés ensemble (l'un sans l'autre → `422`), `source.url` doit être une URL **`https://`** bien formée (≤ 2048 car.) — tout autre schéma (`http:`, `javascript:`, `data:`…) → `422` — et `source.publisher` fait 1 à 100 caractères. |
| `meta` | object | non | Métadonnées libres. Journalisées pour l'analyse post-test. |
| `media` | — | **interdit en v1** | Toute présence du champ `media` → `422`. |

**Réponse `201` (créé)**

```json
{
  "post_id": 123,
  "status": "pending_review",
  "scheduled_at": "2026-08-18T07:00:00Z",
  "duplicate": false
}
```

`scheduled_at` est **renvoyé normalisé en UTC** (`Z`), pour confirmer au Content Engine l'interprétation retenue par le serveur.

**Réponse `200` (rejeu idempotent)** — même corps, `"duplicate": true`.

---

### 4.2 `GET /automation/v1/health`

Permet au Content Engine de savoir, **avant de générer**, si le système accepte du contenu (kill switch) et combien de posts restent sous le plafond du jour. Réduit le gaspillage de génération LLM.

Signée de la même façon (HMAC + timestamp), sans `Idempotency-Key` (lecture seule).

**Réponse `200`**

```json
{
  "automation_enabled": true,
  "daily_cap": 5,
  "count_today": 2,
  "remaining_today": 3,
  "server_time_utc": "2026-08-18T02:05:00Z",
  "contract_version": "v1"
}
```

⚠️ **`contract_version` ne dit pas si le serveur persiste la source.** Il vaut `v1` avant comme après la révision du 2026-08-25 — c'est la conséquence directe d'une révision rétro-compatible : elle ne change pas la version. Un Gateway antérieur, qui ignore `source`, et un Gateway à jour, qui la persiste, sont donc **indiscernables par l'API**. Voir §8.4 : c'est l'ordre de déploiement qui protège, pas une négociation.

Si `automation_enabled` est `false`, le Content Engine ne doit rien envoyer (un `POST` renverrait `503`).

---

## 5. Gestion du temps (normatif)

Le fuseau est le piège numéro un de ce projet (`config/app.php` figé sur `Asia/Dhaka`). Règles impératives :

1. **Entrée.** `scheduled_at` doit porter un offset explicite. Le Gateway le parse en respectant cet offset, puis le convertit en UTC pour le stockage. Le Gateway ne s'appuie **jamais** sur `config('app.timezone')` pour interpréter une date entrante.
2. **Stockage.** `scheduled_at` est stocké en UTC.
   > ⚠️ **Correction apportée à l'implémentation (Lot 3c).** La version initiale de ce point affirmait que *toutes* les dates internes, `posted_on` compris, étaient en UTC. **C'est faux pour `posted_on`** : `PostPublisher` l'écrit via `now()`, donc en heure de mur de `config('app.timezone')` — `Asia/Dhaka` (UTC+6) sur ce projet. Vérifié en base : `posted_on = 12:22` alors qu'UTC valait `06:22`.
   >
   > Conséquence directe : un `COALESCE(scheduled_at, posted_on)` comparé à une borne unique mélange deux fuseaux distants de 6 h et impute au mauvais jour civil tout dépôt fait après 18 h UTC. Le comptage du plafond (§7) ne fait donc **pas** de `COALESCE` : il compare chaque colonne à la même borne temporelle *rendue dans son propre fuseau de stockage*, le rendu étant calculé depuis `config('app.timezone')` (aucun décalage de 6 h codé en dur — l'ensemble reste juste le jour où ce réglage passera à UTC).
3. **Comparaison.** La commande de publication compare en UTC via `UTC_TIMESTAMP()` (indépendant de la session MySQL), **pas** `NOW()` ni un `Carbon::now()` PHP naïf (qui vaudrait Asia/Dhaka). Cette règle reste entièrement valable après la correction du point 2 : elle porte sur `scheduled_at`, qui est bien en UTC. Seule l'ÉCRITURE de `posted_on` change de convention (voir §9).
4. **Sortie.** Toute date renvoyée par l'API est en UTC, suffixe `Z`.

> **Note d'implémentation (footgun Laravel).** Le cast `datetime` d'Eloquent applique `config('app.timezone')` à la lecture/écriture. Pour `scheduled_at`, écrire une chaîne UTC `Y-m-d H:i:s` sans passer par un cast app-timezone, ou comparer exclusivement en SQL. Ne pas matérialiser `scheduled_at` via un Carbon casté en app-timezone.

> **Dette connexe, hors périmètre de ce contrat.** Le `Asia/Dhaka` en dur provoque déjà, en prod, un décalage de **6 h** dans le calcul de `feed_score` (mélange date PHP / `NOW()` SQL). C'est un bug d'ordonnancement du feed préexistant, indépendant de l'automatisation, à corriger séparément (`config/app.php` → `UTC` alignerait tout, serveur et DB étant déjà en UTC).

---

## 6. Codes de réponse

| Code | Signification | Action recommandée du Content Engine |
|---|---|---|
| `201` | Créé, en `pending_review`. | Marquer le contenu comme déposé. |
| `200` | Rejeu idempotent (`duplicate: true`). | Traiter comme un succès, ne pas réémettre. |
| `400` | JSON invalide ou `Idempotency-Key` manquant. | Bug d'émission : corriger, ne pas retenter tel quel. |
| `401` | Signature invalide ou horodatage hors fenêtre (300 s). | Vérifier secret / horloge (synchro NTP). |
| `403` | `agent_slug` inconnu. | Corriger la whitelist / le slug. |
| `422` | Échec de validation métier (`body` trop long, `type` ≠ `post`, `media` présent, `scheduled_at` dans le passé, `link.type` invalide…). | Corriger le contenu, ne pas retenter à l'identique. |
| `429` | Plafond journalier atteint. `Retry-After` fourni. | Reporter l'émission après la fenêtre indiquée. |
| `503` | Kill switch actif. | Ne plus émettre jusqu'à réactivation ; re-tenter possible plus tard. |

Distinction voulue : `429`/`503` = « réessaie plus tard » (réémission sûre grâce à l'idempotence) ; `4xx` restants = « ne réémets pas sans corriger ».

---

## 7. Limitation de débit & plafond dur

Deux protections distinctes :

**a) Throttle réseau brut** — `throttle:20,1` (20 req/min) en amont de tout traitement. Protège contre les rafales et les erreurs d'émission.

**b) Plafond dur journalier** — protège la Communauté d'un débordement du moteur local, indépendamment du kill switch.

- Défaut : **5 publications automatisées / jour** (`config('automation.daily_cap')`).
- Compté **en base**, dans la même transaction que l'insertion (un `COUNT` puis `INSERT` non transactionnels laisseraient passer deux requêtes concurrentes).
- Le comptage porte sur la **date de publication effective** : `COALESCE(scheduled_at, posted_on)`. Compter les posts programmés est indispensable — sinon le Content Engine pourrait déposer 200 posts datés de demain en une nuit sans jamais toucher le plafond du jour.
- Frontière du jour civil : `config('automation.cap_timezone')`, défaut `Europe/Paris` (fuseau de l'audience), calculée explicitement — jamais `Asia/Dhaka`.
- Dépassement → `429` + `Retry-After`.

---

## 8. Attribution de source & traçabilité

> **Révision du 2026-08-25 — rétro-compatible, sans changement de version.**
> `source.publisher` et `source.url` passent de « journalisés » à **validés,
> persistés et affichés**. Le feed rend « Source : *Publisher* » en lien
> cliquable, au lieu de l'URL brute que le Content Engine collait en fin de
> `body`.

### 8.0 Pourquoi une révision, et pas un `/automation/v2`

Deux raisons, dans cet ordre.

**1. Il n'existe aucun mécanisme pour signaler une version.** Ni en-tête, ni
champ de payload : le préfixe d'URL en tient seul lieu. Ouvrir un `/v2`
reviendrait donc à changer une URL de configuration des deux côtés, pour un
champ qui figurait déjà au contrat §4.1 et que le Content Engine envoyait déjà.

**2. Rien de ce qui fonctionnait ne cesse de fonctionner.** `source` reste
optionnel ; un dépôt sans `source` se comporte exactement comme avant, corps
rendu à l'octet près.

**La nuance, assumée et bornée.** La validation refuse désormais en `422` des
`source` malformées que le Gateway acceptait auparavant :

| Payload `source` | Avant | Après |
|---|---|---|
| `{"publisher":"Frandroid","url":"http://…"}` | `201`, **ignoré** | `422` |
| `{"publisher":"Frandroid"}` (sans url) | `201`, **ignoré** | `422` |
| `{"url":"https://…"}` (sans publisher) | `201`, **ignoré** | `422` |
| `{"publisher":"<300 caractères>","url":"https://…"}` | `201`, **ignoré** | `422` |
| `{"publisher":"Attaquant","url":"javascript:…"}` | `201`, **ignoré** | `422` |

La colonne « Avant » est ce qui rend cette liste acceptable : ces payloads ne
produisaient **rien** — ni colonne, ni affichage, ni journal exploitable. Refuser
ce qui était jeté est un **durcissement**, pas une régression : aucun appelant ne
perd un comportement dont il bénéficiait. Le refus est aussi strictement
circonscrit au champ fautif — le même dépôt, privé de sa `source` malformée, est
accepté et donne exactement le même post.

### 8.1 Attribution visible (persistée)

- Le Content Engine envoie `source.publisher` et `source.url`. Ils sont écrits
  dans `posts.source_publisher` et `posts.source_url`, et rendus par le feed sous
  la forme d'un lien : « Source : **Publisher** », où *Publisher* pointe vers
  `source.url`.
- **Champs solidaires :** `publisher` et `url` sont exigés ensemble. L'un sans
  l'autre → `422` (un lien sans libellé, ou un libellé sans lien, n'a pas de sens
  à l'affichage).
- **`source.url` doit être `https://`.** Le Gateway valide le schéma **avant
  stockage** ; le service d'affichage le revalide **avant de servir la donnée**,
  et le composant une troisième fois **avant de rendre le `<a>`** (défense en
  profondeur). Toute autre valeur — `http:`, `javascript:`, `data:`, URL
  malformée — est rejetée en `422` et **rien n'est stocké**. `https` seul plutôt
  que `http(s)` : l'exigence est gratuite pour un éditeur de presse en 2026, et
  elle donne un invariant unique et non ambigu à chaque étage.
- **Rendu sécurisé (non négociable) :** le libellé est rendu par **interpolation
  échappée** (jamais `v-html`) et le `<a>` porte `target="_blank"` +
  `rel="noopener noreferrer"`.
- `source` reste **optionnel** : un post sans source a ses deux colonnes à `NULL`
  et n'affiche **rien** (pas de « Source : » vide). C'est l'état de tous les
  posts humains et de tous les dépôts antérieurs à cette révision.

### 8.2 La source quitte le `body`

Avant cette révision, l'attribution visible était de la responsabilité du Content
Engine, **dans `body`** : une ligne « Source : Exemple — url » collée en fin de
texte. Elle n'y est plus — elle voyage en champ structuré et la plateforme la
rend elle-même.

⚠️ **Le serveur ne dédoublonne pas** — il n'inspecte, ne nettoie ni ne réécrit
`body`, jamais. C'est un non-choix assumé, pas un oubli : détecter « une ligne de
source » dans du texte libre demanderait de deviner un format que rien n'impose,
et se tromperait aussi bien en laissant passer un doublon qu'en amputant un corps
légitime. Le corps est rendu à l'octet près, tel qu'il a été déposé.

**La non-duplication est garantie par la SÉQUENCE, pas par du code serveur :**

| Lot | Côté | Effet |
|---|---|---|
| **1a** | Laravel | Réception, stockage et affichage de la source structurée. L'affichage est conditionnel : **rien n'est rendu tant qu'il n'y a rien de structuré**. |
| **1b** | Content Engine | **Bascule atomique** — envoyer `source` **et** cesser de l'écrire dans `body`, dans le même lot. |

Entre les deux, le moteur continue de mettre la source dans le corps sans envoyer
l'objet : les colonnes restent `NULL`, aucune ligne n'est rendue, l'affichage est
**strictement identique** à celui d'avant le lot 1a. Il n'existe donc aucune
fenêtre où les deux coexistent, à condition que le lot 1b reste atomique :
envoyer `source` sans retirer la ligne du corps produirait le doublon.

### 8.3 Traçabilité technique (inchangée)

- Les objets `source` et `meta` restent **journalisés** côté serveur (log
  applicatif) avec le `post_id` et l'`Idempotency-Key`, pour l'analyse post-test.
  La journalisation n'est pas remplacée par la persistance : elle la double, et
  elle seule couvre `meta` et les dépôts refusés.
- `source.license` reste **déclaratif et non persisté** : information éditoriale
  (ex. `quote`), pas un contrôle technique. Le champ trace l'intention, il
  n'absout de rien.

### 8.4 ⚠️ L'ordre de déploiement, seule protection

Une révision rétro-compatible ne change pas `contract_version` : `/health`
annonce `v1` avant comme après. Un Gateway antérieur, qui **ignore** `source`, et
un Gateway à jour, qui la **persiste**, sont donc **indiscernables par l'API** —
le premier répond `201` sans broncher.

Conséquence directe, à respecter au déploiement :

> **Le lot 1a (Laravel) doit être en production AVANT que le lot 1b (Content
> Engine) n'y soit activé.**

Dans l'ordre inverse, le moteur enverrait un corps sans attribution à un Gateway
qui jette `source` : le post paraîtrait **sans aucune source**, ni en texte ni en
lien, et **rien ne le signalerait** — ni erreur, ni journal. C'est le seul mode de
panne de ce changement, et aucune réponse d'API ne peut le rattraper.

Rappel opérationnel : `deploy_production` ne joue pas les migrations. Celle qui
crée `posts.source_publisher` / `source_url` est à passer à la main **avant**
d'activer le moteur.

---

## 9. Cycle de vie d'une publication

```text
[Content Engine]  POST /automation/v1/posts
        │
        ▼
[Gateway]  throttle → HMAC → kill switch → quota → validation
        │
        ▼
  status = 'pending_review'            ← invisible du feed (les lecteurs filtrent status='1')
  automation_source_id = <clé>
  scheduled_at = <UTC ou null>
        │
        ▼
[Admin humain]  /admin/automation      approuver / éditer / rejeter
        │
        ├─ scheduled_at futur  → status = 'scheduled'
        └─ sinon               → status = '1', posted_on = <convention PostPublisher>  (immédiat)
        │
        ▼
[Cron]  posts:publish-scheduled  (everyFiveMinutes)
        UPDATE posts SET status='1', posted_on = <convention PostPublisher>
        WHERE status='scheduled' AND scheduled_at <= UTC_TIMESTAMP()
        │
        ▼
[Feed]  status='1' → le post apparaît. posted_on = date de publication réelle.
```

Point clé : `posted_on` est écrit **au moment de la publication effective**, pas à la réception du dépôt. C'est ce qui garantit un affichage « il y a X min » et un `feed_score` corrects, sans toucher aux lecteurs existants du feed.

> ⚠️ **Amendement (décision prise à la clôture du Lot 3).** La version initiale de cette section faisait écrire `posted_on = UTC_TIMESTAMP()` par le cron. **Décision contraire retenue :** le cron du Lot 4 écrira `posted_on` dans la **même convention que `PostPublisher`**, c'est-à-dire l'heure applicative.
>
> Raison : `posted_on` est une colonne *partagée* avec toute la Communauté, écrite par le chemin humain depuis toujours. Y introduire de l'UTC pour les seuls posts automatisés ferait cohabiter **deux conventions dans une même colonne**, sans aucun moyen de savoir laquelle s'applique à une ligne donnée — ce qui casserait le comptage du plafond (§7) pour la moitié des lignes, et fausserait l'affichage « il y a X min » de 6 h sur les posts publiés par le cron.
>
> Le filtre de la commande, lui, reste `scheduled_at <= UTC_TIMESTAMP()` : `scheduled_at` est en UTC, la comparaison est donc correcte et indépendante de la session (§5.3).
>
> La bonne correction de fond — aligner `config/app.php` sur `UTC` — reste souhaitable et hors périmètre de ce contrat : elle rendrait les deux conventions identiques et supprimerait le problème à la source.

L'état `pending_review` / `scheduled` est porté par `posts.status` (varchar libre déjà en place) : aucune migration nécessaire pour l'invisibilité, les 6 lecteurs filtrant déjà `where('status','1')`.

---

## 10. Ce que la v1 n'accepte pas

Rejeté explicitement pour cadrer le test :

| Élément | Comportement v1 | Raison |
|---|---|---|
| `media` (image) | `422` | Décision : texte seul d'abord. Le risque juridique (reproduction d'images de presse) est écarté au coût le plus faible. La révision §8 ne l'ouvre PAS — elle ne porte que l'attribution de source. |
| `type` ≠ `post` | `422` | Événements, stories, flips, vidéos hors périmètre (voir dossier d'audit). |
| Commentaires, likes, follows, messages | non exposés | Simuleraient une interaction sociale et déclencheraient des notifications vers des humains. Ligne rouge produit. |
| Création de groupe / album | non exposé | Gouvernance (un bot admin de groupe) ou intérêt éditorial nul. |

---

## 11. Sécurité — synthèse

| Menace | Mitigation |
|---|---|
| Clé HMAC compromise | Kill switch + plafond dur + `agent_slug` en whitelist (pas de publication sous un membre réel) + rotation du secret. |
| Rejeu | Fenêtre 300 s + `UNIQUE` sur `automation_source_id`. |
| Doublons sous concurrence | Contrainte `UNIQUE` en base (pas un `exists()` applicatif). |
| Usurpation d'identité | Auteur résolu depuis la whitelist, jamais depuis un `user_id` client. |
| Surface publique non authentifiée | Empilement `throttle → HMAC → kill switch → quota` avant toute écriture. |
| XSS | `body` rendu par interpolation échappée côté front (pas de `v-html`). Ne pas introduire de rendu HTML/markdown brut. |
| Injection de schéma dans un `href` (`javascript:`, `data:`) via `source.url` | Trois barrières indépendantes : `https` exigé à la validation **avant stockage**, revalidé par le service d'affichage **avant d'être servi**, revalidé par le composant **avant de rendre le `<a>`**. Une URL qui échoue n'est pas rendue « sans lien » : elle est traitée comme une absence de source. |
| Fuite de `window.opener` / `Referer` via le lien de source | `rel="noopener noreferrer"` sur le `<a>`, avec `target="_blank"`. |

---

## 12. Versionnement & évolution

- Le préfixe de version (`/automation/v1`) est dans l'URL. Toute rupture de compatibilité → `/automation/v2`.
- **Il n'existe aucun autre mécanisme de version** : ni en-tête, ni champ de payload. Un client ne peut pas déclarer ce qu'il parle, et le serveur ne peut pas négocier. C'est ce qui rend le préfixe d'URL structurant — et ce qui fait qu'une révision rétro-compatible **doit** rester au même préfixe, sous peine de faire changer une URL de configuration des deux côtés pour rien.
- **Révision vs rupture — le critère retenu.** Une révision garde le préfixe si tout ce qui *produisait un effet* continue de le produire. Un durcissement de validation sur un champ jusqu'ici **ignoré** est une révision : ce qui est refusé aujourd'hui ne faisait rien hier. Une rupture, elle, retire ou modifie un comportement dont un appelant bénéficiait.
- **Le prix d'une révision, à connaître :** elle ne change pas `contract_version`, donc `/health` ne permet pas de savoir si le serveur l'a déjà. Quand une révision exige que le client change en même temps — comme celle de §8 — c'est **l'ordre de déploiement** qui protège, et lui seul (§8.4).
- Ajouts envisagés pour une v2, **hors périmètre du présent contrat** : support `media` (image, via récupération d'URL durcie anti-SSRF déjà présente côté serveur), types additionnels, badge « compte officiel » sur le profil.
- Le champ `contract_version` de `/health` permet au Content Engine de vérifier l'alignement de version — pas l'état d'une révision (§4.2).

---

## 13. Points laissés au produit (n'affectent pas l'interface)

Ces décisions peuvent évoluer sans changer ce contrat :

- Valeur exacte du plafond (`3` ou `5`) et fuseau de la frontière de jour.
- `verified_at` du compte automatisé (affiche sinon `role='visiteur'`, pas de badge ✓).
- Traitement des commentaires humains reçus sur un post automatisé.
- Conservation ou purge des posts automatisés après le test (`automation_source_id IS NOT NULL` rend la purge triviale).
- Tension éditoriale fraîcheur (< 48 h) vs backfill de pré-lancement — question de contenu, pas d'interface.

---

## 14. Exemple bout-en-bout

Émission côté Content Engine (pseudo, pour illustrer la signature) :

```text
timestamp = 1755454800
body      = {"agent_slug":"lpdp-actu","type":"post","body":"...","scheduled_at":"2026-08-18T09:00:00+02:00"}
message   = "1755454800." + body
sig       = "sha256=" + hex(hmac_sha256(AUTOMATION_SECRET, message))

POST /automation/v1/posts
X-Automation-Timestamp: 1755454800
X-Automation-Signature: <sig>
Idempotency-Key: 3f6b0c2e-5d41-53a7-9e10-8c2a7b19d4aa
```

Réception attendue :

```json
{ "post_id": 123, "status": "pending_review", "scheduled_at": "2026-08-18T07:00:00Z", "duplicate": false }
```

Le même envoi rejoué (même `Idempotency-Key`) renvoie :

```json
{ "post_id": 123, "status": "pending_review", "scheduled_at": "2026-08-18T07:00:00Z", "duplicate": true }
```

> **Précision (Lot 3d).** `status` reflète l'état RÉEL du post **au moment du rejeu**, et non un `pending_review` figé. L'exemple ci-dessus montre un rejeu rapide, où le post est encore en attente — ce qui masque le cas général : un rejeu tardif (le Content Engine réémet après une longue panne) peut très bien trouver le post déjà validé par l'humain, donc `scheduled` ou `1`. Annoncer `pending_review` dans ce cas serait faux.
>
> « Même corps que la création » doit donc se lire **mêmes champs**, pas mêmes valeurs gelées. Côté serveur, création et rejeu passent par une construction de réponse unique, ce qui garantit que les deux ne peuvent pas diverger.

---

*Fin du contrat v1. Ce document est l'interface entre les deux projets ; le Gateway et le Content Engine s'y conforment sans se connaître autrement. Les révisions sont datées et justifiées à l'endroit qu'elles modifient ; une rupture, elle, donnerait un `/automation/v2`.*
