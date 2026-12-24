import { onMount } from 'svelte';
import type { Attachment } from 'svelte/attachments';
import type { ShownItem } from '#lib/hooks/use-plan.svelte.js';

/** The type a dragged task has, so that nothing else takes it when it is dropped there. */
const taskType = 'application/x-householdr-task';

/** The id of the form “Move to someone else” of the task whose controls' ids start with `key`. */
export const moveFormId = (key: string) => `${key}-move-form`;

/**
 * Dragging a task of a draft to another member's list with a mouse, while `on` (ADR-0006 §2,
 * ADR-0011 §6): a second way to fill in and send the task's own form “Move to someone else”, so the
 * server checks, warns and answers as it does for that. It uses the browser's own drag and drop, for
 * a mouse only: it doesn't work with touch everywhere, which has the form (UI-11).
 */
export function useTaskDrag(on: () => boolean) {
  /** Whether the reader has a mouse, which the server can't know. */
  let mouse = $state(false);
  /** The task being dragged: its week, and the members it can go to. */
  let dragged = $state<{ week: string; members: string[] }>();
  let over = $state<string>();
  let form: HTMLFormElement | null = null;
  let starting: ReturnType<typeof setTimeout> | undefined;

  onMount(() => {
    mouse = matchMedia('(hover: hover) and (pointer: fine)').matches;
  });

  /**
   * Ends the drag: on `dragend`, or on the next `pointermove`, which no browser sends during a drag,
   * as `dragend` never comes when the task left the page meanwhile.
   */
  const stop = () => {
    document.removeEventListener('pointermove', stop);
    clearTimeout(starting);
    dragged = undefined;
    over = undefined;
  };

  /** Whether the dragged task can go to `member` in `week`. */
  const takes = (week: string, member: string) =>
    dragged?.week === week && dragged.members.includes(member);

  /** Chooses `member` in the task's form and sends it, then leaves its choice as it was. */
  const send = (member: string) => {
    const choices = [...(form?.querySelectorAll<HTMLInputElement>('input[name="member"]') ?? [])];
    const chosen = choices.find(({ type, value }) => type === 'radio' && value === member);
    if (!form || !chosen) return;
    const before = choices.find(({ checked }) => checked);
    chosen.checked = true;
    form.requestSubmit();
    chosen.checked = false;
    if (before) before.checked = true;
  };

  return {
    /** Whether tasks can be dragged here at all. */
    get able() {
      return mouse && on();
    },
    takes,
    /** Whether the dragged task is over `member`'s list in `week`, who gets it when it is dropped. */
    isOver: (week: string, member: string) => over === member && takes(week, member),
    /** What `item` of `week` is dragged by: it takes the whole task along. */
    handle:
      (week: string, { id, key, move }: ShownItem): Attachment<HTMLElement> =>
      (element) => {
        const listening = new AbortController();
        const { signal } = listening;
        element.addEventListener(
          'dragstart',
          ({ dataTransfer: transfer, clientX, clientY }) => {
            const task = element.closest('li');
            if (!transfer || !task || !move) return;
            const { left, top } = task.getBoundingClientRect();
            transfer.effectAllowed = 'move';
            transfer.setData(taskType, id);
            transfer.setDragImage(task, clientX - left, clientY - top);
            form = document.querySelector(`#${CSS.escape(moveFormId(key))}`);
            const members = move.choices.filter(({ checked }) => !checked).map((c) => c.id);
            // Once the drag has begun: changing the page before may end it.
            document.addEventListener('pointermove', stop);
            starting = setTimeout(() => (dragged = { week, members }));
          },
          { signal },
        );
        element.addEventListener('dragend', stop, { signal });
        return () => {
          listening.abort();
        };
      },
    /** Where a task of `week` is dropped to give it to `member`. */
    target:
      (week: string, member: string): Attachment<HTMLElement> =>
      (element) => {
        const listening = new AbortController();
        const { signal } = listening;
        element.addEventListener(
          'dragover',
          (event) => {
            if (!takes(week, member)) return;
            event.preventDefault();
            over = member;
          },
          { signal },
        );
        element.addEventListener(
          'dragleave',
          ({ relatedTarget }) => {
            if (relatedTarget instanceof Node && element.contains(relatedTarget)) return;
            if (over === member) over = undefined;
          },
          { signal },
        );
        element.addEventListener(
          'drop',
          (event) => {
            if (!takes(week, member)) return;
            event.preventDefault();
            stop();
            send(member);
          },
          { signal },
        );
        return () => {
          listening.abort();
        };
      },
  };
}

export type TaskDrag = ReturnType<typeof useTaskDrag>;
