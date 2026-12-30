import type { SubmitFunction } from '$app/forms';
import { languageName } from '#lib/intl.js';
import { passwordRefusals, useWayIn, type PasswordRefusal } from '#lib/hooks/use-way-in.svelte.js';
import { answerOf, creationOptionsOf } from '#lib/webauthn-json.js';

/** A field of the new account of someone accepting an invitation, by its endpoints' name. */
export type JoinField = 'name' | 'language' | 'terms';

/** The household joined, and the new account's recovery codes (ADR-0030 §1). */
export interface Joined {
  household: string;
  recoveryCodes: string[];
}

/** Why the account wasn't created with a password, and what was entered, which never is the password. */
export interface JoinRefusal {
  error: 'invalid' | 'expired' | 'invitation' | 'wait';
  fields: JoinField[];
  password: PasswordRefusal | undefined;
  values: { name: string; language: string; terms: boolean };
}

/** The fields in the order the form shows them, which its error summary follows. */
const order: JoinField[] = ['name', 'language', 'terms'];

/**
 * Fills in the new account of someone accepting an invitation, and creates it with a passkey, or a
 * password instead, to join the household (ADR-0010 §1, §5). The name starts as the profile's, which
 * the person can change, and the language as `language`, the one they chose or the household's
 * (ADR-0016 §2). The passkey is made with the browser's own WebAuthn (PRIN-4). `sent` is what a form
 * sent without JavaScript was refused for.
 */
export function useInvitationSignUp(
  profile: string,
  { languages, language }: { languages: readonly string[]; language: string },
  sent: JoinRefusal | undefined,
  joined: (as: Joined) => void,
) {
  const fields = $state(sent?.values ?? { name: profile, language, terms: false });
  const wayIn = useWayIn(sent ? 'password' : 'passkey');
  let busy = $state(false);
  let outcome = $state<JoinRefusal['error'] | 'not-created' | null>(sent?.error ?? null);
  let invalid = $state<JoinField[]>(order.filter((field) => sent?.fields.includes(field)));
  let password = $state(sent?.password);
  // Every refused attempt counts, so its error summary appears, and takes the focus, anew.
  let attempts = $state(0);

  const languageOptions = languages.map((code) => ({ code, name: languageName(code) }));

  /** Posts `body` to one of the endpoints. */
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
      fields?: JoinField[];
    } | null;
    if (answer?.error === 'invalid') {
      outcome = 'invalid';
      invalid = order.filter((field) => answer.fields?.includes(field));
    } else if (answer?.error === 'expired' || answer?.error === 'invitation') {
      outcome = answer.error;
    } else {
      outcome = 'not-created';
    }
    attempts += 1;
  }

  /**
   * Checks the fields on the server, has the browser make the passkey, then creates the account
   * with it, joins, and tells the page, signed in.
   */
  async function join() {
    if (busy) return;
    busy = true;
    outcome = null;
    invalid = [];
    password = undefined;
    try {
      const started = await post('/invitation/passkey/options', fields);
      if (!started.ok) {
        await refused(started);
        return;
      }
      const publicKey = creationOptionsOf(
        (await started.json()) as PublicKeyCredentialCreationOptionsJSON,
      );
      const credential = await navigator.credentials.create({ publicKey });
      if (!(credential instanceof PublicKeyCredential)) throw new Error('No passkey made.');
      const finished = await post('/invitation/passkey', {
        ...fields,
        response: answerOf(credential),
      });
      if (!finished.ok) {
        await refused(finished);
        return;
      }
      joined((await finished.json()) as Joined);
    } catch {
      // Cancelled, timed out, or refused by the browser or the authenticator.
      outcome = 'not-created';
      attempts += 1;
    } finally {
      busy = false;
    }
  }

  /**
   * Sends the form with a password as it is, or makes a passkey first (`join`). Nothing loads again
   * after it: the page would lead on, past the codes that show only once.
   */
  const submit: SubmitFunction<{ joined: Joined }, { refused: JoinRefusal }> = ({ cancel }) => {
    if (wayIn.way === 'passkey') {
      cancel();
      void join();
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
        joined(result.data.joined);
      } else if (result.type === 'failure' && result.data) {
        const { refused } = result.data;
        outcome = refused.error;
        invalid = order.filter((field) => refused.fields.includes(field));
        password = refused.password;
        attempts += 1;
      } else {
        await update();
      }
    };
  };

  return {
    fields,
    languageOptions,
    wayIn,
    /** Why the password wasn't taken, in words. */
    get passwordProblem() {
      return password && passwordRefusals[password]();
    },
    get outcome() {
      return outcome;
    },
    /** The fields the server refused, in the order the form shows them. */
    get invalid() {
      return invalid;
    },
    get attempts() {
      return attempts;
    },
    submit,
  };
}
