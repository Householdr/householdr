<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useLeave } from '#lib/hooks/use-leave.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const leave = useLeave(() => data);
  /** The choice the form shows: what was sent when it was refused, "Former member" otherwise. */
  const chosen = $derived(form?.shownAs ?? 'former member');
  /** Who becomes head: what was sent when it was refused, no one in particular otherwise. */
  const successor = $derived(form?.successor ?? '');
</script>

<svelte:head>
  <title>{m['leave.page-title']({ household: data.household })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['leave.title']({ household: data.household })}
    trail={[sectionLink('household', params.household)]}
  />

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.problem}
      <ErrorSummary heading={m['leave.failed']()} message={leave.problem(form.problem)} />
    {/if}
  {/key}

  <Card>
    <!-- The last adult with an account is warned that leaving closes the household (ADR-0018 §2). -->
    {#if leave.closes}
      <p class="font-medium">
        {data.alone ? m['leave.last-adult-alone']() : m['leave.last-adult']()}
      </p>
    {/if}
    <!-- Alone, there is nobody to tell (ADR-0036 §2). -->
    {#if !(data.alone && leave.closes)}
      <p>{leave.intro}</p>
    {/if}
    <!-- Neither holds once the household is closed: no one is left to take work over or invite. -->
    {#if !leave.closes && !leave.agreed}
      <p>{m['leave.history']()}</p>
      <p>{m['leave.rejoin']()}</p>
    {/if}
    {#if data.hasCalendar}
      <p>{m['leave.calendar']()}</p>
      <a
        href={resolve('/account/calendar')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['leave.calendar-link']()}
      </a>
    {/if}
    {#if data.hasKeys}
      <p>{data.hasConnections ? m['leave.connections']() : m['leave.keys']()}</p>
      <a
        href={resolve('/security#access-keys')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['access-keys.notice-link']()}
      </a>
    {/if}
    {#if (leave.closes || leave.agreed) && data.waitDays}
      <!-- Closing the household waits after a recovery with a code (ADR-0030 §2). -->
      <p>{m['recovery-wait.action']({ count: data.waitDays })}</p>
    {:else}
      <form method="POST" use:enhance={leave.send} class="flex flex-col gap-6">
        <!-- What this page says leaving does: if that has changed, the page is shown again. -->
        <input type="hidden" name="expected" value={data.expected} />
        {#if leave.successors}
          <fieldset class="flex min-w-0 flex-col gap-2">
            <legend class="mb-2 font-semibold">{m['leave.successor']()}</legend>
            <p class="mb-2">{m['leave.last-head']()}</p>
            {#each leave.successors as option (option.value)}
              <label class="flex min-h-11 items-center gap-3">
                <input
                  id={option.id}
                  type="radio"
                  name="successor"
                  value={option.value}
                  required
                  checked={successor === option.value}
                  class="size-5 shrink-0 accent-primary"
                />
                <span class="min-w-0 wrap-break-word">{option.label}</span>
              </label>
            {/each}
            <p class="mt-2 text-sm text-muted-foreground">{leave.naming}</p>
          </fieldset>
        {/if}
        {#if leave.closes}
          <!-- Nobody can open the household any more, so there is nothing to choose (ADR-0018 §2). -->
          <input type="hidden" name="shownAs" value="former member" />
        {:else}
          <fieldset class="flex min-w-0 flex-col gap-2" aria-describedby="shown-as-hint">
            <legend class="mb-2 font-semibold">{m['leave.shown-as']()}</legend>
            {#each leave.options as option (option.value)}
              <!-- The label around the radio makes the whole line its target (UI-8). -->
              <label class="flex min-h-11 items-center gap-3">
                <input
                  id={option.id}
                  type="radio"
                  name="shownAs"
                  value={option.value}
                  required
                  checked={chosen === option.value}
                  class="size-5 shrink-0 accent-primary"
                />
                <span class="min-w-0 wrap-break-word">{option.label}</span>
              </label>
            {/each}
            <p id="shown-as-hint" class="mt-2 text-sm text-muted-foreground">
              {m['leave.shown-as-hint']()}
            </p>
          </fieldset>
        {/if}
        <div class="flex flex-wrap gap-2">
          <Button type="submit" variant="destructive" class="wide-on-phone">
            {leave.closes || leave.agreed ? m['leave.submit-closes']() : m['leave.submit']()}
          </Button>
          <Button
            href={resolve('/households/[household]', { household: params.household })}
            variant="outline"
            class="wide-on-phone"
          >
            {m['cancel']()}
          </Button>
        </div>
      </form>
    {/if}

    <!-- One plain line, without a heading or anything that stands out on a shared screen
       (ADR-0018 §8, clarification). -->
    {#if leave.support}
      <p class="text-sm wrap-break-word text-muted-foreground">
        {leave.support.before}<a
          href={leave.support.href}
          rel="external noreferrer"
          class="underline underline-offset-4"
        >
          {leave.support.site}
        </a>{leave.support.after}
      </p>
    {/if}
  </Card>
</main>
