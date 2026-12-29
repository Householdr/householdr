<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  /** The id of the name field a refusal is about: an area's, or the new one's. */
  const refusedId = $derived(form?.problem ? (form.areaId ? `area-${form.areaId}` : 'name') : '');
  /**
   * Why the name won't do: for one taken, the area that has it as the reader reads it, which may
   * not be how the household reads it (ADR-0007 §6, clarification); the list may lack it if it is
   * that new.
   */
  const problem = $derived.by(() => {
    if (form?.problem !== 'taken') return form?.problem ? m['areas.invalid']() : '';
    const area = data.areas.find(({ id }) => id === form.takenBy);
    return area ? m['areas.taken-by']({ area: area.name }) : m['areas.taken']();
  });

  /** What the status says after a change. */
  const status = $derived(
    form?.added
      ? m['areas.added']({ name: form.added })
      : form?.renamed
        ? m['areas.renamed']({ name: form.renamed })
        : form?.removed
          ? m['areas.removed']({ name: form.removed })
          : '',
  );

  /** A name field's own attributes for its problem, if the server refused it (UI-10). */
  const described = (id: string) =>
    refusedId === id ? { 'aria-invalid': true, 'aria-describedby': `${id}-problem` } : {};
</script>

<svelte:head>
  <title>{m['areas.page-title']({ household: data.household })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['areas.title']()}
    trail={[sectionLink('tasks', params.household)]}
    intro={data.alone ? m['areas.intro-alone']() : m['areas.intro']()}
  />

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.problem}
      <ErrorSummary
        heading={m['areas.failed']()}
        message={m['tasks.check']()}
        fields={[{ id: refusedId, problem }]}
      />
    {/if}
  {/key}

  <p role="status" class="wrap-break-word empty:hidden">{status}</p>

  {#if data.mayChange}
    <Card as="section" aria-labelledby="add-area">
      <h2 id="add-area" class="text-lg font-semibold">{m['areas.add']()}</h2>
      <form method="POST" action="?/add" use:enhance class="flex max-w-md flex-col gap-2">
        <Label for="name">{m['areas.name']()}</Label>
        <Input
          id="name"
          name="name"
          required
          maxlength={50}
          autocomplete="off"
          value={refusedId === 'name' ? form?.name : ''}
          {...described('name')}
        />
        <FieldProblem id="name-problem" problem={refusedId === 'name' ? problem : undefined} />
        <Button type="submit" class="wide-on-phone">{m['areas.add']()}</Button>
      </form>
    </Card>
  {/if}

  {#if data.areas.length === 0}
    <Card><p>{m['areas.none']()}</p></Card>
  {:else if !data.mayChange}
    <Card>
      <ul aria-label={m['areas.title']()} class="rows">
        {#each data.areas as area (area.id)}
          <li class="py-3">{area.name}</li>
        {/each}
      </ul>
    </Card>
  {:else}
    <Card>
      <ul aria-label={m['areas.title']()} class="rows">
        {#each data.areas as area (area.id)}
          {@const id = `area-${area.id}`}
          <li class="flex flex-col gap-3 py-4">
            <form method="POST" action="?/rename" use:enhance class="flex max-w-md flex-col gap-2">
              <input type="hidden" name="areaId" value={area.id} />
              <!-- The name as shown, so saving it unchanged keeps a catalogue area following it. -->
              <input type="hidden" name="shown-name" value={area.name} />
              <Label for={id}>{area.name}</Label>
              <Input
                {id}
                name="name"
                required
                maxlength={50}
                autocomplete="off"
                value={refusedId === id ? form?.name : area.name}
                {...described(id)}
              />
              <FieldProblem id="{id}-problem" problem={refusedId === id ? problem : undefined} />
              <Button type="submit" variant="outline" class="self-start">
                {m['areas.rename']({ name: area.name })}
              </Button>
            </form>
            <form method="POST" action="?/remove" use:enhance>
              <input type="hidden" name="areaId" value={area.id} />
              <Button type="submit" variant="outline">
                {m['areas.remove']({ name: area.name })}
              </Button>
            </form>
          </li>
        {/each}
      </ul>
    </Card>
  {/if}
</main>
