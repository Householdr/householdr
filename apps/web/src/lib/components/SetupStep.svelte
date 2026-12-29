<script lang="ts">
  import { resolve } from '$app/paths';
  import Icon from '#lib/components/Icon.svelte';
  import caretLeft from '#lib/icons/caret-left.js';
  import { m } from '#lib/paraglide/messages.js';
  import { setupRoutes } from '#lib/setup-routes.js';
  import { setupStepCount, stepBefore, type SetupStep, type SetupTasks } from '@householdr/domain';

  /**
   * Which step of setting up `household` a page is, with a link to the one before it (ADR-0007 §2,
   * clarification). `tasks` decides which steps there are.
   */
  let { step, tasks, household }: { step: SetupStep; tasks: SetupTasks; household: string } =
    $props();
  const before = $derived(stepBefore(step, tasks));
</script>

<div class="flex flex-col gap-1">
  <p class="text-sm text-muted-foreground">
    {m['setup.step']({ step, count: setupStepCount })}
  </p>
  {#if before}
    <a
      href={resolve(setupRoutes[before], { household })}
      class="flex min-h-11 items-center self-start text-sm underline underline-offset-4"
    >
      <Icon path={caretLeft} class="me-1 size-4 text-muted-foreground rtl:-scale-x-100" />
      {m['setup.back']()}
    </a>
  {/if}
</div>
