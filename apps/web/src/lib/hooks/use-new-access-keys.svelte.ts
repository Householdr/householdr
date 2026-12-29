import type { SubmitFunction } from '$app/forms';
import { refreshAll } from '$app/navigation';

/**
 * Sends that the notice of new access keys was seen (ADR-0025 §2). Its form is the security page's, and
 * SvelteKit would go there after it: only loading this page again keeps whoever pressed it where they
 * are.
 */
export function useNewAccessKeys() {
  const seen: SubmitFunction =
    () =>
    ({ result, update }) =>
      result.type === 'success' ? refreshAll() : update();
  return { seen };
}
