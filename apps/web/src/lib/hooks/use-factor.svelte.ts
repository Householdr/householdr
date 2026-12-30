import { tick } from 'svelte';
import type { SubmitFunction } from '$app/forms';
import { moveFocus } from '#lib/enhance.js';
import { m } from '#lib/paraglide/messages.js';
import { useOneSubmit } from './use-one-submit.svelte.js';

/** What a change's form action said about the factor that came with it (ADR-0028 §3). */
interface FactorForm {
  change?: string;
  factor?:
    'factor' | 'incorrect' | 'incorrect-code' | 'last-code' | 'passkey' | 'wait' | 'recovery-wait';
  /** How long to wait, after repeated failures. */
  seconds?: number;
}

/** What the passkeys hook knows of a passkey that didn't confirm a change. */
interface PasskeyAttempts {
  outcome: string | null;
  failedChange: string | null;
  clear: () => void;
}

/** What the security page knows of the factors: the last form's answer, the password with its code, and how long changes wait. */
interface FactorData {
  form: FactorForm | null | undefined;
  password: boolean;
  /** Which code the password needs, if any (ADR-0037 §1). */
  code: 'either' | 'recovery' | null;
  /** In how many days changes work, after a recovery with a code (ADR-0030 §2). */
  waitDays: number | null;
}

/** How long to wait after repeated failures, in words. */
export const waitFor = (seconds: number) =>
  seconds < 60
    ? m['sign-in.wait-seconds']({ count: seconds })
    : m['sign-in.wait-minutes']({ count: Math.ceil(seconds / 60) });

/**
 * What the security page's forms that ask for a factor need besides their data (CODE-9, ADR-0028
 * §3): why a factor wasn't taken, in words, with the field it is about; whether a change asked for
 * one; and where the focus goes once a change's form is answered.
 */
export function useFactor(data: () => FactorData, passkeys: PasskeyAttempts) {
  /**
   * Why the factor that came with `change` wasn't taken, in words, and the field it is about
   * (CODE-13). One that didn't come at all is a problem only where its fields were there to fill in;
   * elsewhere the page asks for it.
   */
  function problemOf(change: string, { inline = false } = {}) {
    const { form, password, code, waitDays } = data();
    const passkeyFailed = password
      ? m['security.passkey-confirm-failed']()
      : m['security.factor-passkey-failed']();
    if (passkeys.outcome === 'not-signed' && passkeys.failedChange === change) {
      return { message: passkeyFailed };
    }
    if (form?.change !== change) return undefined;
    switch (form.factor) {
      case 'factor':
        return inline ? { message: m['security.factor-needed']() } : undefined;
      case 'incorrect':
        return { message: m['security.incorrect-password'](), field: 'password' as const };
      case 'incorrect-code':
        return {
          message:
            code === 'recovery'
              ? m['sign-in-code.incorrect-recovery']()
              : m['security.factor-incorrect-code'](),
          field: 'code' as const,
        };
      case 'last-code':
        return { message: m['security.factor-last-code'](), field: 'code' as const };
      case 'passkey':
        return { message: passkeyFailed };
      case 'wait':
        return { message: waitFor(form.seconds ?? 0) };
      case 'recovery-wait':
        return { message: m['recovery-wait.action']({ count: waitDays ?? 0 }) };
      default:
        return undefined;
    }
  }

  /** The field of a factor's problem, for its error summary to link to. */
  const fieldsOf = (id: string, problem: ReturnType<typeof problemOf>) =>
    problem?.field ? [{ id: `${id}-${problem.field}`, problem: problem.message }] : [];

  /** Whether a factor was asked for `change`, or one sent with it wasn't taken. */
  const asking = (change: string) => data().form?.change === change;

  const oneSubmit = useOneSubmit();

  /**
   * After a change's form: the focus goes to `done`'s heading once the change is made, or once
   * what it changes is gone already, and to the heading of `asked`, the form that asks for a factor,
   * once one is asked for (ADR-0028 §3). A refusal's summary takes the focus itself. The page is
   * loaded again also after a refusal, as another session may have made the change already; when that
   * took the form away, the focus goes to `done`'s heading too (UI-7). One form is sent at a time.
   */
  const afterChange = (
    done: () => HTMLElement | undefined,
    asked?: () => HTMLElement | undefined,
  ): SubmitFunction =>
    oneSubmit(async ({ formElement, result, update }) => {
      passkeys.clear();
      await update({ refreshAll: true });
      await tick();
      if (result.type === 'success' || result.status === 404) moveFocus(formElement, done());
      else if (result.type === 'failure') {
        if (result.data?.factor === 'factor') moveFocus(formElement, asked?.());
        if (document.activeElement === document.body) done()?.focus();
      }
    });

  return { problemOf, fieldsOf, asking, afterChange };
}
