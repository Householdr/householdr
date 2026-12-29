<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import MemberBalance from '#lib/components/MemberBalance.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { correctionTitle } from '#lib/correction-title.js';
  import { useBalances } from '#lib/hooks/use-balances.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, params }: PageProps = $props();
  const balances = useBalances(() => data);
  const status = $derived.by(() => {
    if (data.deleted) return m['delete-former.deleted']();
    return data.corrected ? m['correct-balance.done']() : '';
  });
</script>

<svelte:head>
  <title>{m['balances.page-title']()}</title>
</svelte:head>

<main class="page">
  <PageHeader title={m['balances.title']()} intro={m['balances.intro']()} {status} />

  <!-- Every member sees every balance and its history, never what anyone owed or did (ADR-0002 §6). -->
  <Card>
    <ul class="rows">
      {#each balances.members as member (member.id)}
        <MemberBalance balance={member} heading={2} full={balances.full}>
          {#if data.mayCorrect && member.person}
            <Button
              href={resolve('/households/[household]/balances/[member]', {
                household: params.household,
                member: member.id,
              })}
              variant="outline"
              class="wide-on-phone print:hidden"
            >
              {correctionTitle(member.person)}
            </Button>
          {/if}
        </MemberBalance>
      {/each}
    </ul>
  </Card>

  <Card>
    <p>
      {balances.rate}
      {#if data.comeToZero}{m['balances.together']()}{/if}
    </p>
  </Card>

  <!-- Former members' balances, frozen, after the current members' (ADR-0005 §4, clarification). -->
  {#if balances.former.length > 0}
    <Card as="section" aria-labelledby="former">
      <div class="flex flex-col gap-2">
        <h2 id="former" class="text-lg font-semibold">{m['balances.former-members']()}</h2>
        <p>{m['balances.former-intro']()}</p>
      </div>
      <ul class="rows">
        {#each balances.former as member (member.id)}
          <MemberBalance balance={member} heading={3}>
            <!-- Without a name, also here: the household doesn't see it (ADR-0012 §6, clarification). -->
            {#if member.deletes !== null}
              <Button
                href={resolve('/households/[household]/members/[member]/delete', {
                  household: params.household,
                  member: member.deletes,
                })}
                variant="outline"
                class="wide-on-phone print:hidden"
              >
                {m['delete-former.title']()}
              </Button>
            {/if}
          </MemberBalance>
        {/each}
      </ul>
    </Card>
  {/if}
</main>
