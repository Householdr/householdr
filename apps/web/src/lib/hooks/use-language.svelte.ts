import { page } from '$app/state';

/**
 * Loads the page anew when its data comes in another language, as after signing in, or once another
 * was chosen in another tab: the texts of the one already open are in its own (ADR-0016 §2). That is
 * the one it first came in, as a browser that translates the page changes its `lang`. Not while it
 * shows something only this once or why a form was refused, or a task on it waits to be sent (ADR-0019
 * §7): then once its data comes again.
 */
export function useLanguage() {
  let shown: string | undefined;
  $effect(() => {
    // An error page may come without the layout's data.
    const { language } = page.data as Partial<typeof page.data>;
    shown ??= language;
    if (language === undefined || language === shown) return;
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
