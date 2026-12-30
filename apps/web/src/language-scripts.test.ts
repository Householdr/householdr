import { describe, expect, it } from 'vitest';
import { codeInLanguage, pageInLanguage } from './language-scripts';

const start = '/_app/immutable/entry/start.js';
const inDutch = '/_app/immutable/nl/entry/start.js';

describe('the scripts a page asks for (ADR-0054 §2)', () => {
  it('are those of its language: what it preloads and what starts the app', () => {
    const page = (address: string) =>
      `<link href="${address}" rel="modulepreload"><script nonce="n">\n\timport("${address}").then(async () => {\n\t\tawait import("${address}");\n\t});\n</script>`;
    expect(pageInLanguage('nl', page(start))).toBe(page(inDutch));
  });

  it('leave its styles where they are', () => {
    const style = '<link href="/_app/immutable/assets/0.css" rel="stylesheet">';
    expect(pageInLanguage('nl', style)).toBe(style);
  });

  it.each([
    ['in the page', `<p>${start} "${start}" import("${start}") &lt;link href="${start}"</p>`],
    ['in an attribute', `<input value="${start}"><input value="import(&quot;${start}&quot;)">`],
    [
      'in the data that starts the app',
      `<script nonce="n">data: [{name:"${start}",note:"import(\\"${start}\\") \\u003Clink href=\\"${start}\\""}]</script>`,
    ],
  ])('leave what someone wrote as it is: %s', (_where, written) => {
    expect(pageInLanguage('nl', written)).toBe(written);
  });
});

it('a script asks for others in its language, whichever quotes it has', () => {
  expect(codeInLanguage('nl', `["${start}",\`${start}\`,"/_app/immutable/assets/0.css"]`)).toBe(
    `["${inDutch}",\`${inDutch}\`,"/_app/immutable/assets/0.css"]`,
  );
});
