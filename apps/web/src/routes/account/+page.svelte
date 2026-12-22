<script lang="ts">
  import { enhance } from '$app/forms';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  /** What the form shows: what was typed when saving didn't work, the saved name otherwise. */
  const values = $derived(form?.values ?? data.details);
  /** Why the name wasn't accepted, next to its field (UI-10). */
  const problem = $derived(form?.invalid ? m['account.name-invalid']() : undefined);
</script>

<svelte:head>
  <title>{m['account.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['account.title']()}</h1>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.conflict}
      <ErrorSummary heading={m['account.failed']()} message={m['account.conflict']()} />
      <!-- The name as saved now, to compare with what is still in the form (ADR-0019 §5). -->
      <p class="rounded-lg border p-4 wrap-break-word">
        {m['account.name-now']({ name: form.conflict })}
      </p>
    {:else if problem}
      <ErrorSummary
        heading={m['account.failed']()}
        message={m['household-setup.check']()}
        fields={[{ id: 'name', problem }]}
      />
    {/if}
  {/key}

  <p role="status" class="empty:hidden">{form?.saved ? m['account.saved']() : ''}</p>

  <form method="POST" action="?/name" use:enhance class="flex flex-col gap-4">
    <input type="hidden" name="version" value={values.version} />
    <div class="flex flex-col gap-2">
      <Label for="name">{m['account.name']()}</Label>
      <Input
        id="name"
        name="name"
        autocomplete="name"
        required
        maxlength={100}
        value={values.name}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? 'name-hint name-problem' : 'name-hint'}
      />
      <p id="name-hint" class="text-sm text-muted-foreground">{m['account.name-hint']()}</p>
      <FieldProblem id="name-problem" {problem} />
    </div>
    <Button type="submit">{m['account.save-name']()}</Button>
  </form>

  <dl class="flex flex-col gap-1">
    <dt class="text-sm font-medium">{m['account.email']()}</dt>
    <dd class="wrap-break-word">{data.details.email}</dd>
  </dl>
  {#if data.flags['email-change']}
    <a
      href={resolve('/security#email')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['account.change-email']()}
    </a>
  {/if}
</main>
