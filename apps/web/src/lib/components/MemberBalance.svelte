<script lang="ts">
  import type { Snippet } from 'svelte';
  import BalanceBar from '#lib/components/BalanceBar.svelte';
  import OpeningRow from '#lib/components/OpeningRow.svelte';
  import PastDay from '#lib/components/PastDay.svelte';
  import type { ShownBalance } from '#lib/hooks/use-balances.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * A member's balance as a row that opens for its history, in words (ADR-0002 §6, ADR-0049 §5),
   * and what can be done there, if anything. A current member's has a bar, of which `full` points
   * fill one side. Its name is a heading of the level the page needs.
   */
  let {
    balance,
    heading,
    full,
    children,
  }: { balance: ShownBalance; heading: 2 | 3; full?: number; children?: Snippet } = $props();
</script>

{#snippet bar()}
  {#if full !== undefined}<BalanceBar balance={balance.points} {full} />{/if}
{/snippet}

<OpeningRow
  text={balance.heading}
  value={balance.balance}
  {...balance.person ? { person: balance.person } : {}}
  {heading}
  {...full === undefined ? {} : { detail: bar }}
>
  {#if balance.history.length > 0}
    <!-- A long word breaks where large text leaves no room for it, so the page never scrolls (UI-16). -->
    <table class="w-full wrap-anywhere">
      <caption class="pb-2 text-start text-sm text-muted-foreground">
        {m['balances.history']()}
      </caption>
      <thead class="text-sm">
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
    <p>{m['balances.no-history']()}</p>
  {/if}
  {@render children?.()}
</OpeningRow>
