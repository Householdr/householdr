import { onMount } from 'svelte';

/** Whether the page runs its scripts, for what does nothing without them. */
export function useScripted() {
  let scripted = $state(false);
  onMount(() => {
    scripted = true;
  });
  return {
    get scripted() {
      return scripted;
    },
  };
}
