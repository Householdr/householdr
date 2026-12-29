<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PartBar from '#lib/components/PartBar.svelte';
  import Row from '#lib/components/Row.svelte';
  import type { ShownTimes } from '#lib/hooks/use-insights.svelte.js';

  interface Props {
    id: string;
    title: string;
    /** Which weeks it is over, if the list doesn't say. */
    over?: string;
    times: ShownTimes;
  }
  /** A card with how much time each of something takes, in words and as a bar (ADR-0052 §1). */
  let { id, title, over, times }: Props = $props();
</script>

<Card as="section" aria-labelledby={id}>
  <div class="flex flex-col gap-1">
    <h2 {id} class="text-lg font-semibold">{title}</h2>
    {#if over}<p class="text-sm text-muted-foreground">{over}</p>{/if}
  </div>
  <ul aria-labelledby={id} class="rows">
    {#each times.rows as { id: key, text, minutes, time } (key)}
      {#snippet bar()}<PartBar value={minutes} full={times.full} />{/snippet}
      <Row {text} value={time} detail={bar} />
    {/each}
  </ul>
</Card>
