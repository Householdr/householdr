import { breakConnections, serverDatabase } from '@householdr/auth/testing';
import { describe, expect, it, vi } from 'vitest';
import { authContext, checkOrigin, checkSessionSecret } from './auth';

describe('authContext (ADR-0008 §13)', () => {
  it('names a missing setting, and tries again on the next request', async () => {
    await expect(authContext({})).rejects.toThrow('Set DATABASE_URL');
    await expect(authContext({ DATABASE_URL: 'postgres://localhost/householdr' })).rejects.toThrow(
      'Set ORIGIN',
    );
  });

  it('refuses an origin with anything after the host, at the start too', async () => {
    const settings = {
      DATABASE_URL: 'postgres://localhost/householdr',
      ORIGIN: 'https://householdr.example.org/',
      SESSION_SECRET: 'a-secret-of-at-least-32-characters',
    };
    const refused = 'Set ORIGIN to an address with nothing after the host';
    // With only one of the terms' settings, so that it never connects, whatever it says of these.
    await expect(authContext({ ...settings, TERMS_VERSION: '2026-10-01' })).rejects.toThrow(
      refused,
    );
    expect(() => {
      checkOrigin(settings);
    }).toThrow(refused);
    // Without one, the app starts: what needs it says so (CODE-20).
    checkOrigin({});
  });

  it('refuses a session secret that is too short, at the start too (SEC-1)', async () => {
    const settings = {
      DATABASE_URL: 'postgres://localhost/householdr',
      ORIGIN: 'https://householdr.example.org',
      SESSION_SECRET: 'too short',
    };
    const refused = 'Set SESSION_SECRET to at least 32 characters';
    await expect(authContext(settings)).rejects.toThrow(refused);
    expect(() => {
      checkSessionSecret(settings);
    }).toThrow(refused);
    // Without one, the app starts: what needs it says so (CODE-20).
    checkSessionSecret({});
  });

  it('takes the terms’ link and version together, or neither (ADR-0021 §5, clarification)', async () => {
    const settings = {
      DATABASE_URL: 'postgres://localhost/householdr',
      ORIGIN: 'https://householdr.example.org',
      SESSION_SECRET: 'a-secret-of-at-least-32-characters',
    };
    const both = 'Set both TERMS_URL and TERMS_VERSION, or neither';
    await expect(
      authContext({ ...settings, TERMS_URL: 'https://householdr.example.org/terms' }),
    ).rejects.toThrow(both);
    await expect(authContext({ ...settings, TERMS_VERSION: '2026-10-01' })).rejects.toThrow(both);
  });

  it('takes the TOTP keys together with the current version, or neither (ADR-0017 §7)', async () => {
    const settings = {
      DATABASE_URL: 'postgres://localhost/householdr',
      ORIGIN: 'https://householdr.example.org',
      SESSION_SECRET: 'a-secret-of-at-least-32-characters',
    };
    const both = 'Set both TOTP_ENCRYPTION_KEYS and TOTP_ENCRYPTION_KEY_CURRENT, or neither';
    await expect(authContext({ ...settings, TOTP_ENCRYPTION_KEYS: '1:a-key' })).rejects.toThrow(
      both,
    );
    await expect(authContext({ ...settings, TOTP_ENCRYPTION_KEY_CURRENT: '1' })).rejects.toThrow(
      both,
    );
    await expect(
      authContext({
        ...settings,
        TOTP_ENCRYPTION_KEYS: `1:${'a-key'.padEnd(43, '-')}`,
        TOTP_ENCRYPTION_KEY_CURRENT: '2',
      }),
    ).rejects.toThrow('Set TOTP_ENCRYPTION_KEY_CURRENT to a version in TOTP_ENCRYPTION_KEYS');
  });

  it('looks new passwords up among leaked ones unless told not to (ADR-0010 §2)', async () => {
    const { url, close } = await serverDatabase();
    const settings = {
      DATABASE_URL: url,
      ORIGIN: 'https://householdr.example.org',
      SESSION_SECRET: 'a-secret-of-at-least-32-characters',
    };
    try {
      for (const [setting, looksUp] of [
        [undefined, true],
        ['true', true],
        ['false', false],
      ] as const) {
        // The app keeps its first context: each setting starts the app anew.
        vi.resetModules();
        const app = await import('./auth');
        const context = await app.authContext({ ...settings, BREACHED_PASSWORD_CHECK: setting });
        await context.queue.stop();
        await context.db.$client.end();
        expect(context.checkBreach !== undefined).toBe(looksUp);
      }
    } finally {
      await close();
    }
  });

  it('logs a connection that breaks and an error of the queue, and goes on (CODE-3)', async () => {
    const { url, close } = await serverDatabase();
    const name = crypto.randomUUID();
    const context = await authContext({
      DATABASE_URL: `${url}&application_name=${name}`,
      ORIGIN: 'https://householdr.example.org',
      SESSION_SECRET: 'a-secret-of-at-least-32-characters',
    });
    const lines: string[] = [];
    let found = () => {};
    const lost = new Promise<void>((resolve) => (found = resolve));
    const written = vi.spyOn(process.stdout, 'write').mockImplementation((line) => {
      lines.push(String(line));
      if (String(line).includes('"event":"database.connection-lost"')) found();
      return true;
    });
    try {
      await breakConnections(name);
      await lost;
      // As pg-boss reports a worker's error: an object, whatever its types say.
      context.queue.emit('error', { message: 'unexpected', queue: 'a-queue' } as never);
      expect(lines.join('')).toMatch(/"message":"unexpected",.*"event":"queue.failed"/);
      expect((await context.db.execute('select 1 as one')).rows).toEqual([{ one: 1 }]);
    } finally {
      written.mockRestore();
      await context.queue.stop();
      await context.db.$client.end();
      await close();
    }
  });
});
