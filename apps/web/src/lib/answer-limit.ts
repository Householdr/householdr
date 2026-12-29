/** How long to wait for an answer before going on as if there is no connection, in milliseconds. */
const answerWithin = 15_000;

/**
 * Gives up the request that `controller` aborts when no answer came in time, as over a connection that
 * hangs, which a browser notices only after minutes. `unanswered` then does what comes next, as
 * SvelteKit drops a form that is given up without a word. Returns what ends the waiting, for once an
 * answer came.
 */
export function limitWait(controller: AbortController, unanswered?: () => unknown) {
  const waiting = setTimeout(() => {
    controller.abort();
    unanswered?.();
  }, answerWithin);
  return () => {
    clearTimeout(waiting);
  };
}
