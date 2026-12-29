<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';
  import { themes, type Theme } from '#lib/theme.js';

  interface Props {
    /** The theme this browser's pages are in now. */
    current: Theme;
    /** Whether the page came anew after saving one. */
    saved: boolean;
  }
  // Light, dark, or as the device says, on the account page (ADR-0011 §3).
  let { current, saved }: Props = $props();
  const names = {
    system: m['theme.system'],
    light: m['theme.light'],
    dark: m['theme.dark'],
  } satisfies Record<Theme, () => string>;
</script>

<Card as="section" aria-labelledby="theme-title">
  <h2 id="theme-title" class="text-lg font-semibold">{m['theme.title']()}</h2>
  <p role="status" class="empty:hidden">{saved ? m['theme.saved']() : ''}</p>
  <!-- Sent as a whole page, which comes back in the theme chosen. -->
  <form method="POST" action="?/theme" class="flex flex-col gap-4">
    <fieldset aria-describedby="theme-cookie" class="flex min-w-0 flex-col">
      <legend class="mb-1 text-sm font-medium">{m['theme.choose']()}</legend>
      {#each themes as theme (theme)}
        <!-- The label around the radio makes the whole line its target (UI-8). -->
        <label class="flex min-h-11 items-center gap-3">
          <input
            type="radio"
            name="theme"
            value={theme}
            required
            checked={theme === current}
            class="size-5 shrink-0 accent-primary"
          />
          <span class="min-w-0 wrap-break-word">{names[theme]()}</span>
        </label>
      {/each}
      <p id="theme-cookie" class="text-sm text-muted-foreground">{m['theme.cookie']()}</p>
    </fieldset>
    <Button type="submit" variant="outline">{m['theme.save']()}</Button>
  </form>
</Card>
