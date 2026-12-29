<script lang="ts">
  import type { SubmitFunction } from '$app/forms';
  import Card from '#lib/components/Card.svelte';
  import PastDay from '#lib/components/PastDay.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import type { ShownExtra } from '#lib/hooks/use-plan.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * What was done in a week without being in its plan, a task of a later week done ahead or extra work:
   * who did it and on which day, never the time, and undoing it (ADR-0002 §4, clarification).
   */
  let {
    id,
    items,
    submit,
    after,
  }: {
    /** What its ids start with: unique on the page. */
    id: string;
    items: ShownExtra[];
    /** How undoing is sent, then the focus moved to the first of the elements named (UI-7). */
    submit: (...targets: string[]) => SubmitFunction;
    /** What takes the focus once the last one is undone. */
    after: string;
  } = $props();
</script>

<section aria-labelledby="{id}-also" class="flex max-w-120 flex-col gap-2">
  <h3 id="{id}-also" tabindex="-1" class="font-semibold">{m['plan.also-done']()}</h3>
  <Card>
    <ul aria-labelledby="{id}-also" class="rows">
      {#each items as { occurrence, task, done } (occurrence)}
        <li class="flex flex-col gap-1 p-4">
          <span class="font-medium wrap-break-word">{task}</span>
          <p class="text-sm wrap-break-word">
            {done.said.before}<PastDay {...done.said.day} />{done.said.after}
          </p>
          {#if done.loggedBy}
            <p class="text-sm wrap-break-word text-muted-foreground">{done.loggedBy}</p>
          {/if}
          {#if done.waits}
            <p class="text-sm wrap-break-word">{m['plan.waits']()}</p>
          {/if}
          {#if done.undo}
            <form method="POST" action="?/undo" use:enhance={submit(`${id}-also`, after)}>
              <input type="hidden" name="occurrence" value={occurrence} />
              <input type="hidden" name="completion" value={done.undo.completion} />
              <Button type="submit" variant="outline" aria-label={done.undo.label}>
                {m['plan.undo']()}
              </Button>
            </form>
          {/if}
        </li>
      {/each}
    </ul>
  </Card>
</section>
