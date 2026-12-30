import { page } from '$app/state';
import { getLocale } from '#lib/paraglide/runtime.js';

/**
 * Loads the page anew when its data comes in another language, as after signing in, or once another
 * was chosen in another tab: the texts of the one already open are in its own (ADR-0016 §2). Not while
 * it shows something only this once or why a form was refused, or a task on it waits to be sent
 * (ADR-0019 §7): then once its data comes again.
 */
export function useLanguage() {
  $effect(() => {
    // An error page may come without the layout's data.
    const { language } = page.data as Partial<typeof page.data>;
    if (language === undefined || language === getLocale()) return;
    // A form's answer shows just after the data that comes with it.
    const loading = setTimeout(() => {
      const refused = page.form !== null && page.status >= 400;
      if (refused || document.querySelector('[data-shown-once], main[data-unsent]')) return;
      location.reload();
    });
    return () => {
      clearTimeout(loading);
    };
  });
}
