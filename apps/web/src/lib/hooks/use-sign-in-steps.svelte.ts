import type { SubmitFunction } from '$app/forms';
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { onTheWayBack } from '#lib/after-sign-in.js';
import { keepStep } from '#lib/kept-typed.js';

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
  /** What is in the field of the first step. */
  let typed = $state(first?.email ?? '');
  /** The address continued with, which the second step is about, whatever is typed after it. */
  let email = $state(first?.step === 'password' ? first.email : '');
  /** Whether the page came to another step, which then takes the focus (UI-7). */
  let moved = $state(Boolean(first));
  /** An answer from before the last step, which says nothing about this one. */
  let old = $state.raw<Given | null>();

  /**
   * Tells the steps taken here from those the browser's history still has from before the page was
   * reloaded, or left and come back to: it starts without the address then, so those are over.
   */
  const visit = Date.now();
  const taken = $derived(page.state.signIn?.visit === visit ? page.state.signIn.step : null);
  /** Where the page starts: at the step it came back with, or was at in another language. */
  let start = $state(first?.step ?? 'email');
  const step = $derived(taken ?? start);
  keepStep('sign-in', {
    at: () => (step === 'password' ? email : null),
    goTo: (address) => {
      email = address;
      moved = true;
      start = 'password';
    },
  });

  async function go(next: Answer['step']) {
    moved = true;
    old = answer() ?? null;
    // The same page: only the browser's history gets another entry.
    const here = onTheWayBack(resolve('/sign-in'), page.url);
    await goto(here, { state: { signIn: { visit, step: next } }, shallow: true });
  }

  const toPassword: SubmitFunction = async ({ cancel, formData }) => {
    cancel();
    const given = formData.get('email');
    email = typeof given === 'string' ? given : '';
    await go('password');
  };
  const toEmail: SubmitFunction = async ({ cancel }) => {
    cancel();
    typed = email;
    await go('email');
  };

  return {
    get step() {
      return step;
    },
    get typed() {
      return typed;
    },
    set typed(address) {
      typed = address;
    },
    get email() {
      return email;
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
