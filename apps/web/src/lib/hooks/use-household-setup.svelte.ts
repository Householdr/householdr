import type { SubmitFunction } from '$app/forms';
import { getLocale } from '#lib/paraglide/runtime.js';
import type { AppSetup } from '#lib/app-setup.js';
import {
  useHouseholdFields,
  type Entered,
  type SetupField,
} from '#lib/hooks/use-household-fields.svelte.js';
import { passwordRefusals, useWayIn, type PasswordRefusal } from '#lib/hooks/use-way-in.svelte.js';
import { m } from '#lib/paraglide/messages.js';
import { answerOf, creationOptionsOf } from '#lib/webauthn-json.js';

/** The app's setup, and the same sealed by the server, which the form sends back (ADR-0010 §3). */
export type SignUpApp = AppSetup & { sealed: string };

/** Why no household was created with a password, and what was entered, never the password itself. */
export interface SetupRefusal {
  error: 'invalid' | 'expired' | 'wait';
  fields: SetupField[];
  password: PasswordRefusal | undefined;
  code: 'incorrect' | 'setup-gone' | undefined;
  /** The app's setup to try again with. */
  setup: SignUpApp | null;
  values: Entered;
}

/** Why the app's code wasn't taken, in words (CODE-13). */
const codeRefusals = {
  incorrect: m['security.setup-incorrect'],
  'setup-gone': m['household-setup.app-gone'],
};

/**
 * Fills in the first step of onboarding and creates the household with a passkey, or a password
 * and an authenticator app (ADR-0007 §2, ADR-0010 §1, §3), which `app` sets up. The passkey is made
 * with the browser's own WebAuthn (PRIN-4). `sent` is what a form sent without JavaScript was
 * refused for.
 */
export function useHouseholdSetup(
  languages: readonly string[],
  chose: string | null,
  app: SignUpApp | null,
  sent: SetupRefusal | undefined,
  created: string[] | null,
) {
  // Before there is an account, values are written in the page's language alone (ADR-0008 §6).
  const household = useHouseholdFields(languages, getLocale(), chose, sent?.values);
  const { fields } = household;
  const wayIn = useWayIn(sent ? 'password' : 'passkey');
  // The one shown stays while the page is open: it may be in the app already.
  let setup = $state.raw(sent?.setup ?? app);
  let busy = $state(false);
  let outcome = $state<SetupRefusal['error'] | 'not-created' | null>(sent?.error ?? null);
  let invalid = $state<SetupField[]>(sent?.fields ?? []);
  let password = $state(sent?.password);
  let code = $state(sent?.code);
  // Every refused attempt counts, so its error summary appears, and takes the focus, anew.
  let attempts = $state(0);
  let recoveryCodes = $state.raw(created);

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
    password = undefined;
    code = undefined;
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

  /**
   * Sends the form with a password as it is, or makes a passkey first (`create`). Nothing loads
   * again after it: the page would lead on, past the codes that show only once.
   */
  const submit: SubmitFunction<{ recoveryCodes: string[] }, { refused: SetupRefusal }> = ({
    cancel,
  }) => {
    if (wayIn.way === 'passkey') {
      cancel();
      void create();
      return;
    }
    if (busy) {
      cancel();
      return;
    }
    busy = true;
    return async ({ result, update }) => {
      busy = false;
      if (result.type === 'success' && result.data) {
        ({ recoveryCodes } = result.data);
      } else if (result.type === 'failure' && result.data) {
        const { refused } = result.data;
        outcome = refused.error;
        invalid = refused.fields;
        ({ password, code } = refused);
        setup = refused.setup ?? setup;
        attempts += 1;
      } else {
        await update();
      }
    };
  };

  return {
    household,
    wayIn,
    get setup() {
      return setup;
    },
    /** Why the password wasn't taken, in words. */
    get passwordProblem() {
      return password && passwordRefusals[password]();
    },
    /** Why the app's code wasn't taken, in words. */
    get codeProblem() {
      return code && codeRefusals[code]();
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
    submit,
  };
}
