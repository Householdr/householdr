<!--
  The tooltip with the exact day of a `PastDay`, whose button opens it through `tether`. Apart from
  it, so that its code can load after the page (UI-18).
-->
<script lang="ts">
  import { Tooltip } from 'bits-ui';

  interface Props {
    tether: Tooltip.Tether;
    /** The exact day, such as “Monday 5 October 2026”. */
    exact: string;
    open: boolean;
  }

  let { tether, exact, open = $bindable() }: Props = $props();
</script>

<!-- A click doesn't close it, so a tap can toggle it. -->
<Tooltip.Provider delayDuration={300}>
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
