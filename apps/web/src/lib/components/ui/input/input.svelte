<script lang="ts">
  import { cn, type WithElementRef } from '#lib/utils.js';
  import type { HTMLInputAttributes, HTMLInputTypeAttribute } from 'svelte/elements';

  type InputType = Exclude<HTMLInputTypeAttribute, 'file'>;

  // The attributes' `value` is typed `any`; a text or number field holds one of these.
  type Props = WithElementRef<
    Omit<HTMLInputAttributes, 'type' | 'value'> & { value?: string | number | null } & (
        { type: 'file'; files?: FileList } | { type?: InputType; files?: undefined }
      )
  >;

  let {
    ref = $bindable(null),
    value = $bindable(),
    type,
    files = $bindable(),
    class: className,
    'data-slot': dataSlot = 'input',
    ...restProps
  }: Props = $props();
</script>

{#if type === 'file'}
  <input
    bind:this={ref}
    data-slot={dataSlot}
    class={cn(
      'h-11 w-full min-w-0 rounded-md border border-input bg-transparent px-2.5 py-1 text-base shadow-xs transition-[color,box-shadow] file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-hidden disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:not-any-pointer-coarse:text-sm dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40',
      className,
    )}
    type="file"
    bind:files
    bind:value
    {...restProps}
  />
{:else}
  <!-- A day or time that doesn't fit wraps onto a second line, so a page still fits 320 px with text
       at 200% (UI-16). Only where the browser can wrap it is the field kept within its container:
       elsewhere, as in Firefox, that would cut the day off. There the space beside it doesn't grow
       with the text, which leaves the day that room.
       Its ring shows on `:focus`: a browser shows any field in use as such, however it was reached,
       but Safari's day and time fields never match `:focus-visible` (UI-7). -->
  <input
    bind:this={ref}
    data-slot={dataSlot}
    class={cn(
      'min-h-11 w-full min-w-0 rounded-md border border-input bg-transparent px-[10px] py-1 text-base shadow-xs transition-[color,box-shadow] file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring focus-visible:outline-hidden disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 supports-[selector(::-webkit-datetime-edit-fields-wrapper)]:max-w-full md:not-any-pointer-coarse:text-sm dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&::-webkit-datetime-edit-fields-wrapper]:flex [&::-webkit-datetime-edit-fields-wrapper]:flex-wrap',
      className,
    )}
    {type}
    bind:value
    {...restProps}
  />
{/if}
