<script lang="ts" module>
  import type { ResolvedPathname } from '$app/types';
  import type { WithElementRef } from '#lib/utils.js';
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';

  // Only what every variant and size shares: no class here or in `class` takes the place of another,
  // as nothing sorts them out in the browser (UI-18). What has to win over these is important.
  const base =
    "aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 rounded-md border bg-clip-padding text-sm font-medium focus-visible:ring-3 aria-invalid:ring-3 active:not-aria-[haspopup]:translate-y-px [&_svg:not([class*='size-'])]:size-4 group/button inline-flex shrink-0 items-center justify-center text-center wrap-anywhere transition-all focus-visible:outline-hidden select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0";
  const variants = {
    default:
      'border-transparent focus-visible:border-ring focus-visible:ring-ring bg-primary text-primary-foreground hover:bg-primary/80',
    outline:
      'focus-visible:border-ring focus-visible:ring-ring border-border bg-card text-foreground hover:bg-muted hover:text-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/50 aria-expanded:bg-muted aria-expanded:text-foreground shadow-xs',
    secondary:
      'border-transparent focus-visible:border-ring focus-visible:ring-ring bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground',
    ghost:
      'border-transparent focus-visible:border-ring focus-visible:ring-ring text-foreground hover:bg-muted hover:text-foreground dark:hover:bg-muted/50 aria-expanded:bg-muted aria-expanded:text-foreground',
    destructive:
      'border-transparent bg-destructive/10 hover:bg-destructive/20 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/20 text-destructive focus-visible:border-destructive/40 dark:hover:bg-destructive/25',
    link: 'border-transparent focus-visible:border-ring focus-visible:ring-ring text-link underline-offset-4 hover:underline',
  };
  // Every target is at least 44 × 44 px (UI-8), so shadcn's smaller sizes are left out. Text wraps
  // rather than being cut off, at 200% text and in longer languages, also in a row, where a button
  // keeps its width up to the row's (UI-16).
  const sizes = {
    default:
      'min-h-11 max-w-full min-w-11 gap-1.5 px-4 py-2 in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3',
    icon: 'size-11',
  };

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
    class={[base, variants[variant], sizes[size], className]}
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
    class={[base, variants[variant], sizes[size], className]}
    {type}
    {disabled}
    {...restProps}
  >
    {@render children?.()}
  </button>
{/if}
