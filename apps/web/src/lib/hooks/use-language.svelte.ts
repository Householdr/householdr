import { afterNavigate } from '$app/navigation';
import { page } from '$app/state';

/**
 * Loads the page anew when the next one is in another language, as after signing in: the texts and the
 * `lang` of the one already open are in its own (ADR-0016 §2).
 */
export function useLanguage() {
  afterNavigate(() => {
    // An error page may come without the layout's data.
    const { language } = page.data as Partial<typeof page.data>;
    if (language !== undefined && language !== document.documentElement.lang) location.reload();
  });
}
