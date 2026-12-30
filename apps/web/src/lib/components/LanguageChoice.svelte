<script lang="ts">
  import { languages } from '@householdr/domain';
  import { onMount } from 'svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { languageName } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * The app's languages, each in its own name, to read the pages before signing in (ADR-0016 §2).
   * `action` keeps the one chosen in a cookie, which the form says (ADR-0012 §1); it is sent as a
   * whole page, which comes back in it with what was typed there.
   */
  let { action, current }: { action: string; current: string } = $props();

  let keepTyped = $state.raw<() => void>();
  // Loaded only here, as whoever is signed in chooses on a page of its own.
  onMount(async () => {
    const kept = await import('#lib/kept-typed.js');
    ({ keepTyped } = kept);
    await kept.putBackTyped();
  });
</script>

<form
  method="POST"
  {action}
  onsubmit={keepTyped}
  aria-labelledby="language-title"
  class="flex flex-col gap-2"
>
  <h2 id="language-title" class="text-sm font-medium">{m['language.title']()}</h2>
  <div class="flex flex-wrap gap-2">
    {#each languages as language (language)}
      <Button
        type="submit"
        name="language"
        value={language}
        lang={language}
        variant={language === current ? 'secondary' : 'outline'}
        aria-current={language === current ? 'true' : undefined}
      >
        {languageName(language)}
      </Button>
    {/each}
  </div>
  <p class="text-sm text-muted-foreground">{m['language.cookie']()}</p>
</form>
