import type { SubmitFunction } from '$app/forms';
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { onTheWayBack } from '#lib/after-sign-in.js';

/** What the sign-in page's form comes back with: where it goes on, and with which address. */
interface Answer {
  step: 'email' | 'password';
  email: string;
}

/**
 * The two steps of signing in with a password (ADR-0048): the e-mail address, then the password. The
 * browser keeps the address to itself until the password goes with it, and each step is a step in its
 * history, without the address. `answer` is what the form last came back with; without JavaScript,
 * that is every step.
 */
export function useSignInSteps<Given extends Answer>(answer: () => Given | null | undefined) {
  const first = answer();
  let email = $state(first?.email ?? '');
  /** Whether the page came to another step, which then takes the focus (UI-7). */
  let moved = $state(Boolean(first));
  /** An answer from before the last step, which says nothing about this one. */
  let old = $state.raw<Given | null>();

  // A page that was reloaded, or came back, starts without the address.
  const step = $derived(email ? (page.state.signInStep ?? first?.step ?? 'email') : 'email');

  async function go(next: Answer['step']) {
    moved = true;
    old = answer() ?? null;
    // The same page: only the browser's history gets another entry.
    const here = onTheWayBack(resolve('/sign-in'), page.url);
    await goto(here, { state: { signInStep: next }, shallow: true });
  }

  const toPassword: SubmitFunction = async ({ cancel, formData }) => {
    cancel();
    const typed = formData.get('email');
    email = typeof typed === 'string' ? typed : '';
    await go('password');
  };
  const toEmail: SubmitFunction = async ({ cancel }) => {
    cancel();
    await go('email');
  };

  return {
    get step() {
      return step;
    },
    get email() {
      return email;
    },
    set email(typed) {
      email = typed;
    },
    get moved() {
      return moved;
    },
    /** What the password's step came back with, while it is still about what is there. */
    get answer() {
      const given = answer();
      return step === 'password' && given !== old ? given : null;
    },
    toPassword,
    toEmail,
  };
}
