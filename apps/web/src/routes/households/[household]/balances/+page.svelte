<script lang="ts">
  import { resolve } from '$app/paths';
  import MemberBalance from '#lib/components/MemberBalance.svelte';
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

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <p role="status" class="empty:hidden">{status}</p>

  <div class="flex flex-col gap-2">
    <h1 class="text-2xl font-semibold">{m['balances.title']()}</h1>
    <p>
      {m['balances.intro']()}
      {#if data.comeToZero}{m['balances.together']()}{/if}
    </p>
    <p>{m['balances.evening-out']()} {balances.rate}</p>
  </div>

  <!-- Every member sees every balance and its history, never what anyone owed or did (ADR-0002 §6). -->
  {#each balances.members as member (member.id)}
    <MemberBalance balance={member} heading="h2">
      {#if data.mayCorrect}
        <a
          href={resolve('/households/[household]/balances/[member]', {
            household: params.household,
            member: member.id,
          })}
          class="flex min-h-11 items-center self-start underline underline-offset-4"
        >
          {m['correct-balance.title']({ name: member.name })}
        </a>
      {/if}
    </MemberBalance>
  {/each}

  <!-- Former members' balances, frozen, after the current members' (ADR-0005 §4, clarification). -->
  {#if balances.former.length > 0}
    <section aria-labelledby="former" class="flex flex-col gap-4">
      <div class="flex flex-col gap-2">
        <h2 id="former" class="text-lg font-semibold">{m['balances.former-members']()}</h2>
        <p>{m['balances.former-intro']()}</p>
      </div>
      {#each balances.former as member (member.id)}
        <MemberBalance balance={member} heading="h3">
          <!-- Without a name, also here: the household doesn't see it (ADR-0012 §6, clarification). -->
          {#if member.deletes !== null}
            <a
              href={resolve('/households/[household]/members/[member]/delete', {
                household: params.household,
                member: member.deletes,
              })}
              class="flex min-h-11 items-center self-start underline underline-offset-4"
            >
              {m['delete-former.title']()}
            </a>
          {/if}
        </MemberBalance>
      {/each}
    </section>
  {/if}

  <a
    href={resolve('/households/[household]', params)}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['settings.back']()}
  </a>
</main>
