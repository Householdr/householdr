<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import MemberAdded from '#lib/components/MemberAdded.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['household.add-adult-page']({ household: data.household })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['household.add-adult']()}
    trail={[sectionLink('household', params.household)]}
    status={form?.added ? m['household.added']({ name: form.added }) : ''}
  />

  <MemberAdded
    name={form?.added}
    privacy={data.privacy}
    setup={data.setup !== null}
    household={params.household}
  />

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.invalid}
      <ErrorSummary heading={m['household.add-failed']()} message={m['household.invalid-name']()} />
    {/if}
  {/key}

  <Card>
    <p>{m['household.add-adult-intro']()}</p>

    <form method="POST" use:enhance class="flex max-w-md flex-col gap-4">
      <div class="flex flex-col gap-2">
        <Label for="name">{m['household.name']()}</Label>
        <Input
          id="name"
          name="name"
          autocomplete="off"
          required
          maxlength={100}
          aria-invalid={form?.invalid ? 'true' : undefined}
          value={form?.name ?? ''}
        />
      </div>
      <!-- One filled button: once someone is added, that is the one to continue. -->
      <Button
        type="submit"
        variant={form?.added && data.setup ? 'outline' : 'default'}
        class="wide-on-phone"
      >
        {m['household.add']()}
      </Button>
    </form>
  </Card>
</main>
