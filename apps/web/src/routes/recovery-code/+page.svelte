<script lang="ts">
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { form }: PageProps = $props();

  /** Why it didn't work, in words; after repeated failures, how long until the next try. */
  const problem = $derived.by(() => {
    if (form?.error === 'incorrect') return m['recovery.incorrect']();
    if (form?.error !== 'wait') return undefined;
    return form.seconds < 60
      ? m['reset.wait-seconds']({ count: form.seconds })
      : m['reset.wait-minutes']({ count: Math.ceil(form.seconds / 60) });
  });
</script>

<svelte:head>
  <title>{m['recovery.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['recovery.title']()}</h1>
  <p>{m['recovery.intro']()}</p>

  {#key form}
    {#if problem}
      <ErrorSummary heading={m['recovery.failed']()} message={problem} />
    {/if}
  {/key}

  <form method="POST" use:enhance class="flex flex-col gap-4">
    <div class="flex flex-col gap-2">
      <Label for="email">{m['recovery.email']()}</Label>
      <Input
        id="email"
        name="email"
        type="email"
        autocomplete="username"
        required
        value={form?.email ?? ''}
      />
    </div>
    <div class="flex flex-col gap-2">
      <Label for="code">{m['recovery.code']()}</Label>
      <Input
        id="code"
        name="code"
        autocomplete="one-time-code"
        autocapitalize="none"
        spellcheck="false"
        required
        aria-describedby="code-hint"
      />
      <p id="code-hint" class="text-sm text-muted-foreground">
        {m['sign-in-code.recovery-code-hint']()}
      </p>
    </div>
    <Button type="submit" class="mt-2 w-full">{m['recovery.submit']()}</Button>
  </form>
</main>
