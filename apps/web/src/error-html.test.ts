import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// What a visitor gets when SvelteKit can't draw a page, such as for an error in `handle`: the words
// of `routes/+error.svelte`, in every maintained language as there is none to choose by, of which
// `static/error.css` leaves those for the status. It can't use messages, so its words are checked
// against them (UI-20), as is that it shows nothing of the error itself (ADR-0017 §3).

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const html = read('error.html');

describe('error.html', () => {
  it.each(['en', 'nl'])('says what the app’s own error page says, in %s', (language) => {
    const messages = JSON.parse(read(`../../../messages/${language}.json`)) as Record<
      string,
      string
    >;
    const section = new RegExp(`<section lang="${language}">(.*?)</section>`, 's').exec(html)?.[1];
    const words = section?.match(/[^<>]+(?=<\/(?:h1|p|a)>)/g);
    expect(words).toEqual(
      ['not-found-title', 'not-found', 'failed-title', 'failed', 'start'].map(
        (key) => messages[`error.${key}`],
      ),
    );
  });

  it('takes only the status from the error', () => {
    expect(html.match(/%sveltekit[^%]*%/g)).toEqual(['%sveltekit.status%']);
  });
});
