import { globSync, readFileSync } from 'node:fs';
import { keptTaskDays } from '@householdr/application';
import { languages } from '@householdr/domain';
import type { ManifestRoute } from '$app/manifest';
import { describe, expect, it } from 'vitest';
import { keptForm, keptKeys } from '#lib/kept-copy.js';
import { keptFiles, keptFor } from '#lib/not-connected.js';

// The page for when there is no connection (ADR-0019 §7, clarification). It is a file of its own in
// each language and can't use messages, so its words are checked against them (UI-20).

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** The app's routes, as the build gives them to the service worker. */
const filesOf = (name: string) =>
  new Set(
    globSync(`**/${name}`, { cwd: new URL('routes', import.meta.url) }).map(
      (file) => `/${file.slice(0, -name.length).replace(/\/$/, '')}`,
    ),
  );
const pages = filesOf('+page.svelte');
const endpoints = filesOf('+server.ts');
const routes = Array.from(pages.union(endpoints), (id) => ({
  id,
  page: pages.has(id),
  endpoint: endpoints.has(id),
})) as ManifestRoute[];

const keptOf = keptFor(routes, 'en');
const opening = (path: string, method = 'GET') =>
  keptOf({ method, mode: 'navigate', url: `https://app.example${path}` });

describe('the page for when there is no connection', () => {
  it.each(languages)('has the words of the messages in %s', (language) => {
    const messages = JSON.parse(read(`../../../messages/${language}.json`)) as Record<
      string,
      string
    >;
    const html = read(`../static/not-connected.${language}.html`);
    expect(html).toContain(`<html lang="${language}">`);
    const words = html.match(/[^<>]+(?=<\/(?:title|h1|p|a)>)/g) ?? [];
    expect(words.map((text) => text.trim().replaceAll(/[ \n]+/g, ' '))).toEqual(
      ['page-title', 'title', 'text', 'offer', 'old', 'waiting', 'again'].map((key) =>
        messages[`not-connected.${key}`]?.replace('{days}', String(keptTaskDays)),
      ),
    );
  });

  it('is kept with each file it asks for, and nothing else', () => {
    const html = read('../static/not-connected.en.html');
    const files = Array.from(html.matchAll(/(?:src|<link .*href)="(.+?)"/g), ([, file]) => file);
    expect(keptFiles('en')).toEqual(['/not-connected.en.html', ...files]);
  });

  it('reads what the app stores, in the same form and place (ADR-0050 §2)', () => {
    const script = read('../static/not-connected.js');
    expect(script).toContain(`const form = ${String(keptForm)};`);
    for (const key of Object.values(keptKeys)) expect(script).toContain(`'${key}'`);
  });

  it.each([
    ...['/', '/sign-in', '/sign-up/household', '/account', '/account?name=saved'],
    ...['/households/0198-a', '/households/0198-a/plan', '/households/0198-a/tasks/0198-b/'],
  ])('shows for %s', (path) => {
    expect(opening(path)).toBe('/not-connected.en.html');
  });

  it.each([
    ...['/api/v1/tasks', '/api/v1/tasks/0198-a/done', '/mcp', '/calendar/secret.ics'],
    ...[
      '/account/export',
      '/households/0198-a/live',
      '/households/0198-a/plan/__data.json',
      '/no-such-page',
    ],
  ])('never shows for %s, which is no page', (path) => {
    expect(opening(path)).toBeUndefined();
  });

  it('never shows for a link with a token', () => {
    // Every parameter that isn't known to be an ID, so a new kind of token fails here.
    const links = routes.flatMap(({ id }) =>
      /\[(?!(?:household|member|child|task|id)\])/.test(id) ? [id] : [],
    );
    expect(links).toContain('/reset-password/[token]');
    expect(links).toContain('/approve-device/[code]');
    for (const id of links) expect(opening(id.replace(/\[\w+\]/, 'secret')), id).toBeUndefined();
  });

  it('never shows for a form, or for what an open page asks', () => {
    expect(opening('/sign-in', 'POST')).toBeUndefined();
    for (const path of ['/account', '/households/0198-a/live', '/notification-settings/push']) {
      const url = `https://app.example${path}`;
      expect(keptOf({ method: 'GET', mode: 'cors', url })).toBeUndefined();
    }
  });

  it('gets its style, script and logo', () => {
    for (const file of ['/error.css', '/not-connected.js', '/logo.svg']) {
      const url = `https://app.example${file}`;
      expect(keptOf({ method: 'GET', mode: 'no-cors', url })).toBe(file);
    }
  });
});
