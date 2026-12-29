<script lang="ts">
  import DropDown from '#lib/components/DropDown.svelte';
  import DropDownLinks from '#lib/components/DropDownLinks.svelte';
  import Icon from '#lib/components/Icon.svelte';
  import { Button, buttonClasses } from '#lib/components/ui/button/index.js';
  import caretDown from '#lib/icons/caret-down.js';
  import plus from '#lib/icons/plus.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { AddChoice } from '#lib/links.js';

  /**
   * The button to add something, in a page's header (ADR-0049 §1). `choices` has only what the reader
   * may do: one leads straight there, and without any there is no button.
   */
  let {
    choices,
    variant = 'default',
  }: {
    choices: readonly AddChoice[];
    /** Outlined where the page has another button that goes first, such as a step's while setting up. */
    variant?: 'default' | 'outline';
  } = $props();
  const only = $derived(choices.length === 1 ? choices[0] : undefined);
</script>

{#if only}
  <Button href={only.href} {variant}>
    <Icon path={plus} class="size-4" />{only.alone ?? only.text}
  </Button>
{:else if choices.length > 1}
  <DropDown class={buttonClasses(variant)}>
    {#snippet opener()}
      <Icon path={plus} class="size-4" />{m['add.title']()}<Icon path={caretDown} class="size-4" />
    {/snippet}
    <DropDownLinks links={choices} />
  </DropDown>
{/if}
