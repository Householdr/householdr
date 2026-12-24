import type { SubmitFunction } from '$app/forms';
import { m } from '#lib/paraglide/messages.js';

const statuses = {
  'signed-out': m['security.signed-out'],
  'not-found': m['security.not-found'],
  'passkey-removed': m['security.passkey-removed'],
  'passkey-not-found': m['security.passkey-not-found'],
  'account-deleted': m['children.account-deleted'],
};

/** The guardian's page of their children's devices: what a change did, and where the focus goes. */
export function useChildren(done: () => keyof typeof statuses | undefined) {
  /** Whose device or passkey the last change was about, where scripts run. */
  let changed = $state<string>();
  const headings: Record<string, HTMLElement | undefined> = $state({});

  /**
   * The button that was pressed leaves with its device or passkey, so the focus goes to the child's
   * heading rather than to the top of the page.
   */
  const keepFocus =
    (child: string): SubmitFunction =>
    () =>
    async ({ update }) => {
      changed = child;
      // Also after a refusal: another guardian may have signed the device out just before.
      await update({ refreshAll: true });
      headings[child]?.focus();
    };

  return {
    headings,
    keepFocus,
    /** The status message of `child`'s part (UI-12), or without scripts the one above them all. */
    statusOf: (child?: string) => {
      const last = done();
      return last && changed === child ? statuses[last]() : '';
    },
  };
}
