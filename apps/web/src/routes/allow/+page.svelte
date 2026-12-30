<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FactorFields from '#lib/components/FactorFields.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { Button, buttonClasses } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useFactor } from '#lib/hooks/use-factor.svelte.js';
  import { usePasskeys } from '#lib/hooks/use-passkeys.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  const asking = $derived(data.asking);
  /** Who asks, for the texts that name them. */
  const who = $derived({
    assistant: asking?.assistant ?? '',
    company: asking?.company ?? '',
  });

  const passkeys = usePasskeys();
  const { problemOf, fieldsOf, afterChange } = useFactor(
    () => ({
      form: form && 'change' in form ? form : null,
      password: asking?.factor.password ?? false,
      code: asking?.factor.code ?? null,
      waitDays: asking?.waitDays ?? null,
    }),
    passkeys,
  );
  const factorProblem = $derived(problemOf('assistant', { inline: true }));
  const problem = $derived.by(() => {
    if (factorProblem) return factorProblem.message;
    if (form && 'problem' in form && form.problem === 'later') return m['allow.later']();
    return undefined;
  });

  const withPasskey = (target: HTMLFormElement | null) => {
    void passkeys.confirm(target, 'assistant');
  };

  let main = $state<HTMLElement>();
  const title = $derived(asking ? m['allow.title'](who) : m['allow.unknown-title']());
</script>

<svelte:head>
  <title>{asking ? m['allow.page-title'](who) : m['allow.unknown-page-title']()}</title>
</svelte:head>

{#snippet back(text: string)}
  <a href={asking?.back} rel="external noreferrer" class={buttonClasses('outline', 'default')}>
    {text}
  </a>
{/snippet}

<main bind:this={main} tabindex="-1" class="page focus-visible:outline-hidden">
  <PageHeader {title} />
  <Card>
    {#if !asking}
      <p>{m['allow.unknown']()}</p>
      <p>{m['allow.unknown-key']()}</p>
      <Button href={resolve('/')} class="wide-on-phone">{m['allow.unknown-home']()}</Button>
    {:else}
      <!-- A new summary for every attempt, so it takes the focus again. -->
      {#key [form, passkeys.attempts]}
        {#if problem}
          <ErrorSummary
            heading={m['allow.failed'](who)}
            message={problem}
            fields={fieldsOf('allow', factorProblem)}
          />
        {/if}
      {/key}
      <p class="font-semibold">{m['allow.only-if'](who)}</p>

      <div class="flex flex-col gap-1 rounded-lg bg-muted p-4">
        <p class="wrap-anywhere">{m['allow.signed-in-as']({ account: asking.account })}</p>
        {#if asking.households.length > 0}
          <p class="wrap-anywhere">
            {m['allow.households']({
              count: asking.households.length,
              names: asking.households.join(', '),
            })}
          </p>
        {/if}
        {#if !asking.managed}
          <form method="POST" action="?/other&{asking.fields}" use:enhance>
            <Button type="submit" variant="link" class="px-0!">
              {m['allow.other-account']()}
            </Button>
          </form>
        {/if}
      </div>

      {#if asking.hindrance === 'child'}
        <p>{m['allow.adults'](who)}</p>
        {@render back(m['allow.back'](who))}
      {:else if asking.hindrance === 'too-many'}
        <p>{m['allow.full']({ ...who, count: asking.max })}</p>
        <div class="flex flex-wrap gap-3">
          <Button href={resolve('/security#access-keys')}>{m['allow.full-link']()}</Button>
          {@render back(m['allow.back'](who))}
        </div>
      {:else if asking.waitDays}
        <!-- After a recovery with a code (ADR-0030 §2). -->
        <p>{m['recovery-wait.action']({ count: asking.waitDays })}</p>
        {@render back(m['allow.back'](who))}
      {:else}
        <div class="flex flex-col gap-2">
          <p id="allow-gets">{m['allow.gets'](who)}</p>
          <ul aria-labelledby="allow-gets" class="flex list-disc flex-col gap-1 pl-5">
            <li>{m['allow.gets-tasks']()}</li>
            <li>{m['allow.gets-household']({ count: asking.households.length })}</li>
          </ul>
        </div>
        <p>{m['allow.not']()}</p>

        <form
          method="POST"
          action="?/allow&{asking.fields}"
          use:enhance={afterChange(() => main)}
          class="flex flex-col gap-4"
        >
          <div class="flex flex-col gap-1">
            <!-- The label around the box makes the whole line its target (UI-8). -->
            <label class="flex min-h-11 items-center gap-3">
              <input
                name="mayMark"
                type="checkbox"
                class="size-5 shrink-0 accent-primary"
                checked={form && 'mayMark' in form ? form.mayMark : false}
                aria-describedby="allow-mark-help"
              />
              {m['allow.may-mark']()}
            </label>
            <p id="allow-mark-help" class="text-sm text-muted-foreground">
              {m['access-keys.may-mark-help']()}
            </p>
          </div>
          <!-- All of it before the button, as whoever presses it agrees to it (§3). -->
          <div class="flex flex-col gap-2">
            <p>{m['allow.agree-company'](who)}</p>
            <p>{m['allow.agree-assistants'](who)}</p>
            <p>{m['allow.agree-ends'](who)}</p>
            <p>{m['allow.agree']({ ...who, address: asking.returnsTo })}</p>
          </div>
          <FactorFields
            id="allow"
            password={asking.factor.password}
            code={asking.factor.code}
            passkey={asking.factor.passkey && passkeys.supported}
            submit={m['allow.submit']()}
            onpasskey={withPasskey}
            problem={factorProblem?.message}
            field={factorProblem?.field}
          >
            {@render back(m['allow.cancel']())}
          </FactorFields>
        </form>
      {/if}
    {/if}
  </Card>
</main>
