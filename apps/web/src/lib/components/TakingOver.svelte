<script lang="ts">
  import { resolve } from '$app/paths';
  import { dayText } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';

  // Tells a child who takes their account over so, above every page (ADR-0043 §4).
  let { day, locale }: { day: string; locale: string } = $props();
</script>

<aside
  aria-label={m['take-over.title']()}
  class="mx-auto mt-4 flex w-[calc(100%-2rem)] max-w-lg flex-col rounded-lg border px-4 pt-4"
>
  <p>{m['take-over.notice']({ day: dayText(day, locale) })}</p>
  <a
    href={resolve('/security#take-over')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['take-over.see']()}
  </a>
</aside>
