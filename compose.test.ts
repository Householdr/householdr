import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// compose.yaml passes each service only the settings it reads (ADR-0021 §5, ADR-0008 §9). Read as
// text: each service is the block under its name, two spaces in.

const compose = readFileSync(new URL('compose.yaml', import.meta.url), 'utf8');
const settings = Array.from(
  readFileSync(new URL('.env.example', import.meta.url), 'utf8').matchAll(/^([A-Z][A-Z0-9_]*)=/gm),
  (match) => match[1] ?? '',
);

/** The lines of service `name`, up to the next service or top-level key. */
function service(name: string) {
  const start = compose.indexOf(`\n  ${name}:\n`);
  if (start === -1) throw new Error(`No service ${name} in compose.yaml`);
  const rest = compose.slice(start + 1);
  const end = rest.slice(1).search(/\n(?: {2}[a-z-]+:|[a-z-]+:)\n/);
  return end === -1 ? rest : rest.slice(0, end + 1);
}

/** Set in the images or built by compose.yaml itself, so not taken from .env. */
const notFromEnv = ['PORT', 'WORKER_HEALTH_PORT', 'DATABASE_URL', 'MIGRATION_DATABASE_URL'];

describe('compose.yaml', () => {
  it('passes on every setting of .env.example', () => {
    const missing = settings.filter(
      (name) => !notFromEnv.includes(name) && !compose.includes(`\${${name}`),
    );
    expect(missing).toEqual([]);
  });

  it("never gives the web app or the worker the owner's password", () => {
    for (const name of ['web', 'worker']) {
      expect(service(name)).not.toContain('POSTGRES_PASSWORD');
      expect(service(name)).not.toContain('MIGRATION_DATABASE_URL');
    }
  });

  it('starts the web app and the worker only once the migrations succeeded', () => {
    for (const name of ['web', 'worker']) {
      expect(service(name)).toMatch(/migrate:\n\s+condition: service_completed_successfully/);
    }
  });
});
