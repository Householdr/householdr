import { refreshAll } from '$app/navigation';
import { onMount } from 'svelte';
import { answerOf, creationOptionsOf, requestOptionsOf } from '#lib/webauthn-json.js';

/** Whether the browser makes and uses passkeys (WebAuthn). Only a browser can tell. */
export const passkeysSupported = () => typeof PublicKeyCredential !== 'undefined';

/**
 * Adds passkeys, signs in with them and confirms changes with them, with the browser's own WebAuthn
 * where the browser can (ADR-0010 §2, ADR-0028 §3, PRIN-4); elsewhere nothing is offered, and the
 * password stays (PRIN-5).
 */
export function usePasskeys() {
  /** Null until the page runs in the browser. */
  let supported = $state<boolean | null>(null);
  let busy = $state(false);
  let outcome = $state<
    'added' | 'not-added' | 'refused' | 'expired' | 'not-signed' | 'suspended' | null
  >(null);
  /** Whether a passkey was used last, but not accepted: the server never says why. */
  let notAccepted = $state(false);
  /** The change a passkey last didn't confirm, if it was one (ADR-0028 §3). */
  let failedChange = $state<string | null>(null);
  // Every failed attempt counts, so its error summary appears, and takes the focus, anew.
  let attempts = $state(0);

  // Only a browser can tell, so the buttons appear once the page runs there.
  onMount(() => {
    supported = passkeysSupported();
  });

  /** Posts `body` to one of the security page's passkey endpoints. */
  const post = (path: string, body?: unknown) =>
    fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });

  async function add() {
    if (busy) return;
    busy = true;
    outcome = null;
    // Once a passkey is sent, the confirmation to add one is used up, whatever comes of it.
    let sent = false;
    try {
      const started = await post('/security/passkeys/options');
      if (started.ok) {
        const publicKey = creationOptionsOf(
          (await started.json()) as PublicKeyCredentialCreationOptionsJSON,
        );
        const credential = await navigator.credentials.create({ publicKey });
        if (!(credential instanceof PublicKeyCredential)) throw new Error('No passkey made.');
        sent = true;
        const finished = await post('/security/passkeys', { response: answerOf(credential) });
        if (finished.ok) outcome = 'added';
        else outcome = finished.status === 403 ? 'expired' : 'refused';
      } else {
        // A 403: adding wasn't confirmed with a factor in the last five minutes (ADR-0028 §3).
        outcome = started.status === 403 ? 'expired' : 'not-added';
      }
      await refreshAll();
    } catch {
      // Cancelled, timed out, or refused by the browser or the authenticator; or no answer came.
      outcome = sent ? 'refused' : 'not-added';
    } finally {
      busy = false;
    }
  }

  /**
   * Has a passkey sign the challenge from `path`/options and sends it to `path`: to sign in, or to
   * confirm it's you. Says whether it signed in or confirmed.
   */
  async function sign(path: string) {
    if (busy) return false;
    busy = true;
    outcome = null;
    notAccepted = false;
    failedChange = null;
    try {
      const started = await post(`${path}/options`);
      if (!started.ok) throw new Error('No challenge.');
      const publicKey = requestOptionsOf(
        (await started.json()) as PublicKeyCredentialRequestOptionsJSON,
      );
      const credential = await navigator.credentials.get({ publicKey });
      if (!(credential instanceof PublicKeyCredential)) throw new Error('No passkey used.');
      const finished = await post(path, { response: answerOf(credential) });
      if (finished.ok) return true;
      const { error } = (await finished.json()) as { error?: string };
      notAccepted = error === 'failed';
      if (error !== 'suspended') throw new Error('Not accepted.');
      // The passkey was right, but its account can't be used (ADR-0018 §8, clarifications).
      outcome = 'suspended';
      return false;
    } catch {
      // Cancelled, timed out, refused by the authenticator, or not accepted.
      outcome = 'not-signed';
      attempts += 1;
      return false;
    } finally {
      busy = false;
    }
  }

  /**
   * Signs in with a passkey, then loads `next` in full: every page's data is the account's, as after
   * the password form (ADR-0008 §6), and `next` may be an address that only sends on, such as where
   * setting up a household resumes, which `goto` refuses.
   */
  async function signIn(next: string) {
    if (await sign('/sign-in/passkey')) location.assign(next);
  }

  /**
   * Confirms `change` with a passkey in place of the password (ADR-0028 §3): has one of the
   * account's passkeys answer a challenge for that change, and sends `form` with the answer. The
   * form's own fields must be valid first; its password and code are left out.
   */
  async function confirm(form: HTMLFormElement | null, change: string) {
    if (busy || !form) return;
    const left = [...form.querySelectorAll<HTMLInputElement>('[data-factor]')];
    for (const field of left) field.disabled = true;
    try {
      if (!form.reportValidity()) return;
      busy = true;
      outcome = null;
      failedChange = null;
      const started = await post('/security/factor', { change });
      if (!started.ok) throw new Error('No challenge.');
      const publicKey = requestOptionsOf(
        (await started.json()) as PublicKeyCredentialRequestOptionsJSON,
      );
      const credential = await navigator.credentials.get({ publicKey });
      if (!(credential instanceof PublicKeyCredential)) throw new Error('No passkey used.');
      const answer = form.elements.namedItem('factor-passkey');
      if (!(answer instanceof HTMLInputElement)) throw new Error('Nowhere to send the answer.');
      answer.value = JSON.stringify(answerOf(credential));
      // The form's data is read as it is sent, so the answer goes once, and the fields come back.
      form.requestSubmit();
      answer.value = '';
    } catch {
      // Cancelled, timed out, or refused by the authenticator.
      outcome = 'not-signed';
      failedChange = change;
      attempts += 1;
    } finally {
      for (const field of left) field.disabled = false;
      busy = false;
    }
  }

  return {
    get failedChange() {
      return failedChange;
    },
    get supported() {
      return supported;
    },
    get busy() {
      return busy;
    },
    get outcome() {
      return outcome;
    },
    /** Whether adding a passkey needs a new confirmation: the last one is used up, or too old. */
    get confirmationUsed() {
      return outcome === 'added' || outcome === 'refused' || outcome === 'expired';
    },
    get notAccepted() {
      return notAccepted;
    },
    get attempts() {
      return attempts;
    },
    add,
    sign,
    signIn,
    confirm,
    /** Forgets the last outcome, once another change has its own to show. */
    clear() {
      outcome = null;
      failedChange = null;
    },
  };
}
