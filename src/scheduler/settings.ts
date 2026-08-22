import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

/**
 * Réglages de la couche temporelle (CE-Lot 5) — en configuration, pas en dur.
 *
 * Séparés de `config/pipeline.json` comme le pipeline l'était du scoring : le
 * pipeline dit COMBIEN on publie par exécution et à quel prix en GPU, le
 * scheduler dit QUAND on exécute et combien la journée en supporte. Deux
 * décisions indépendantes, deux fichiers.
 */

/** Un fuseau inconnu fait lever `Intl` — on préfère le savoir au chargement. */
function isKnownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export const SchedulerConfigSchema = z
  .object({
    _comment: z.string().optional(),
    /**
     * Cadence de veille (M), en heures — tant que le PC tourne.
     *
     * Mesurée depuis la FIN du cycle précédent, pas depuis son début : un cycle
     * dure ~1 minute (génération LLM comprise), et compter depuis la fin garantit
     * un vrai intervalle sans jamais pouvoir enchaîner deux cycles.
     */
    veille_interval_hours: z.number().positive(),
    /**
     * Seuil de rattrapage au démarrage (N), en heures.
     *
     * Le PC est éteint la nuit : au lancement du matin, l'écart depuis le dernier
     * cycle vaut la durée de l'extinction. Au-delà de N, on rattrape immédiatement
     * au lieu d'attendre un créneau. C'est ce qui remplace un cron nocturne, qui
     * ne se déclencherait jamais sur une machine éteinte.
     */
    startup_catchup_hours: z.number().positive(),
    /**
     * Plafond de posts déposés sur la JOURNÉE, tous cycles confondus.
     *
     * Ce n'est pas le plafond du Gateway (contrat §7), qui reste l'autorité et
     * répond 429. C'est le budget du moteur, tenu localement pour ne pas générer
     * ce qui se ferait refuser — le GPU, lui, est dépensé avant la réponse HTTP.
     */
    daily_post_cap: z.number().int().positive(),
    /**
     * Fuseau qui définit la FRONTIÈRE DU JOUR CIVIL du plafond.
     *
     * ⚠️ Doit être RIGOUREUSEMENT identique à `automation.cap_timezone` côté
     * Laravel (`config/automation.php`, `env('AUTOMATION_CAP_TIMEZONE')`, défaut
     * `Europe/Paris`). Les deux plafonds doivent être d'accord sur QUAND un
     * nouveau jour commence : sinon ils se désynchronisent chaque nuit, et le
     * moteur bloque des places que le Gateway accorderait encore.
     *
     * Ce n'est ni UTC, ni `Asia/Dhaka` (`config/app.php`), ni le fuseau de la
     * machine : c'est le fuseau de l'AUDIENCE. Aucune valeur par défaut ici —
     * un défaut silencieux est exactement ce qui laisserait la dérive s'installer.
     */
    cap_timezone: z
      .string()
      .min(1)
      .refine(isKnownTimeZone, { message: "cap_timezone n'est pas un fuseau IANA connu de cette installation Node." }),
  })
  .strict()
  .refine((c) => c.startup_catchup_hours >= c.veille_interval_hours, {
    message:
      'startup_catchup_hours doit être au moins égal à veille_interval_hours : en dessous, tout redémarrage relancerait un cycle et le seuil de rattrapage ne voudrait plus rien dire.',
  });

export type SchedulerConfig = z.infer<typeof SchedulerConfigSchema>;

export const DEFAULT_SCHEDULER_PATH = resolve(process.cwd(), 'config/scheduler.json');

export function loadSchedulerConfig(path = DEFAULT_SCHEDULER_PATH): SchedulerConfig {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`Configuration du scheduler introuvable : ${path}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (cause) {
    throw new Error(`Configuration du scheduler illisible (JSON invalide) : ${path} — ${(cause as Error).message}`);
  }

  const result = SchedulerConfigSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`Configuration du scheduler invalide : ${path}\n${result.error.message}`);
  }
  return result.data;
}

export const HOUR_MS = 3_600_000;
