import { onMount } from 'svelte';
import type { TaskDrag } from '#lib/task-drag.svelte.js';

/**
 * Dragging a draft's tasks to other members. Only a mouse drags, which the server can't know, so its
 * code loads once the page is there, for whoever has one (UI-18).
 */
export function useTaskDrag() {
  let drag = $state.raw<TaskDrag>();
  onMount(async () => {
    if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    try {
      drag = (await import('#lib/task-drag.svelte.js')).taskDrag();
    } catch {
      // Without a connection, say: “Move to someone else” is there.
    }
  });
  return {
    get current() {
      return drag;
    },
  };
}
