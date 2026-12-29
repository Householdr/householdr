<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';

  // Tells a child that taking their account over ended, above every page until they have seen it
  // (ADR-0043 §4). It never says who stopped it.
</script>

<aside
  aria-label={m['take-over.title']()}
  class="mx-auto mt-4 flex w-[calc(100%-2rem)] max-w-lg flex-col gap-3 rounded-lg border bg-card p-4"
>
  <p>{m['take-over.ended']()}</p>
  <form method="POST" action={resolve('/security?/sawTakeOverEnd')} use:enhance>
    <Button type="submit" variant="outline">{m['take-over.ended-seen']()}</Button>
  </form>
</aside>
