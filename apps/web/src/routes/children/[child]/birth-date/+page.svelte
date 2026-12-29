<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import AskGuardians from '#lib/components/AskGuardians.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useOneSubmit } from '#lib/hooks/use-one-submit.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { trailStart } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  // What was entered stays after a refusal (UI-10).
  const submit = useOneSubmit()(({ update }) => update({ reset: false }));
  const name = $derived(data.name);
  const problem = $derived(
    form?.problem === 'invalid' ? m['child-birth-date.invalid']() : undefined,
  );
</script>

<svelte:head>
  <title>{m['child-birth-date.page-title']({ name })}</title>
</svelte:head>

{#snippet field(label: string)}
  <form method="POST" use:enhance={submit} class="flex flex-col gap-4">
    <div class="flex flex-col gap-2">
      <Label for="birth-date">{m['household.birth-date']()}</Label>
      <Input
        id="birth-date"
        name="birthDate"
        type="date"
        required
        value={form?.birthDate ?? data.birthDate}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? 'birth-date-problem' : undefined}
      />
      <FieldProblem id="birth-date-problem" {problem} />
    </div>
    <Button type="submit" class="wide-on-phone">
      <span class="min-w-0 whitespace-normal">{label}</span>
    </Button>
  </form>
{/snippet}

<main class="page">
  <PageHeader
    title={m['child-birth-date.title']({ name })}
    trail={[
      trailStart(data.trailFrom),
      { href: resolve('/account'), text: m['account.title']() },
      { href: resolve('/children'), text: m['children.title']() },
    ]}
  />

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.problem === 'by-operator'}
      <ErrorSummary
        heading={m['settings.failed']()}
        message={m['child-birth-date.by-operator']()}
      />
    {:else if form?.problem === 'later'}
      <ErrorSummary
        heading={m['guardian-requests.not-asked']()}
        message={m['guardian-requests.later']()}
      />
    {:else if problem}
      <ErrorSummary
        heading={m['settings.failed']()}
        message={m['household.check']()}
        fields={[{ id: 'birth-date', problem }]}
      />
    {/if}
  {/key}

  <Card>
    <p class="wrap-anywhere">{m['child-birth-date.intro']({ name })}</p>

    {#if data.takingOver}
      <p class="wrap-anywhere">{m['children.not-while-taking-over']({ name })}</p>
    {:else if data.others}
      <AskGuardians linked asked={data.asked} confirm={data.confirm}>
        {@render field(m['guardian-requests.ask']())}
      </AskGuardians>
    {:else if data.confirm}
      <!-- This needs a recent sign-in, as deleting the account does (ADR-0010 §6). -->
      <p>{m['remove.confirm']()}</p>
      <Button href={resolve('/security?confirm=child-request')} class="wide-on-phone">
        {m['remove.confirm-link']()}
      </Button>
    {:else}
      {@render field(m['profile.save']())}
    {/if}
  </Card>
</main>
