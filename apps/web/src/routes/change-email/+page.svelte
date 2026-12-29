<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import ReportContact from '#lib/components/ReportContact.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { dayText } from '#lib/intl.js';
  import { trailStart } from '#lib/sections.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();

  /** What became of the link: changed, or why not; nothing while it can still be used. */
  const outcome = $derived.by(() => {
    if (form?.changed) return 'changed';
    if (form?.started) return 'started';
    if (form?.error && form.error !== 'terms') return form.error;
    if (data.otherAccount) return 'other-account';
    return data.address ? undefined : 'expired';
  });

  /** The outcome in words (CODE-13). */
  const status = $derived.by(() => {
    switch (outcome) {
      case 'changed':
        return m['change-email.done']({ email: form?.changed ?? '' });
      case 'started':
        return m['take-over.started']({ day: dayText(form?.started ?? '', data.locale) });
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
</script>

<svelte:head>
  <title>
    {data.managed ? m['take-over.page-title']() : m['change-email.page-title']()}
  </title>
</svelte:head>

<main class="page">
  <PageHeader
    {title}
    trail={[
      trailStart(data.trailFrom),
      { href: resolve('/account'), text: m['account.title']() },
      { href: resolve('/security'), text: m['security.title']() },
    ]}
    {status}
  />

  <Card>
    {#if outcome === 'expired' || outcome === 'taken'}
      <!-- The address stays as it was: where to ask for a new link, or choose another address. -->
      <Button
        href={resolve(data.managed ? '/security#take-over' : '/security#email')}
        class="wide-on-phone"
      >
        {data.managed ? m['security.title']() : m['change-email.settings']()}
      </Button>
    {:else if outcome === 'started'}
      <Button href={resolve('/security#take-over')} class="wide-on-phone">
        {m['take-over.see']()}
      </Button>
    {:else if outcome}
      <Button href={resolve('/')} class="wide-on-phone">{m['change-email.continue']()}</Button>
    {:else if data.managed}
      <p class="wrap-break-word">{m['take-over.confirm']({ email: data.address ?? '' })}</p>
      <p>{data.guarded ? m['take-over.wait']() : m['take-over.wait-adult']()}</p>
      <p>{m['take-over.worried']()}</p>
      <ReportContact contact={data.contact} />
      <p>{m['take-over.after-wait']()}</p>
      <ul class="flex list-disc flex-col gap-2 pl-5">
        {#if data.guarded}
          <li>{m['take-over.guardians']()}</li>
        {/if}
        <li>{m['take-over.heads']()}</li>
        <li>{m['take-over.signed-out']()}</li>
        <li>{m['take-over.next-by-email']()}</li>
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
      <form method="POST" use:enhance class="flex flex-col items-start gap-4">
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
            <a
              href={data.terms}
              target="_blank"
              rel="external noopener noreferrer"
              class="flex min-h-11 items-center self-start underline underline-offset-4"
            >
              {m['household-setup.read-terms']()}
            </a>
            <FieldProblem id="terms-problem" problem={termsProblem} />
          </div>
        {/if}
        <Button type="submit" class="wide-on-phone">{m['take-over.submit']()}</Button>
      </form>
    {:else}
      <p class="wrap-break-word">{m['change-email.intro']({ email: data.address ?? '' })}</p>
      <form method="POST" use:enhance>
        <Button type="submit" class="wide-on-phone">{m['change-email.confirm']()}</Button>
      </form>
    {/if}
  </Card>
</main>
