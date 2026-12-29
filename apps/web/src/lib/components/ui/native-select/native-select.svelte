<script lang="ts">
  import { cn, type WithElementRef } from '#lib/utils.js';
  import NativeSelectOption from './native-select-option.svelte';
  import type { Attachment } from 'svelte/attachments';
  import type { HTMLSelectAttributes } from 'svelte/elements';

  let {
    ref = $bindable(null),
    value = $bindable(),
    choose,
    class: className,
    children,
    ...restProps
  }: WithElementRef<
    // The attributes' `value` is typed `any`; a select holds its chosen option's value.
    Omit<HTMLSelectAttributes, 'value'> & {
      value?: string | null;
      /** What an empty first option says, which is there only while nothing is chosen. */
      choose?: string;
    },
    HTMLSelectElement
  > = $props();

  /**
   * Goes back to the empty option once the chosen one is taken away while the page is open. Without
   * an empty one nothing is chosen: never another in the reader's place (ADR-0019 §4).
   */
  const keepChosen: Attachment<HTMLSelectElement> = (select) => {
    const observer = new MutationObserver(() => {
      const offered = Array.from(select.options, (option) => option.value);
      const empty = choose !== undefined || offered.includes('');
      if (typeof value === 'string' && !offered.includes(value) && empty) value = '';
    });
    observer.observe(select, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
    };
  };
</script>

<!-- Adapted from shadcn-svelte (UI-3): the browser's own arrow rather than an icon, 44 px high
     (UI-8), logical padding (UI-17), the input's text size and focus ring, and no smaller size. -->
<div
  class={cn('group/native-select relative w-fit has-[select:disabled]:opacity-50', className)}
  data-slot="native-select-wrapper"
>
  <select
    bind:value
    bind:this={ref}
    {@attach keepChosen}
    data-slot="native-select"
    class="h-11 w-full min-w-0 rounded-md border border-input bg-transparent px-2.5 py-1 text-base shadow-xs transition-[color,box-shadow] select-none selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-hidden disabled:pointer-events-none disabled:cursor-not-allowed aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:not-any-pointer-coarse:text-sm dark:bg-input/30 dark:hover:bg-input/50 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40"
    {...restProps}
  >
    {#if choose !== undefined && value === ''}
      <NativeSelectOption value="">{choose}</NativeSelectOption>
    {/if}
    {@render children?.()}
  </select>
</div>
