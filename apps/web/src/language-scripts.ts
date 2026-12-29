/**
 * The folder with the scripts of `language`, one of the app's, under `_app/immutable`. Browsers keep
 * what is in it forever, and its files have the names of the scripts they were made from: a change in
 * how they are made (`per-language.ts`) needs another name here, such as `nl-2` (ADR-0054 §1).
 */
export const scriptsFolder = (language: string) => language;

/** SvelteKit's entry, a node or a chunk; not an asset such as a style, the same in every language. */
const script = String.raw`/_app/immutable/(?=(?:entry|nodes|chunks)/)`;
const inScript = new RegExp(`(?<=["\`]${script})`, 'g');
const preloaded = new RegExp(`(?<=<link href="${script})`, 'g');
const imported = new RegExp(`(?<=import\\("${script})`, 'g');
/** A script in the page, from tag to tag as a browser reads them. */
const ownScript = /<script\b[^>]*>.*?<\/script\b[^>]*>/gis;

/** The `code` of a built script, asking for other scripts in `language`. */
export const codeInLanguage = (language: string, code: string) =>
  code.replace(inScript, `${scriptsFolder(language)}/`);

/**
 * A page asking for its scripts in `language` alone (ADR-0054 §2): in the tags that preload them, and
 * in the script that starts the app. What people wrote stays as it is, whatever it says: in the page
 * it can't open a tag, and in that script its quotes are escaped.
 */
export const pageInLanguage = (language: string, html: string) =>
  html
    .replace(preloaded, `${scriptsFolder(language)}/`)
    .replace(ownScript, (starts) => starts.replace(imported, `${scriptsFolder(language)}/`));
