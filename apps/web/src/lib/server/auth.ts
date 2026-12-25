import {
  checkBreachedPassword,
  stdoutLogger,
  systemClock,
  systemRandom,
} from '@householdr/adapters';
import { connect, jobQueue, logQueueErrors, type Random } from '@householdr/application';
import {
  counterKeys,
  createAuth,
  instanceOrigin,
  sessionSecret,
  totpKeys,
  type HouseholdSignUpContext,
  type PasswordResetContext,
  type Terms,
  type TotpKeys,
} from '@householdr/auth';
import { newestOf, released } from './whats-new';

type Environment = Record<string, string | undefined>;

/**
 * What signing in, sessions, password resets and signing up need, and the draws that decide the
 * order of the comparison game's pairs (ADR-0003 §3a, clarification).
 */
type AuthContext = PasswordResetContext & HouseholdSignUpContext & { random: Random };

let started: Promise<AuthContext> | undefined;

/**
 * What signing in, sessions, password resets and signing up need, from the instance's settings
 * (ADR-0008 §13): opened on first use, so an instance whose sign-in is still behind its flag runs
 * without a database (CODE-20).
 */
export function authContext(env: Environment = process.env): Promise<AuthContext> {
  started ??= start(env).catch((error: unknown) => {
    // A database that wasn't there yet may be there for the next request.
    started = undefined;
    throw error;
  });
  return started;
}

/**
 * Refuses a session secret that is too short as the server starts, not at the first request that
 * needs it. One that isn't set yet is no reason not to start: see `authContext`.
 */
export function checkSessionSecret(env: Environment = process.env) {
  if (env.SESSION_SECRET) sessionSecret(env.SESSION_SECRET);
}

/** Refuses an origin with anything after the host as the server starts, as `checkSessionSecret` does. */
export function checkOrigin(env: Environment = process.env) {
  if (env.ORIGIN) instanceOrigin(env.ORIGIN);
}

/**
 * Refuses a mistake in the settings of the TOTP keys as the server starts too, and never repeats a
 * key. Neither set is no mistake: the instance then offers no two-factor (ADR-0017 §7).
 */
export function checkTotpKeys(env: Environment = process.env) {
  totpKeysOf(env);
}

/**
 * The instance's own terms, which a new head, and someone creating their account through an
 * invitation, accept, if its operator set them: both settings, or neither (ADR-0021 §5; ADR-0010
 * §1; clarifications; .env.example).
 */
function termsOf(env: Environment): Terms | null {
  const { TERMS_URL: url, TERMS_VERSION: version } = env;
  if (!url && !version) return null;
  if (!url || !version)
    throw new Error('Set both TERMS_URL and TERMS_VERSION, or neither (.env.example).');
  return { url, version };
}

/**
 * The versioned keys that encrypt two-factor secrets (ADR-0017 §7; .env.example): both settings, or
 * neither. Without them nothing can encrypt or read those secrets, so two-factor can't be turned on,
 * and an instance where it never was runs as before (CODE-20).
 */
function totpKeysOf(env: Environment): TotpKeys | undefined {
  const { TOTP_ENCRYPTION_KEYS: keys, TOTP_ENCRYPTION_KEY_CURRENT: current } = env;
  if (!keys && !current) return undefined;
  if (!keys || !current) {
    throw new Error(
      'Set both TOTP_ENCRYPTION_KEYS and TOTP_ENCRYPTION_KEY_CURRENT, or neither (.env.example).',
    );
  }
  return totpKeys(keys, current);
}

async function start(env: Environment): Promise<AuthContext> {
  const [url, baseUrl, secret] = ['DATABASE_URL', 'ORIGIN', 'SESSION_SECRET'].map((name) => {
    const value = env[name];
    if (!value) throw new Error(`Set ${name} (.env.example).`);
    return value;
  }) as [string, string, string];
  instanceOrigin(baseUrl);
  sessionSecret(secret);
  const terms = termsOf(env);
  const keys = totpKeysOf(env);
  const logger = stdoutLogger();
  const { db, close } = await connect(url, (error) => {
    logger.error('database.connection-lost', {}, error);
  });
  const queue = await jobQueue(db, {
    onError: logQueueErrors({ logger, clock: systemClock }),
  }).start();
  // The queue's timers would keep a stopping server running; it stops with the server instead
  // (ADR-0008 §13).
  process.once('sveltekit:shutdown', () => {
    void queue.stop().then(close);
  });
  return {
    auth: createAuth({ db, baseUrl, secret, totpKeys: keys }),
    db,
    clock: systemClock,
    random: systemRandom,
    counterKey: counterKeys(secret),
    queue,
    logger,
    // On by default; off on an instance without outbound access (ADR-0010 §2, .env.example).
    checkBreach:
      env.BREACHED_PASSWORD_CHECK === 'false'
        ? undefined
        : (password: string) => checkBreachedPassword(password),
    terms,
    whatsNew: newestOf(released),
  };
}
