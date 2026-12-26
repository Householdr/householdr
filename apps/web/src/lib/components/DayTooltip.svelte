<!--
  The button of a `PastDay` with the exact day in its tooltip. Apart from it, so that its code can
  load after the page (UI-18).
-->
<script lang="ts">
  import { Tooltip } from 'bits-ui';
  import { onMount, tick } from 'svelte';

  interface Props {
    /** The day in words. */
    said: string;
    /** The exact day, such as “Monday 5 October 2026”. */
    exact: string;
    /** The day as `YYYY-MM-DD`. */
    datetime: string;
    /** Whether the button it takes the place of had the focus. */
    focused: boolean;
    class: string;
  }

  let { said, exact, datetime, focused, class: look }: Props = $props();

  const tether = Tooltip.createTether();
  let trigger = $state<HTMLElement | null>(null);
  let open = $state(false);
  /** Whether the press on the trigger is a touch, which opens no tooltip by itself. */
  let touch = false;

  onMount(async () => {
    if (focused) trigger?.focus({ preventScroll: true });
    await tick();
    // Asked for while it was on its way.
    if (trigger?.matches(':hover, :focus')) tether.open(trigger.id);
  });
</script>

<!-- Nothing between the button and the tooltip: a space there would show after the day, in the middle
     of a sentence. -->
<Tooltip.Trigger
  type="button"
  {tether}
  bind:ref={trigger}
  class={look}
  onpointerdown={(event: PointerEvent) => {
    touch = event.pointerType === 'touch';
  }}
  onclick={() => {
    if (touch) open = !open;
  }}
>
  <time {datetime}>{said}</time>
</Tooltip.Trigger><!-- A click doesn't close it, so a tap can toggle it. --><Tooltip.Provider
  delayDuration={300}
>
  <Tooltip.Root bind:open {tether} disableCloseOnTriggerClick>
    <Tooltip.Portal>
      <Tooltip.Content
        sideOffset={4}
        class="z-50 rounded-md bg-foreground px-3 py-1.5 text-sm text-balance text-background"
      >
        {exact}
      </Tooltip.Content>
    </Tooltip.Portal>
  </Tooltip.Root>
</Tooltip.Provider>
