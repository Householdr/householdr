<script lang="ts">
  import { resolve } from '$app/paths';
  import { nearDays } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { OpenTakeOver } from '@householdr/application';

  // Tells a child who takes their account over so, above every page (ADR-0043 §4).
  let { day, state, locale }: OpenTakeOver & { locale: string } = $props();
</script>

<aside
  aria-label={m['take-over.title']()}
  class="mx-auto mt-4 flex w-[calc(100%-2rem)] max-w-lg flex-col rounded-lg border bg-card px-4 pt-4"
>
  <p>
    {state === 'checking'
      ? m['take-over.notice-checking']()
      : m['take-over.notice']({ day: nearDays({ first: day }, locale) })}
  </p>
  <a
    href={resolve('/security#take-over')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {state === 'open' ? m['take-over.see']() : m['take-over.see-more']()}
  </a>
</aside>
