<script lang="ts">
  import {
    patternWords,
    timeHereWords,
    type PatternData,
    type TimeHere,
  } from '#lib/home-pattern.js';
  import { m } from '#lib/paraglide/messages.js';

  /** A pattern in words, and the next times it has the member here (ADR-0005 §2, clarification). */
  let { pattern, next, locale }: { pattern: PatternData; next: TimeHere[]; locale: string } =
    $props();
  const id = $props.id();
</script>

<p class="wrap-break-word">{patternWords(pattern, locale)}</p>
<p {id} class="text-sm text-muted-foreground">{m['pattern.next']()}</p>
<ul aria-labelledby={id} class="flex list-disc flex-col gap-1 ps-5">
  {#each next as time (time.start)}
    <li>{timeHereWords(time, locale)}</li>
  {/each}
</ul>
