import type { ClientInit } from '@sveltejs/kit/hooks';
import { baseLocale, isLocale, overwriteGetLocale } from './lib/paraglide/runtime.js';

/** The page stays in the language the server wrote it in, which its `lang` says (ADR-0008 §6). */
export const init: ClientInit = () => {
  overwriteGetLocale(() => {
    const { lang } = document.documentElement;
    return isLocale(lang) ? lang : baseLocale;
  });
};
