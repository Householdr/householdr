<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FactorFields from '#lib/components/FactorFields.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import SignOutForm from '#lib/components/SignOutForm.svelte';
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
  /** Why this account can't allow it, in words (CODE-13). */
  const reason = $derived.by(() => {
    if (!asking) return undefined;
    if (asking.hindrance === 'child') return m['allow.adults'](who);
    if (asking.hindrance === 'too-many') return m['allow.full']({ ...who, count: asking.max });
    // After a recovery with a code (ADR-0030 §2).
    if (asking.waitDays) return m['recovery-wait.action']({ count: asking.waitDays });
    return undefined;
  });
  const titles = $derived.by(() => {
    if (!asking) {
      return { page: m['allow.unknown-page-title'](), heading: m['allow.unknown-title']() };
    }
    return reason === undefined
      ? { page: m['allow.page-title'](who), heading: m['allow.title'](who) }
      : { page: m['allow.cannot-page-title'](who), heading: m['allow.cannot-title'](who) };
  });
</script>

<svelte:head>
  <title>{titles.page}</title>
</svelte:head>

{#snippet back(text: string, wide = false)}
  <a
    href={asking?.back}
    rel="external noreferrer"
    class={[buttonClasses('outline'), wide && 'wide-on-phone']}
  >
    {text}
  </a>
{/snippet}

{#snippet signedInAs()}
  {#if asking}
    <div class="flex flex-col gap-3 rounded-lg bg-muted p-4">
      <div class="flex flex-col gap-1">
        <p class="wrap-anywhere">{m['allow.signed-in-as']({ account: asking.account })}</p>
        {#if asking.households.length > 0}
          <p class="wrap-anywhere">
            {m['allow.households']({
              count: asking.households.length,
              names: asking.households.join(', '),
            })}
          </p>
        {/if}
      </div>
      {#if !asking.managed}
        <SignOutForm action="?/other&{asking.fields}">
          <Button type="submit" variant="outline">{m['allow.other-account']()}</Button>
        </SignOutForm>
      {/if}
    </div>
  {/if}
{/snippet}

<main bind:this={main} tabindex="-1" class="page focus-visible:outline-hidden">
  <PageHeader title={titles.heading} />
  <Card>
    {#if !asking}
      <p>{m['allow.unknown']()}</p>
      <p>{m['allow.unknown-key']()}</p>
      <Button href={resolve('/')} class="wide-on-phone">{m['allow.unknown-home']()}</Button>
    {:else if reason !== undefined}
      <p>{reason}</p>
      {@render signedInAs()}
      <div class="flex flex-wrap gap-3">
        {#if asking.hindrance === 'too-many'}
          <Button href={resolve('/security#access-keys')} class="wide-on-phone">
            {m['allow.full-link']()}
          </Button>
        {/if}
        {@render back(m['allow.back'](who), true)}
      </div>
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
      {@render signedInAs()}

      <section aria-labelledby="allow-gets" class="flex flex-col gap-2">
        <h2 id="allow-gets" class="text-lg font-semibold">{m['allow.gets'](who)}</h2>
        <ul class="flex list-disc flex-col gap-1 ps-5">
          <li>{m['allow.gets-tasks']()}</li>
          <li>{m['allow.gets-household']()}</li>
        </ul>
        <p>{m['allow.gets-later']()}</p>
        <p>{m['allow.not'](who)}</p>
        {#if asking.already}
          <p>{m['allow.already'](who)}</p>
        {/if}
      </section>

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
            {m['allow.may-mark'](who)}
          </label>
          <p id="allow-mark-help" class="text-sm text-muted-foreground">
            {m['allow.may-mark-help'](who)}
          </p>
        </div>
        <!-- All of it before the buttons, as whoever allows it agrees to it (§3). -->
        <section aria-labelledby="allow-agree" class="flex flex-col gap-2">
          <h2 id="allow-agree" class="text-lg font-semibold">{m['allow.agree-title']()}</h2>
          <p>{m['allow.agree-company'](who)}</p>
          <p>{m['allow.agree-assistants'](who)}</p>
          <p>{m['allow.agree-ends'](who)}</p>
          <p>{m['allow.agree']({ address: asking.returnsTo })}</p>
        </section>
        <FactorFields
          id="allow"
          legend={m['allow.confirm']()}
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
  </Card>
</main>
