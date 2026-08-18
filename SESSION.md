# Content Engine — SESSION.md

> État vivant du projet. Mis à jour à la fin de chaque lot.
> Pour le contexte figé (règles, frontière), voir `CLAUDE.md`.

## Situation générale

Le Content Engine est la partie « moteur IA » du projet. La partie « plateforme »
(l'Automation Gateway, côté Laravel) est **développée et testée**, mais **pas
encore déployée en prod** (choix assumé : on déploie tout ensemble quand le
moteur est prêt). Les deux communiquent via le contrat `docs/CONTRACT.md`.

Branche de travail actuelle : `feat/gateway-client`.

## Lots du Content Engine

| Lot | Description | État |
|---|---|---|
| CE-Lot 1 | Client Gateway minimal (signer + envoyer, sans IA) | ✅ d9bb731 |
| CE-Lot 2 | Collecte des sources (RSS → normalisation → dédup) | ⬜ |
| CE-Lot 3 | LLM local Ollama (génération de drafts, JSON validé) | ⬜ |
| CE-Lot 4 | Pipeline éditorial (collecte → filtre → génère → envoie) | ⬜ |
| CE-Lot 5 | Scheduling (collecte nocturne 02:00 + veille) | ⬜ |

## Dernier lot fait — CE-Lot 1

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

## Prochain lot — CE-Lot 2 (collecte)

Objectif : lire des sources (RSS/API autorisées), normaliser en un format interne
(`SourceItem` : id, source, title, url, excerpt, published_at, discovered_at,
hash), dédupliquer (URL identique OU hash identique → rejet). **Toujours sans
LLM.** Le but est un flux de sources propre et dédupliqué, prêt à alimenter la
génération du CE-Lot 3.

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
