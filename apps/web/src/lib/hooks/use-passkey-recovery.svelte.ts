import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { onMount } from 'svelte';
import { passkeysSupported } from '#lib/hooks/use-passkeys.svelte.js';

/** Why no passkey was added: the endpoints' error codes, or the browser made none. */
type Problem =
  | { error: 'expired' | 'needs-code' | 'incorrect-code' | 'failed' }
  | { error: 'wait'; seconds: number };

/**
 * How long a challenge is tried again for, when making the passkey was cancelled: a little under
 * the five minutes it works, so that a passkey made with it is still taken.
 */
const triedAgainFor = 4 * 60_000;

/**
 * Registers a new passkey with a reset link, with the browser's own WebAuthn (ADR-0010 §8, PRIN-4).
 * A browser without it is offered nothing, and the new password stays (PRIN-5).
 */
export function usePasskeyRecovery() {
  /** Null until the page runs in the browser. */
  let supported = $state<boolean | null>(null);
  let busy = $state(false);
  let problem = $state<Problem | null>(null);
  // Every failed attempt counts, so its error summary appears, and takes the focus, anew.
  let attempts = $state(0);
  /**
   * The challenge given, kept while no passkey was made with it, so that trying again needs no other
   * code: each works once.
   */
  let given = $state.raw<{ options: PublicKeyCredentialCreationOptionsJSON; at: number } | null>(
    null,
  );

  // Only a browser can tell, so the button appears once the page runs there.
  onMount(() => {
    supported = passkeysSupported();
  });

  /** Posts `body` to one of the endpoints; what it refused is kept, and null returned. */
  async function post(path: string, body: unknown) {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (response.ok) return response;
    problem = ((await response.json().catch(() => null)) as Problem | null) ?? { error: 'failed' };
    attempts += 1;
    return null;
  }

  /** Has the browser make the passkey, once `code` is taken where one is needed, and registers it. */
  async function recover(code: string) {
    if (busy) return;
    busy = true;
    problem = null;
    try {
      if (given && performance.now() - given.at > triedAgainFor) given = null;
      if (!given) {
        const at = performance.now();
        const started = await post('/reset-password/passkey/options', { code });
        if (!started) return;
        given = { options: (await started.json()) as PublicKeyCredentialCreationOptionsJSON, at };
      }
      const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(given.options);
      const credential = await navigator.credentials.create({ publicKey });
      if (!(credential instanceof PublicKeyCredential)) throw new Error('No passkey made.');
      // Once a passkey is sent, its challenge is used up, whatever comes of it.
      given = null;
      const response = credential.toJSON() as unknown;
      if (!(await post('/reset-password/passkey', { response }))) return;
      // Every session ended, so the page's data loads anew.
      await goto(resolve('/sign-in?passkey=added'), { refreshAll: true });
    } catch {
      // Cancelled, timed out, or refused by the browser or the authenticator; or no answer came.
      problem = { error: 'failed' };
      attempts += 1;
    } finally {
      busy = false;
    }
  }

  return {
    get supported() {
      return supported;
    },
    get problem() {
      return problem;
    },
    get attempts() {
      return attempts;
    },
    /** Whether the server took what it needs, and only the passkey is left to make. */
    get started() {
      return given !== null;
    },
    recover,
    /** Forgets the last problem, once the password form has its own to show. */
    clear() {
      problem = null;
    },
  };
}
