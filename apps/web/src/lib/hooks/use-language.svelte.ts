import { page } from '$app/state';

/**
 * Loads the page anew when its data comes in another language, as after signing in, or once another
 * was chosen in another tab: the texts and the `lang` of the one already open are in its own
 * (ADR-0016 §2). Not while it shows something only this once, or a task on it waits to be sent
 * (ADR-0019 §7): then once its data comes again.
 */
export function useLanguage() {
  $effect(() => {
    // An error page may come without the layout's data.
    const { language } = page.data as Partial<typeof page.data>;
    if (language === undefined || language === document.documentElement.lang) return;
    // A form's answer shows just after the data that comes with it.
    const loading = setTimeout(() => {
      if (!document.querySelector('[data-shown-once], main[data-unsent]')) location.reload();
    });
    return () => {
      clearTimeout(loading);
    };
  });
}
