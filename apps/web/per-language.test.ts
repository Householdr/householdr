import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkPage, inOneLanguage, marked, writeScripts } from './per-language';

// A set of the browser's scripts per language (ADR-0054). The build itself runs all of it, on a page
// of the built server; the browser follows the scripts in `e2e/language.e2e.ts`.

/** A message the way Paraglide compiles one. */
const message = `
const en_hello = () => 'Hello';
const nl_hello = () => 'Hallo';
export const hello = (inputs = {}, options = {}) => {
  const locale = experimentalStaticLocale ?? options.locale ?? getLocale()
  if (locale === "nl") return nl_hello(inputs)
  return en_hello(inputs)
};`;
const target = ['safari16.4'];
const built = marked(message, 'hello.js');

let client: string;
beforeEach(() => {
  client = mkdtempSync(join(tmpdir(), 'per-language-'));
  for (const folder of ['chunks', 'entry', 'assets']) {
    mkdirSync(join(client, '_app/immutable', folder), { recursive: true });
  }
  writeFileSync(join(client, '_app/immutable/chunks/a.js'), built);
  writeFileSync(join(client, '_app/immutable/entry/start.js'), 'import("../chunks/a.js");');
  writeFileSync(join(client, '_app/immutable/assets/a.css'), 'a{}');
  writeFileSync(join(client, 'service-worker.js'), 'worker');
});
afterEach(() => {
  rmSync(client, { recursive: true });
});

describe('marked', () => {
  it('stops the build when a message no longer picks its language as expected', () => {
    expect(() => marked('const locale = options.locale', 'hello.js')).toThrow(
      'hello.js no longer picks its language',
    );
  });
});

describe('inOneLanguage', () => {
  it('leaves only the texts of that language', () => {
    const nl = inOneLanguage('a.js', built, 'nl', target);
    expect(nl).toContain('Hallo');
    expect(nl).not.toContain('Hello');
    expect(inOneLanguage('a.js', built, 'en', target)).not.toContain('Hallo');
  });

  it('asks for scripts from its own folder, and for styles from where they are', () => {
    const asks = 'load(["/_app/immutable/chunks/a.js","/_app/immutable/assets/a.css"])';
    const nl = inOneLanguage('b.js', asks, 'nl', target);
    expect(nl).toContain('/_app/immutable/nl/chunks/a.js');
    expect(nl).toContain('/_app/immutable/assets/a.css');
  });

  it('stops the build when a script asks for one with every language in another way', () => {
    expect(() =>
      inOneLanguage('b.js', "load('./_app/immutable/chunks/a.js')", 'nl', target),
    ).toThrow('b.js asks for a script in every language');
  });
});

it('a copy has no newer syntax than the browsers the build is for (ADR-0011 §2)', () => {
  const code = 'export const f = (o) => { o.a ?? (o.a = 1); return o.a; };';
  expect(inOneLanguage('a.js', code, 'nl', ['es2020'])).not.toContain('??=');
});

describe('writeScripts', () => {
  it('writes every script once per language, and leaves the ones with all languages', () => {
    writeScripts(client, ['en', 'nl'], target);
    const read = (file: string) => readFileSync(join(client, '_app/immutable', file), 'utf8');
    expect(read('nl/chunks/a.js')).toContain('Hallo');
    expect(read('en/chunks/a.js')).toContain('Hello');
    expect(read('nl/entry/start.js')).toContain('../chunks/a.js');
    expect(read('chunks/a.js')).toBe(built);
  });

  it('leaves the service worker one file', () => {
    writeScripts(client, ['en', 'nl'], target);
    const files = readdirSync(client, { recursive: true, encoding: 'utf8' });
    expect(files.filter((file) => file.includes('service-worker'))).toEqual(['service-worker.js']);
    expect(readFileSync(join(client, 'service-worker.js'), 'utf8')).toBe('worker');
  });

  it('stops the build when no script has a message to fill in', () => {
    writeFileSync(join(client, '_app/immutable/chunks/a.js'), message);
    expect(() => {
      writeScripts(client, ['en', 'nl'], target);
    }).toThrow('No script has a message');
  });
});

describe('checkPage', () => {
  beforeEach(() => {
    writeScripts(client, ['en', 'nl'], target);
  });
  const check = (page: string) => () => {
    checkPage(page, client, ['en', 'nl']);
  };

  it('passes a page whose scripts are there in every language', () => {
    expect(
      check('</_app/immutable/en/entry/start.js>; import("/_app/immutable/en/chunks/a.js")'),
    ).not.toThrow();
  });

  it.each([
    ['asks for no scripts', '<p>Hello</p>', 'none found'],
    ['asks for those with every language', '"/_app/immutable/entry/start.js"', 'of one language'],
    [
      'asks for one with every language among others',
      '"/_app/immutable/en/entry/start.js" "/_app/immutable/chunks/a.js"',
      'not in /_app/immutable/en/',
    ],
    ['asks in another way', '"./_app/immutable/en/entry/start.js"', 'of one language'],
    ['asks for one that is missing', '"/_app/immutable/en/chunks/b.js"', 'not in'],
  ])('stops the build when a page %s', (_case, page, why) => {
    expect(check(page)).toThrow(why);
  });

  it('stops the build when a script is missing in another language alone', () => {
    rmSync(join(client, '_app/immutable/nl/chunks/a.js'));
    expect(check('"/_app/immutable/en/chunks/a.js"')).toThrow('not in /_app/immutable/nl/');
  });
});
