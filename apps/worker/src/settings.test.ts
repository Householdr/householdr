import { expect, it } from 'vitest';
import { startWorker } from './index';

it('refuses to start with an origin that has anything after the host', async () => {
  await expect(
    startWorker({
      DATABASE_URL: 'postgres://localhost/householdr',
      WORKER_HEALTH_PORT: '0',
      ORIGIN: 'https://householdr.example.org/',
      SESSION_SECRET: 'a-secret-of-at-least-32-characters',
    }),
  ).rejects.toThrow('Set ORIGIN to an address with nothing after the host');
});

it('refuses to start with a session secret that is too short (SEC-1)', async () => {
  await expect(
    startWorker({
      DATABASE_URL: 'postgres://localhost/householdr',
      WORKER_HEALTH_PORT: '0',
      ORIGIN: 'https://householdr.example.org',
      SESSION_SECRET: 'too short',
    }),
  ).rejects.toThrow('Set SESSION_SECRET to at least 32 characters');
});

it.each(['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'])(
  'refuses to start with only %s of the three push settings (ADR-0014 §7, clarification)',
  async (name) => {
    await expect(
      startWorker({
        DATABASE_URL: 'postgres://localhost/householdr',
        WORKER_HEALTH_PORT: '0',
        ORIGIN: 'https://householdr.example.org',
        SESSION_SECRET: 'a-secret-of-at-least-32-characters',
        SMTP_HOST: 'localhost',
        SMTP_PORT: '25',
        MAIL_FROM: 'householdr@example.org',
        [name]: 'set',
      }),
    ).rejects.toThrow('Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT, or none');
  },
);
