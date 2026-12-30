import { onMount, tick } from 'svelte';
import { passkeysSupported } from '#lib/hooks/use-passkeys.svelte.js';
import { keepStep } from '#lib/kept-typed.js';
import { m } from '#lib/paraglide/messages.js';

/** Why a new password wasn't taken (ADR-0010 §2). */
export type PasswordRefusal = 'too-short' | 'too-long' | 'breached';

/** The same in words (CODE-13). */
export const passwordRefusals: Record<PasswordRefusal, () => string> = {
  'too-short': m['reset.too-short'],
  'too-long': m['reset.too-long'],
  breached: m['reset.breached'],
};

/**
 * How a new account will sign in (ADR-0010 §1): with a passkey, or with a password for whoever asks
 * for it, or whose browser can't make a passkey. `chosen` is what a form sent without JavaScript
 * comes back with.
 */
export function useWayIn(chosen: 'passkey' | 'password') {
  /** Whether the browser can make the passkey; unknown until the page runs there. */
  let supported = $state<boolean | null>(null);
  let way = $state(chosen);

  onMount(() => {
    supported = passkeysSupported();
    if (!supported) way = 'password';
  });

  keepStep('way-in', {
    at: () => (way === 'password' ? way : null),
    goTo: () => (way = 'password'),
  });

  return {
    get supported() {
      return supported;
    },
    get way() {
      return way;
    },
    /** Changes to the other one, and gives the focus to what `first` finds there (UI-7). */
    async choose(other: 'passkey' | 'password', first: () => HTMLElement | null | undefined) {
      way = other;
      await tick();
      first()?.focus();
    },
  };
}
