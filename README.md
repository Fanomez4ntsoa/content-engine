# Content Engine

Worker Node.js/TypeScript **indépendant** du projet Laravel « La Plateforme du Portable ».
Il ne parle à la plateforme que par l'API HTTPS privée **Automation Gateway**, en requêtes
signées HMAC-SHA256. Aucun accès base de données, aucun SSH, aucun ORM.

**Où en est le projet.** Deux moitiés indépendantes, qui ne se parlent pas encore :

- **CE-Lot 1 — le tuyau.** Déposer un contenu texte signé sur le Gateway, lire son état.
- **CE-Lot 2 — la collecte.** Lire des flux RSS/Atom, normaliser en `SourceItem`, dédupliquer
  en SQLite. Aucun envoi, aucun LLM.

Le pont entre les deux (générer un contenu à partir d'une source, puis le déposer) appartient
aux CE-Lots 3 et 4. Voir `SESSION.md` pour l'état courant.

Contrat de référence : `docs/automation-api-contract.md` du projet Laravel (v1, figé).

## Prérequis

- Node LTS (≥ 20.11 ; développé sous 22.14)
- Le Gateway Laravel accessible (`php artisan serve` en local)

## Installation

```bash
npm install
cp .env.example .env   # puis renseigner les valeurs (voir ci-dessous)
```

`.env` est gitignoré. Aucun secret n'entre dans le dépôt.

| Variable | Valeur |
|---|---|
| `GATEWAY_URL` | Base du Gateway, préfixe de version inclus. Local : `http://127.0.0.1:8000/automation/v1` |
| `AUTOMATION_SECRET` | **Strictement identique** à `AUTOMATION_SECRET` du `.env` Laravel. Sinon 401. |
| `AUTOMATION_AGENT_SLUG` | `lpdp-actu` — doit être whitelisté dans `config/automation.php`. Sinon 403. |
| `GATEWAY_TIMEOUT_MS` | Optionnel, défaut `10000`. |

## Commandes

```bash
npm test         # tests unitaires (vitest) — aucun réseau requis
npm run demo     # CE-Lot 1 : dépôt réel contre le Gateway
npm run collect  # CE-Lot 2 : collecte réelle des flux vers storage/sources.db
npm run typecheck
```

## Le point critique : le corps brut

Le Gateway vérifie la signature sur `$request->getContent()`, c'est-à-dire les **octets
exacts** reçus, avant tout parsing. Le client sérialise donc le payload **une seule fois** :

```ts
const rawBody = JSON.stringify(payload);   // une seule fois
signatureHeader(timestamp, rawBody, secret);
fetch(url, { body: rawBody });             // la même chaîne, jamais l'objet
```

Une seconde sérialisation (ordre des clés, espaces, échappement Unicode) produirait des
octets différents de ceux signés → `401`. Le test
« envoie une CHAÎNE comme corps, et signe exactement cette chaîne » verrouille ce point :
il re-signe le corps réellement transmis à `fetch` et le compare à l'en-tête émis.

## Idempotence

`Idempotency-Key` est un **UUID v5 dérivé du rawBody** (namespace figé propre au projet) :

- même contenu → même clé → le Gateway répond `200 duplicate:true` sans créer de doublon ;
- contenu différent → clé différente → `201` ;
- aucun état à persister : la clé se recalcule à l'identique après un crash ou un timeout.

Le namespace `CONTENT_ENGINE_NAMESPACE` ne doit jamais changer : les clés déjà déposées
côté Gateway deviendraient irretrouvables.

## Structure

```
src/
  signature.ts       HMAC-SHA256 (crypto natif, zéro dépendance)
  idempotency.ts     UUID v5 dérivé du contenu
  contract.ts        Types + schémas zod du contrat v1
  config.ts          Lecture de .env (API native Node)
  gateway-client.ts  depositPost() / health()
  demo.ts            Démonstration bout en bout
  sources/           Collecte : format interne, flux, parsing, SQLite
  collect.ts         Collecte réelle
config/feeds.json    Liste des flux, éditable sans toucher au code
storage/             Base SQLite locale (gitignoré)
tests/
```

## Collecte (CE-Lot 2)

Les flux sont déclarés dans `config/feeds.json` — ajouter une source ne demande aucune
modification de code. Chaque flux est traité indépendamment : un site hors ligne, servant du
HTML ou un XML tronqué produit une ligne en erreur, et le tour continue.

La déduplication est **déléguée à SQLite** (contrainte `UNIQUE` sur le hash), jamais à une
comparaison applicative — même raisonnement que `automation_source_id` côté Gateway. Le hash
est un `SHA-256` de l'URL normalisée (paramètres de suivi, fragment et slash final retirés) :
relancer `npm run collect` ne réinsère rien.

## Codes de réponse

`fetch` ne lève rien sur 4xx/5xx : le client inspecte `response.status` explicitement.
Un `429` ou un `503` n'est **jamais** traité comme un succès.

| HTTP | `code` retourné | Sens |
|---|---|---|
| 201 | `created` | Déposé, en `pending_review` |
| 200 | `duplicate` | Rejeu idempotent, même `post_id` |
| 400 | `missing_idempotency_key` | Bug d'émission |
| 401 | `unauthorized` | Secret ou horloge (fenêtre 300 s) |
| 403 | `unknown_agent` | Slug hors whitelist |
| 422 | `validation_failed` | Payload refusé (`media`, `type`, `scheduled_at` passé…) |
| 429 | `rate_limited` | Plafond journalier |
| 503 | `automation_disabled` | Kill switch |
| — | `network_error` | Aucune réponse (status 0) |
| — | `contract_mismatch` | Réponse hors contrat |

## Garde-fous v1

- `media` est **refusé localement**, avant tout appel réseau : le Gateway répondrait 422.
- `body` borné à 1–5000 caractères côté client.
- `scheduled_at` exige un offset explicite (`+02:00` ou `Z`) — sans lui, le Gateway
  interpréterait la date en `Asia/Dhaka` et stockerait une heure fausse de 6 h.
