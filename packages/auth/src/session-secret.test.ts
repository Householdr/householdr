import { expect, it } from 'vitest';
import { sessionSecret } from './session-secret';

it('refuses a session secret under 32 characters, without repeating it (SEC-1, SEC-3)', () => {
  const short = 'k'.repeat(31);
  let refused: unknown;
  try {
    sessionSecret(short);
  } catch (error) {
    refused = error;
  }
  expect(String(refused)).toContain('Set SESSION_SECRET to at least 32 characters');
  expect(String(refused)).toContain('openssl rand -base64 32');
  expect(String(refused)).not.toContain(short);
  expect(sessionSecret(`${short}k`)).toBe(`${short}k`);
});
