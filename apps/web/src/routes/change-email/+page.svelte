<script lang="ts">
  import { enhance, type SubmitFunction } from '$app/forms';
  import { resolve } from '$app/paths';
  import { tick } from 'svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();

  let heading: HTMLHeadingElement | undefined = $state();

  /** What became of the link: changed, or why not; nothing while it can still be used. */
  const outcome = $derived.by(() => {
    if (form?.changed) return 'changed';
    if (form?.error && form.error !== 'terms') return form.error;
    if (data.otherAccount) return 'other-account';
    return data.address ? undefined : 'expired';
  });

  /** The outcome in words (CODE-13). */
  const status = $derived.by(() => {
    switch (outcome) {
      case 'changed':
        return m['change-email.done']({ email: form?.changed ?? '' });
      case 'taken':
        return data.managed ? m['take-over.taken']() : m['change-email.taken']();
      case 'other-account':
        return m['change-email.other-account']();
      case 'expired':
        return m['change-email.expired']();
      default:
        return '';
    }
  });

  /** Why the child can't go on yet, in words, once refused (CODE-13). */
  const termsProblem = $derived(
    form?.error === 'terms' ? m['take-over.invalid-terms']() : undefined,
  );

  /** What the page is for: a new address, or a child who takes the account over (ADR-0010 §7). */
  const title = $derived(data.managed ? m['take-over.title']() : m['change-email.title']());

  // The button leaves once it is pressed, so the focus goes to the heading above the outcome
  // rather than to the top of the page (UI-7). With the button still there, the problem takes it.
  const keepFocus: SubmitFunction =
    () =>
    async ({ update }) => {
      await update();
      await tick();
      if (!termsProblem) heading?.focus();
    };
</script>

<svelte:head>
  <title>
    {data.managed ? m['take-over.page-title']() : m['change-email.page-title']()}
  </title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 tabindex="-1" bind:this={heading} class="text-2xl font-semibold">
    {title}
  </h1>

  <!-- Takes no room while empty, but stays in place to be announced (UI-12). -->
  <p role="status" class="wrap-break-word empty:-mb-6">{status}</p>

  {#if outcome === 'expired' || outcome === 'taken'}
    <!-- The address stays as it was: where to ask for a new link, or choose another address. -->
    <a
      href={resolve(data.managed ? '/security#take-over' : '/security#email')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {data.managed ? m['security.title']() : m['change-email.settings']()}
    </a>
  {:else if outcome}
    <a
      href={resolve('/')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['change-email.continue']()}
    </a>
  {:else if data.managed}
    <p class="wrap-break-word">{m['take-over.confirm']({ email: data.address ?? '' })}</p>
    <ul class="flex list-disc flex-col gap-2 pl-5">
      {#if data.guarded}
        <li>{m['take-over.guardians']()}</li>
      {/if}
      <li>{m['take-over.heads']()}</li>
      <li>{m['take-over.signed-out']()}</li>
      <li>{m['take-over.next']()}</li>
    </ul>
    <!-- A new summary for every attempt, so it takes the focus again. -->
    {#key form}
      {#if termsProblem}
        <ErrorSummary
          heading={m['take-over.failed']()}
          message={m['household-setup.check']()}
          fields={[{ id: 'terms', problem: termsProblem }]}
        />
      {/if}
    {/key}
    <form method="POST" use:enhance={keepFocus} class="flex flex-col items-start gap-4">
      {#if data.terms}
        <!-- As for whoever creates an account (ADR-0010 §1, clarification). -->
        <div class="flex flex-col gap-1">
          <label class="flex min-h-11 items-center gap-3">
            <input
              id="terms"
              name="terms"
              type="checkbox"
              class="size-5 shrink-0 accent-primary"
              required
              aria-invalid={termsProblem ? true : undefined}
              aria-describedby={termsProblem ? 'terms-problem' : undefined}
            />
            {m['household-setup.terms']()}
          </label>
          <a href={data.terms} target="_blank" rel="external noopener noreferrer" class="underline">
            {m['household-setup.read-terms']()}
          </a>
          <FieldProblem id="terms-problem" problem={termsProblem} />
        </div>
      {/if}
      <Button type="submit">{m['take-over.submit']()}</Button>
    </form>
  {:else}
    <p class="wrap-break-word">{m['change-email.intro']({ email: data.address ?? '' })}</p>
    <form method="POST" use:enhance={keepFocus}>
      <Button type="submit">{m['change-email.confirm']()}</Button>
    </form>
  {/if}
</main>
