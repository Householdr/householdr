<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import { dayText, listOf } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * For heads: the tasks whose dates run out, or did, with the way to give them new ones, as a
   * schedule of dates only just stops (ADR-0042 §3).
   */
  let {
    runOut,
    household,
    locale,
  }: {
    /** For each schedule, the names of its tasks, the one to change, and its last date. */
    runOut: { task: { id: string; name: string }; names: string[]; last: string }[];
    /** The household's id. */
    household: string;
    locale: string;
  } = $props();
</script>

<section aria-labelledby="run-out" class="flex max-w-120 flex-col gap-3">
  <h2 id="run-out" class="text-xl font-semibold">{m['plan.dates-run-out']()}</h2>
  <Card>
    <ul aria-labelledby="run-out" class="rows">
      {#each runOut as { task, names, last } (task.id)}
        <li class="flex flex-col gap-1 p-4">
          <p class="wrap-break-word">
            {m['plan.no-dates-after']({
              count: names.length,
              tasks: listOf(names, locale),
              last: dayText(last, locale),
            })}
          </p>
          <a
            href={resolve('/households/[household]/tasks/[task]', { household, task: task.id })}
            class="flex min-h-11 items-center self-start underline underline-offset-4"
          >
            <span class="min-w-0 wrap-break-word">{m['plan.new-dates']({ task: task.name })}</span>
          </a>
        </li>
      {/each}
    </ul>
  </Card>
</section>
