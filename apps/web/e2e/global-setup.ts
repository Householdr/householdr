import { spawn, type ChildProcess } from 'node:child_process';
import { createECDH, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { serverDatabase } from '@householdr/auth/testing';
import type { FullConfig } from '@playwright/test';
import { expectMailServer, mailServer } from './mail';
import { addressHeader, protocolHeader } from './proxy';

/** The test server's terms (ADR-0021 §5, clarification), invented like all test data (TEST-8). */
export const termsUrl = 'https://householdr.example.org/terms';
/** And its privacy policy (ADR-0012 §9). */
export const privacyUrl = 'https://householdr.example.org/privacy';
/** And its accessibility statement (ADR-0011 §9). */
export const accessibilityUrl = 'https://householdr.example.org/accessibility';

/**
 * A second test server on the same database, which offers no two-factor, as its operator set no keys
 * for it (ADR-0021 §5). A cookie of the first is its own too: cookies ignore the port.
 */
export const withoutTwoFactorUrl = 'http://localhost:4174';

/**
 * Starts the test build (`pnpm build:test`) and the built worker on a fresh database, and returns
 * what stops them all after the run. Playwright's own web server would start before the database
 * exists. The tests add their own accounts to the database at `E2E_DATABASE_URL`, with the server's
 * key for two-factor secrets in `E2E_TOTP_KEY`, and read the worker's e-mails from Mailpit.
 */
export default async function startServer(config: FullConfig) {
  await expectMailServer();
  const origin = new URL(config.projects[0]?.use.baseURL ?? '');
  const database = await serverDatabase();
  process.env.E2E_DATABASE_URL = database.url;
  const totpKey = randomBytes(32).toString('base64');
  process.env.E2E_TOTP_KEY = totpKey;
  const settings = {
    ...process.env,
    DATABASE_URL: database.url,
    SESSION_SECRET: randomBytes(32).toString('base64'),
  };
  const serve = (at: URL, keys: Record<string, string>) =>
    spawn(process.execPath, ['build-test'], {
      cwd: new URL('..', import.meta.url),
      env: {
        ...settings,
        ORIGIN: at.origin,
        PORT: at.port,
        PROTOCOL_HEADER: protocolHeader,
        ADDRESS_HEADER: addressHeader,
        XFF_DEPTH: '1',
        // The tests never reach out to Have I Been Pwned; its answers are unit-tested (TEST-2).
        BREACHED_PASSWORD_CHECK: 'false',
        // Terms of its own, as our hosted service has, so the step that creates a household asks to
        // accept them (ADR-0007 §2, clarification); an instance without is unit-tested.
        TERMS_URL: termsUrl,
        TERMS_VERSION: '2026-10-01',
        PRIVACY_URL: privacyUrl,
        ACCESSIBILITY_URL: accessibilityUrl,
        // A VAPID key of its own, so the settings page offers push (ADR-0014 §7, clarification).
        VAPID_PUBLIC_KEY: vapidPublicKey(),
        ...keys,
      },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  // A key of its own for two-factor secrets, as every instance has (ADR-0017 §7).
  const server = serve(origin, {
    TOTP_ENCRYPTION_KEYS: `1:${totpKey}`,
    TOTP_ENCRYPTION_KEY_CURRENT: '1',
  });
  const keyless = new URL(withoutTwoFactorUrl);
  const keylessServer = serve(keyless, {});
  const worker = spawn(process.execPath, ['build/index.js'], {
    cwd: new URL('../../worker/', import.meta.url),
    env: {
      ...settings,
      ORIGIN: origin.origin,
      SMTP_HOST: mailServer.smtp.host,
      SMTP_PORT: String(mailServer.smtp.port),
      SMTP_USER: '',
      SMTP_REQUIRE_TLS: 'false',
      MAIL_FROM: 'Householdr <householdr@example.org>',
      // Any free port: the tests don't ask the worker's health.
      WORKER_HEALTH_PORT: '0',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const stopped = [server, keylessServer, worker].map((child) => once(child, 'exit'));
  const stop = async () => {
    for (const child of [worker, keylessServer, server]) if (child.exitCode === null) child.kill();
    await Promise.all(stopped);
    await database.close();
  };
  try {
    await Promise.all([
      ready(new URL('/health', origin), server),
      ready(new URL('/health', keyless), keylessServer),
      started(worker),
    ]);
  } catch (error) {
    await stop();
    throw error;
  }
  return stop;
}

/** Waits until `health` answers, for at most a minute, or fails if `server` stops first. */
async function ready(health: URL, server: ChildProcess) {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (server.exitCode !== null || server.signalCode !== null) {
      throw new Error('The test server stopped while starting.');
    }
    const response = await fetch(health).catch(() => undefined);
    if (response?.ok) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('The test server never answered.');
}

/** Waits until `worker` says it started, for at most a minute, or fails if it stops first. */
async function started(worker: ChildProcess) {
  if (!worker.stdout) throw new Error('No output from the worker.');
  const lines = createInterface({ input: worker.stdout, signal: AbortSignal.timeout(60_000) });
  let up = false;
  for await (const line of lines) {
    if (line.includes('"worker.started"')) {
      up = true;
      break;
    }
  }
  // Its later lines are read and dropped, so the worker never waits on a full pipe.
  worker.stdout.resume();
  if (!up)
    throw new Error('The worker stopped while starting (pnpm --filter @householdr/worker build).');
}

/** A fresh P-256 public key, as an instance's VAPID public key is set (.env.example). */
function vapidPublicKey() {
  const ecdh = createECDH('prime256v1');
  return ecdh.generateKeys().toString('base64url');
}
