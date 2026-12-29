<script lang="ts">
  import type { Snippet } from 'svelte';
  import Card from '#lib/components/Card.svelte';
  import PastDay from '#lib/components/PastDay.svelte';
  import type { ShownBalance } from '#lib/hooks/use-balances.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * A member's balance and its history, in words (ADR-0002 §6), under a heading of the level the
   * page needs, and below it what can be done there, if anything.
   */
  let {
    balance,
    heading,
    children,
  }: { balance: ShownBalance; heading: 'h2' | 'h3'; children?: Snippet } = $props();
</script>

<Card as="section" aria-labelledby="balance-{balance.id}">
  <svelte:element
    this={heading}
    id="balance-{balance.id}"
    class="text-lg font-semibold wrap-break-word"
  >
    {balance.heading}
  </svelte:element>
  <p class="text-2xl font-semibold tabular-nums">{balance.balance}</p>
  {#if balance.history.length > 0}
    <!-- A long word breaks where large text leaves no room for it, so the page never scrolls (UI-16). -->
    <table class="w-full wrap-anywhere">
      <caption class="pb-2 text-start text-sm text-muted-foreground">
        {m['balances.history']()}
      </caption>
      <thead>
        <tr>
          <th scope="col" class="py-2 text-start font-medium">{m['balances.when']()}</th>
          <th scope="col" class="py-2 text-end font-medium">{m['balances.change']()}</th>
        </tr>
      </thead>
      <tbody>
        {#each balance.history as entry (entry.id)}
          <tr class="border-t">
            <td class="py-2 pe-4 align-top">
              {#if entry.correction}
                <!-- Who, what and why (ADR-0002 §7); the day, never the time (ADR-0018 §3). -->
                <PastDay {...entry.correction.day} />
                <span class="block">{entry.correction.by}</span>
                <span class="block text-sm text-muted-foreground">{entry.correction.reason}</span>
              {:else}
                <time datetime={entry.id}>{entry.week}</time>
              {/if}
            </td>
            <td class="py-2 text-end align-top tabular-nums">{entry.change}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <p class="text-muted-foreground">{m['balances.no-history']()}</p>
  {/if}
  {@render children?.()}
</Card>
