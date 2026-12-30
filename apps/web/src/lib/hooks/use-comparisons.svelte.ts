import type { SubmitFunction } from '$app/forms';
import { afterNavigate } from '$app/navigation';
import { page } from '$app/state';
import type { Attachment } from 'svelte/attachments';
import { moveFocus } from '#lib/enhance.js';

/**
 * Takes the focus to the next question of the comparison game once an answer is saved or a pair
 * skipped, so the keyboard and screen readers carry on from there (UI-7, ADR-0011 §6). Without
 * JavaScript, the page does it with `autofocus`.
 */
export function useComparisons() {
  let question: HTMLElement | null = null;
  const focusQuestion = () => {
    question?.focus();
  };

  // A skip, and an answer given after skips, land on the page's own address without them. When that
  // answer was refused, the message says why, and has the focus (UI-10).
  afterNavigate(({ type }) => {
    if (type === 'form' && page.status < 400) focusQuestion();
  });

  return {
    /** Marks the question that takes the focus. */
    question: ((element) => {
      question = element;
      return () => {
        // The end of a first round marks its heading before the last question goes.
        if (question === element) question = null;
      };
    }) satisfies Attachment<HTMLElement>,
    /**
     * Sends an answer, then moves on to the next question, or to why it wasn't saved. Also then the
     * page loads again, as without JavaScript: a task of the pair may be gone.
     */
    answer: (() =>
      async ({ formElement, result, update }) => {
        await update({ refreshAll: true });
        if (result.type === 'success') moveFocus(formElement, question);
      }) satisfies SubmitFunction,
  };
}
