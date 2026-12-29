<script lang="ts">
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';
  import { homeFeatures, type HomeFeature } from '@householdr/domain';

  /**
   * Setup's questions about the home (ADR-0007 §2 step 3): what it has, ticked if `home` holds it.
   * The answers only go into the address of the page itself, which reads them, and `show` is the
   * part of it that they change. The empty one says that the home has nothing else. Changed
   * answers load the page anew, with scripts as without (PRIN-5), so they preselect from scratch;
   * the same ones again leave the page as it is.
   */
  let {
    home,
    alone,
    show,
  }: {
    home: readonly HomeFeature[];
    /** Whether the household has one member, who is asked about their own home (ADR-0036 §2). */
    alone: boolean;
    show: `#${string}`;
  } = $props();

  const words = {
    garden: m['home.garden'],
    pets: m['home.pets'],
    car: m['home.car'],
    children: m['home.children'],
    dishwasher: m['home.dishwasher'],
  } satisfies Record<HomeFeature, () => string>;
</script>

<form method="GET" action={show} data-sveltekit-reload class="flex flex-col gap-4">
  <input type="hidden" name="home" value="" />
  <fieldset class="flex min-w-0 flex-col">
    <legend class="mb-1 font-medium">
      {alone ? m['home.question-alone']() : m['home.question']()}
    </legend>
    {#each homeFeatures as feature (feature)}
      <label class="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          name="home"
          value={feature}
          checked={home.includes(feature)}
          class="size-5 shrink-0 accent-primary"
        />
        {words[feature]()}
      </label>
    {/each}
  </fieldset>
  <Button type="submit" variant="outline" class="w-full">{m['home.show']()}</Button>
</form>
