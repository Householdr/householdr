<script lang="ts">
  import type { SvelteHTMLElements } from 'svelte/elements';

  interface Props extends Omit<SvelteHTMLElements['section'], 'class'> {
    /** The element it is: a `section` has a name, with `aria-labelledby`. */
    as?: 'div' | 'section' | 'nav';
    class?: string;
  }
  /**
   * A card on the tinted page (ADR-0048 §3), for a page with more than one part. A page without any is
   * one card by itself (`app.css`). Never put a card in a card.
   */
  let { as = 'div', class: className, children, ...rest }: Props = $props();
</script>

<svelte:element
  this={as}
  {...rest}
  class={['flex min-w-0 flex-col gap-4 card p-4 sm:p-6', className]}
>
  {@render children?.()}
</svelte:element>
