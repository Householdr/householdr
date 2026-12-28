import { onMount } from 'svelte';
import { getLocale } from '#lib/paraglide/runtime.js';
import { useHouseholdFields, type SetupField } from '#lib/hooks/use-household-fields.svelte.js';
import { passkeysSupported } from '#lib/hooks/use-passkeys.svelte.js';
import { answerOf, creationOptionsOf } from '#lib/webauthn-json.js';

/**
 * Fills in the first step of onboarding and creates the household with a passkey (ADR-0007 §2,
 * ADR-0010 §1, §3). The passkey is made with the browser's own WebAuthn (PRIN-4); a browser without
 * it can't create the household, which the page says.
 */
export function useHouseholdSetup(languages: readonly string[], chose: string | null) {
  // Before there is an account, values are written in the page's language alone (ADR-0008 §6).
  const household = useHouseholdFields(languages, getLocale(), chose);
  const { fields } = household;
  /** Whether the browser can make the passkey; unknown until the page runs there. */
  let supported = $state<boolean | null>(null);
  let busy = $state(false);
  let outcome = $state<'invalid' | 'expired' | 'not-created' | null>(null);
  let invalid = $state<SetupField[]>([]);
  // Every refused attempt counts, so its error summary appears, and takes the focus, anew.
  let attempts = $state(0);
  let recoveryCodes = $state.raw<string[] | null>(null);

  onMount(() => {
    supported = passkeysSupported();
  });

  /** Posts `body` to one of the step's endpoints. */
  const post = (path: string, body: unknown) =>
    fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  /** What an endpoint's refusal means for the page. */
  async function refused(response: Response) {
    const answer = (await response.json().catch(() => null)) as {
      error?: string;
      fields?: SetupField[];
    } | null;
    if (answer?.error === 'invalid') {
      outcome = 'invalid';
      invalid = answer.fields ?? [];
    } else if (answer?.error === 'expired') {
      outcome = 'expired';
    } else {
      outcome = 'not-created';
    }
    attempts += 1;
  }

  /**
   * Checks the fields on the server, has the browser make the passkey, then creates the household
   * with it and shows the new account's recovery codes, signed in.
   */
  async function create() {
    if (busy) return;
    busy = true;
    outcome = null;
    invalid = [];
    const body = { ...fields, weekStartDay: Number(fields.weekStartDay) };
    try {
      const started = await post('/sign-up/household/passkey/options', body);
      if (!started.ok) {
        await refused(started);
        return;
      }
      const publicKey = creationOptionsOf(
        (await started.json()) as PublicKeyCredentialCreationOptionsJSON,
      );
      const credential = await navigator.credentials.create({ publicKey });
      if (!(credential instanceof PublicKeyCredential)) throw new Error('No passkey made.');
      const finished = await post('/sign-up/household/passkey', {
        ...body,
        response: answerOf(credential),
      });
      if (!finished.ok) {
        await refused(finished);
        return;
      }
      ({ recoveryCodes } = (await finished.json()) as { recoveryCodes: string[] });
    } catch {
      // Cancelled, timed out, or refused by the browser or the authenticator.
      outcome = 'not-created';
      attempts += 1;
    } finally {
      busy = false;
    }
  }

  return {
    household,
    get supported() {
      return supported;
    },
    get outcome() {
      return outcome;
    },
    /** The fields the server refused. */
    get invalid() {
      return invalid;
    },
    get attempts() {
      return attempts;
    },
    /** The new account's recovery codes, once it is created (ADR-0030 §1). */
    get recoveryCodes() {
      return recoveryCodes;
    },
    create,
  };
}
