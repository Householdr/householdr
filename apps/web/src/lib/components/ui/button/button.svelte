<script lang="ts" module>
  import type { ResolvedPathname } from '$app/types';
  import type { WithElementRef } from '#lib/utils.js';
  import { buttonClasses, type sizes, type variants } from './classes.js';
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';

  export type ButtonProps = WithElementRef<HTMLButtonAttributes> &
    WithElementRef<Omit<HTMLAnchorAttributes, 'href'>> & {
      /** Makes it a link, to a page of the app, as `resolve()` gives its address. */
      href?: ResolvedPathname;
      variant?: keyof typeof variants;
      size?: keyof typeof sizes;
    };
</script>

<script lang="ts">
  let {
    class: className,
    variant = 'default',
    size = 'default',
    ref = $bindable(null),
    href,
    type = 'button',
    disabled,
    children,
    ...restProps
  }: ButtonProps = $props();
</script>

{#if href}
  <a
    bind:this={ref}
    data-slot="button"
    class={[buttonClasses(variant, size), className]}
    href={disabled ? undefined : href}
    aria-disabled={disabled}
    role={disabled ? 'link' : undefined}
    tabindex={disabled ? -1 : undefined}
    {...restProps}
  >
    {@render children?.()}
  </a>
{:else}
  <button
    bind:this={ref}
    data-slot="button"
    class={[buttonClasses(variant, size), className]}
    {type}
    {disabled}
    {...restProps}
  >
    {@render children?.()}
  </button>
{/if}
