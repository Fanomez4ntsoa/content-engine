/**
 * Démonstration de bout en bout contre le Gateway local.
 *
 *   1. dépôt d'un contenu texte codé en dur          -> attendu 201, duplicate:false
 *   2. renvoi du MÊME contenu, MÊME Idempotency-Key  -> attendu 200, duplicate:true, même post_id
 *   3. appel de /health                              -> état de l'automatisation
 *
 * Lancement : npm run demo
 */
import { loadConfig, loadDotEnv } from './config.js';
import { GatewayClient, type DepositOutcome, type HealthOutcome } from './gateway-client.js';
import { idempotencyKeyForBody } from './idempotency.js';
import { buildPostPayload, type PostInput } from './contract.js';

function line(): void {
  console.log('─'.repeat(72));
}

async function main(): Promise<number> {
  loadDotEnv();
  const config = loadConfig();
  const client = new GatewayClient(config);

  console.log(`Gateway : ${config.gatewayUrl}`);
  console.log(`Agent   : ${config.agentSlug}`);

  // Contenu figé. Seul `meta.generated_at` varie d'une exécution à l'autre :
  // sans cela, le rawBody serait identique entre deux `npm run demo`, donc la
  // clé d'idempotence aussi, et l'étape 1 renverrait 200 dès la 2e exécution.
  const input: PostInput = {
    body:
        "Test Content Engine — lot 1 : dépôt d'un contenu texte via l'Automation Gateway. "
      + 'Aucune IA, aucune collecte : ce message valide uniquement le tuyau signé.',
    privacy: 'public',
    source: {
      url: 'https://laplateformeduportable.fr/',
      publisher: 'La Plateforme du Portable',
      license: 'quote',
    },
    meta: {
      topic: 'infrastructure',
      model: 'none',
      generated_at: new Date().toISOString(),
    },
  };

  // Sérialisation de contrôle, uniquement pour afficher la clé attendue :
  // le client refait la sienne à l'identique à partir du même payload.
  const expectedKey = idempotencyKeyForBody(JSON.stringify(buildPostPayload(input, config.agentSlug)));
  console.log(`Clé     : ${expectedKey}`);

  line();
  console.log('[1/3] Dépôt initial  — attendu : 201 created, duplicate:false');
  const first = await client.depositPost(input);
  if (first.kind !== 'created') {
    console.error(`  ÉCHEC — ${describe(first)}`);
    return 1;
  }
  console.log(`  OK  201 · post_id=${first.post.post_id} · status=${first.post.status} · duplicate=${first.post.duplicate}`);
  console.log(`      scheduled_at=${first.post.scheduled_at ?? 'null'}`);

  line();
  console.log('[2/3] Rejeu identique — attendu : 200 duplicate:true, même post_id');
  const second = await client.depositPost(input, first.idempotencyKey);
  if (second.kind !== 'duplicate') {
    console.error(`  ÉCHEC — ${describe(second)}`);
    return 1;
  }
  console.log(`  OK  200 · post_id=${second.post.post_id} · duplicate=${second.post.duplicate}`);
  if (String(second.post.post_id) !== String(first.post.post_id)) {
    console.error(`  ÉCHEC — post_id différent : ${first.post.post_id} puis ${second.post.post_id}`);
    return 1;
  }
  console.log('      post_id identique : idempotence confirmée.');

  line();
  console.log('[3/3] Health');
  const health = await client.health();
  if (health.kind !== 'ok') {
    console.error(`  ÉCHEC — ${describe(health)}`);
    return 1;
  }
  const h = health.health;
  console.log(`  OK  200 · automation_enabled=${h.automation_enabled} · contract_version=${h.contract_version}`);
  console.log(`      quota : ${h.count_today}/${h.daily_cap} utilisés, ${h.remaining_today} restants`);
  console.log(`      server_time_utc=${h.server_time_utc}`);

  line();
  console.log('Démonstration complète : les trois étapes ont réussi.');
  return 0;
}

function describe(outcome: DepositOutcome | HealthOutcome): string {
  if (outcome.kind !== 'error') {
    return `réponse inattendue à cette étape : HTTP ${outcome.status} (${outcome.kind})`;
  }
  const body = typeof outcome.body === 'string' ? outcome.body : JSON.stringify(outcome.body);
  return `[${outcome.code}] HTTP ${outcome.status} · ${outcome.message}\n      corps : ${body ?? '(vide)'}`;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
