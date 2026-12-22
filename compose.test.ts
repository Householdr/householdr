import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// compose.yaml passes each service only the settings it reads (ADR-0021 §5, ADR-0008 §9). Read as
// text: a block is a top-level key, or a service two spaces in under `services`, up to the next one.

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const compose = read('compose.yaml');
const settings = Array.from(
  read('.env.example').matchAll(/^([A-Z][A-Z0-9_]*)=/gm),
  (match) => match[1] ?? '',
);

/** compose.yaml's blocks by name: its top-level keys, and each service in place of `services`. */
function blocks() {
  const found = new Map<string, string>();
  const starts = Array.from(compose.matchAll(/^( {2})?([a-z][a-z-]*):/gm), (match) => ({
    index: match.index,
    name: match[2] ?? '',
    service: match[1] !== undefined,
  }));
  let inServices = false;
  starts.forEach((start, at) => {
    if (!start.service) inServices = start.name === 'services';
    if (start.name === 'services' || (start.service && !inServices)) return;
    const end = starts.slice(at + 1).find((next) => !next.service || inServices)?.index;
    found.set(start.name, compose.slice(start.index, end));
  });
  return found;
}

/** The blocks that mention `setting` at all, by anchor, by name or as a variable. */
const holders = (setting: string) =>
  [...blocks()]
    .filter(([, text]) => text.includes(setting))
    .map(([name]) => name)
    .sort();

/** Set in the images or built by compose.yaml itself, so not taken from .env. */
const notFromEnv = ['PORT', 'WORKER_HEALTH_PORT', 'DATABASE_URL', 'MIGRATION_DATABASE_URL'];

/** In .env.example, but deliberately not passed on to a self-hosted instance. */
const notPassedOn = [
  // A self-hosted instance runs without Flipt, on the flag registry's defaults (ADR-0015 §4).
  'FLIPT_URL',
  'FLIPT_CLIENT_TOKEN',
  'FLIPT_ENVIRONMENT',
  // Nothing reads it yet.
  'PRODUCT_EVENTS',
];

describe('compose.yaml', () => {
  it('passes on every setting of .env.example that a self-hosted instance uses', () => {
    const missing = settings.filter(
      (name) =>
        !notFromEnv.includes(name) &&
        !notPassedOn.includes(name) &&
        !compose.includes(`\${${name}`),
    );
    expect(missing).toEqual([]);
    for (const name of notPassedOn) expect(compose).not.toContain(name);
  });

  it("gives the owner's and the superuser's passwords only to the services that need them", () => {
    expect(blocks().get('migrate')).toContain('MIGRATION_DATABASE_URL');
    expect(holders('MIGRATION_DATABASE_PASSWORD')).toEqual(['configs', 'migrate', 'postgres']);
    expect(holders('MIGRATION_DATABASE_URL')).toEqual(['migrate']);
    expect(holders('POSTGRES_PASSWORD')).toEqual(['postgres']);
    // An anchor in a service could carry a password into another service without naming it there.
    const anchors = [...blocks()].filter(([, text]) => /[:-]\s+&[\w-]+/.test(text));
    expect(anchors.map(([name]) => name)).toEqual(['x-database-url']);
  });

  it('starts the web app and the worker only once the migrations have succeeded', () => {
    for (const name of ['web', 'worker']) {
      expect(blocks().get(name)).toMatch(/migrate:\n\s+condition: service_completed_successfully/);
    }
  });

  // Self-hosters run the PostgreSQL that CI tests against. Dependabot moves compose.yaml's
  // digest, but not the workflow's service containers: a bump fails here until both match.
  it("runs the PostgreSQL image of CI's service containers", () => {
    const image = /image: (postgres:\S+@sha256:[0-9a-f]{64})/g;
    const ours = Array.from(compose.matchAll(image), (match) => match[1]);
    const ci = Array.from(read('.github/workflows/pipeline.yml').matchAll(image), (m) => m[1]);
    expect(ours).toHaveLength(1);
    expect(ci.length).toBeGreaterThan(0);
    expect(new Set(ci)).toEqual(new Set(ours));
  });
});
