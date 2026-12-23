import { expect, it } from 'vitest';
import { startWorker } from './index';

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
