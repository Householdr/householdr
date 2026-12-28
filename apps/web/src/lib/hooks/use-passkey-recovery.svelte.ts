import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { onTheWayBack } from '#lib/after-sign-in.js';
import { onMount } from 'svelte';
import { passkeysSupported } from '#lib/hooks/use-passkeys.svelte.js';
import { answerOf, creationOptionsOf } from '#lib/webauthn-json.js';

/**
 * Why no passkey was added: the endpoints' error codes, the browser made none, the device has one
 * already, or no clear answer came once it was sent.
 */
type Problem =
  | { error: 'expired' | 'needs-code' | 'incorrect-code' | 'failed' | 'exists' | 'unsure' }
  | { error: 'wait'; seconds: number };

/** The codes the endpoints answer with when they refuse. */
const refusals = ['expired', 'needs-code', 'incorrect-code', 'failed', 'wait'];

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
  /** The code typed, forgotten once the server took it: each works once. */
  let code = $state('');
  let recoveryCodes = $state.raw<string[] | null>(null);
  let added = $state(false);
  /** Whether the server asked for a code, also when the link came to need one after the page opened. */
  let codeAsked = $state(false);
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

  /**
   * Posts `body` to one of the endpoints; why it was refused is kept, and null returned. An answer
   * without one of the endpoints' own codes, such as a server error, is `unclear`.
   */
  async function post(path: string, body: unknown, unclear: 'failed' | 'unsure') {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (response.ok) return response;
    const refused = (await response.json().catch(() => null)) as Problem | null;
    problem = refused && refusals.includes(refused.error) ? refused : { error: unclear };
    if (['needs-code', 'incorrect-code', 'wait'].includes(problem.error)) codeAsked = true;
    attempts += 1;
    return null;
  }

  /** Has the browser make the passkey, once the code is taken where one is needed, and registers it. */
  async function recover() {
    if (busy) return;
    busy = true;
    problem = null;
    let sent = false;
    try {
      if (given && performance.now() - given.at > triedAgainFor) given = null;
      if (!given) {
        const at = performance.now();
        const started = await post('/reset-password/passkey/options', { code }, 'failed');
        if (!started) return;
        const answer = (await started.json()) as {
          options: PublicKeyCredentialCreationOptionsJSON;
          recoveryCodes?: string[];
        };
        given = { options: answer.options, at };
        code = '';
        // The last recovery code was used: ten new ones are saved first, and the button goes on.
        if (answer.recoveryCodes) {
          ({ recoveryCodes } = answer);
          return;
        }
      }
      const publicKey = creationOptionsOf(given.options);
      const credential = await navigator.credentials.create({ publicKey });
      if (!(credential instanceof PublicKeyCredential)) throw new Error('No passkey made.');
      // Once a passkey is sent, its challenge is used up, whatever comes of it.
      given = null;
      sent = true;
      const response = answerOf(credential);
      const finished = await post('/reset-password/passkey', { response }, 'unsure');
      if (!finished) return;
      const answer = (await finished.json()) as { recoveryCodes?: string[] };
      // The last recovery code was used in the link's place: ten new ones are saved first.
      if (answer.recoveryCodes) {
        ({ recoveryCodes } = answer);
        added = true;
        return;
      }
      // Every session ended, so the page's data loads anew.
      await goto(onTheWayBack(resolve('/sign-in?passkey=added'), page.url), { refreshAll: true });
    } catch (error) {
      // No answer came once it was sent; or the browser or the authenticator made none, as it was
      // cancelled, timed out or refused, or as the device already has one for the account.
      if (sent) problem = { error: 'unsure' };
      else if (error instanceof DOMException && error.name === 'InvalidStateError') {
        problem = { error: 'exists' };
      } else problem = { error: 'failed' };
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
    get code() {
      return code;
    },
    set code(typed) {
      code = typed;
    },
    get codeAsked() {
      return codeAsked;
    },
    /** Ten new recovery codes, once the last one was used (ADR-0030 §1). */
    get recoveryCodes() {
      return recoveryCodes;
    },
    /** Whether the passkey is added, and only the new recovery codes are left to save. */
    get added() {
      return added;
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
