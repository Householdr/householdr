<script lang="ts">
  import { initialsOf } from '#lib/initials.js';
  import type { Person } from '#lib/links.js';
  import { getLocale } from '#lib/paraglide/runtime.js';

  /** Someone's initials in a round, always with their name beside it or read out (ADR-0049 §9). */
  let { name, own = false }: Person = $props();
</script>

<span
  aria-hidden="true"
  class={[
    'flex size-10 shrink-0 items-center justify-center rounded-full border border-transparent text-sm font-semibold print:border-foreground print:bg-transparent print:text-foreground',
    own ? 'bg-primary text-primary-foreground' : 'bg-accent text-accent-foreground',
  ]}
>
  {initialsOf(name, getLocale())}
</span>
