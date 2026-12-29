<script lang="ts">
  import type { WithElementRef } from '#lib/utils.js';
  import type { HTMLLabelAttributes } from 'svelte/elements';

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLLabelAttributes, HTMLLabelElement> = $props();
</script>

<!-- Whoever uses it names its field, with `for` or around it. -->
<label
  bind:this={ref}
  data-slot="label"
  class={[
    'flex items-center gap-2 text-sm leading-snug font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50',
    className,
  ]}
  {...restProps}
>
  {@render children?.()}
</label>
