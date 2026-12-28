<script lang="ts">
  import { resolve } from '$app/paths';
  import type { ResolvedPathname } from '$app/types';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  const child = $derived(data.invitation?.child ?? '');
  /** Why they can't accept now, in words. */
  const problem = $derived.by(() => {
    switch (data.invitation?.problem) {
      case 'already':
        return m['guardian-invitation.already']({ name: child });
      case 'for-an-adult':
        return m['guardian-invitation.for-an-adult']();
      case 'two-factors':
        return data.twoFactorOffered
          ? m['guardian-invitation.two-factors']()
          : m['children.two-factors-not-offered']();
      case 'recovery-wait':
        return m['recovery-wait.action']({ count: data.waitDays ?? 0 });
      default:
        return undefined;
    }
  });
  /** Whether they can never accept it, so what it is to doesn't matter. */
  const notForThem = $derived(
    data.invitation?.problem === 'already' || data.invitation?.problem === 'for-an-adult',
  );
  const noConsent = $derived(form?.consent ? m['guardian-invitation.no-consent']() : undefined);
</script>

<svelte:head>
  <title>{m['invitation.page-title']()}</title>
</svelte:head>

{#snippet link(to: { href: ResolvedPathname; text: string })}
  <a href={to.href} class="flex min-h-11 items-center self-start underline underline-offset-4">
    {to.text}
  </a>
{/snippet}

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  {#if !data.works}
    <h1 class="text-2xl font-semibold">{m['invitation.title-expired']()}</h1>
    <p>{m['invitation.expired']()}</p>
  {:else if !data.invitation}
    <h1 class="text-2xl font-semibold">{m['guardian-invitation.signed-out-title']()}</h1>
    <p>{m['guardian-invitation.signed-out']()}</p>
    <a
      href={resolve('/sign-in?next=guardian-invitation')}
      class="inline-flex h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground"
    >
      {m['invitation.sign-in']()}
    </a>
    <p>{m['guardian-invitation.new-here']()}</p>
    {@render link({ href: resolve('/sign-up'), text: m['invitation.create-account']() })}
  {:else}
    <h1 class="text-2xl font-semibold wrap-anywhere">
      {m['guardian-invitation.title']({ name: child })}
    </h1>
    <!-- A new summary for every attempt, so it takes the focus again. -->
    {#key form}
      {#if noConsent}
        <ErrorSummary
          heading={m['guardian-invitation.failed']()}
          message={m['household.check']()}
          fields={[{ id: 'consent', problem: noConsent }]}
        />
      {/if}
    {/key}
    {#if !notForThem}
      <p class="wrap-anywhere">{m['guardian-invitation.intro']({ name: child })}</p>
      <p>{m['co-guardians.together']()}</p>
      <p>{m['guardian-invitation.seen']()}</p>
    {/if}
    {#if problem}
      <p class="font-medium wrap-anywhere">{problem}</p>
      {#if data.invitation.problem === 'two-factors' && data.twoFactorOffered}
        {@render link({ href: resolve('/security'), text: m['security.title']() })}
      {:else if data.invitation.problem === 'already'}
        {@render link({ href: resolve('/children'), text: m['children.title']() })}
      {/if}
    {:else if data.confirm}
      <!-- Accepting needs a recent sign-in (ADR-0010 §6); the security page says so. -->
      <p>{m['remove.confirm']()}</p>
      {@render link({
        href: resolve('/security?confirm=child-request'),
        text: m['remove.confirm-link'](),
      })}
    {:else}
      <form method="POST" use:enhance class="flex flex-col gap-4">
        <div>
          <input type="hidden" name="shown-in" value={getLocale()} />
          <!-- Never ticked before they tick it (PRIN-14). -->
          <label class="flex min-h-11 items-start gap-3 py-2">
            <input
              id="consent"
              name="consent"
              type="checkbox"
              class="mt-0.5 size-5 shrink-0 accent-primary"
              aria-invalid={noConsent ? true : undefined}
              aria-describedby={noConsent ? 'consent-problem' : undefined}
            />
            {m['approve-device.consent']()}
          </label>
          <FieldProblem id="consent-problem" problem={noConsent} />
        </div>
        <Button type="submit" class="w-full">{m['guardian-invitation.accept']()}</Button>
      </form>
    {/if}
  {/if}
</main>
