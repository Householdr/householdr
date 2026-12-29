<script lang="ts">
  import { initialsOf } from '#lib/initials.js';
  import { getLocale } from '#lib/paraglide/runtime.js';

  interface Props {
    name: string;
    /** Whether it is the reader themselves, who stands out among others. */
    own?: boolean;
  }
  /** Someone's initials in a round, always with their name beside it or read out (ADR-0049 §9). */
  let { name, own = false }: Props = $props();
</script>

<span
  aria-hidden="true"
  class={[
    'flex size-10 shrink-0 items-center justify-center rounded-full border border-transparent text-sm font-semibold',
    own ? 'bg-primary text-primary-foreground' : 'bg-accent text-accent-foreground',
  ]}
>
  {initialsOf(name, getLocale())}
</span>
