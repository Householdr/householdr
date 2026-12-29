<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { deviceName } from '#lib/device-name.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { trailStart } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();

  /** Why there is no device to approve, in words (CODE-13). */
  const problem = $derived.by(() => {
    const error = form?.error ?? data.problem;
    if (error === 'limit') return m['approve-device.limit']();
    if (error === 'not-found') return m['approve-device.not-found']();
    return undefined;
  });

  /** Offered for any device but one that asked for a child (ADR-0010 §4). */
  const ownOffered = $derived(!data.device?.forChild);
  /** The field the choice's problem leads to. */
  const firstChoice = $derived(
    ownOffered
      ? 'account-own'
      : [...(data.children?.accounts ?? []), ...(data.children?.profiles ?? [])][0]?.value,
  );

  /** What the approver still has to choose or tick, and the field it is about (CODE-13). */
  const missing = $derived.by(() => {
    if (form?.error === 'account' && firstChoice)
      return { id: firstChoice, problem: m['approve-device.no-one']() };
    if (form?.error === 'consent')
      return { id: 'consent', problem: m['approve-device.no-consent']() };
    return undefined;
  });
  const chosen = $derived(form && 'chosen' in form ? form.chosen : undefined);

  /** Each step's own, so a screen reader hears that the page moved on. */
  const title = $derived.by(() => {
    if (data.approved && !form) return m['approve-device.approved-page-title']();
    if (data.device) return m['approve-device.found-page-title']();
    return m['approve-device.page-title']();
  });

  const asked = (minutes: number) =>
    minutes < 1 ? m['approve-device.now']() : m['approve-device.minutes-ago']({ count: minutes });

  const heading = $derived(
    data.approved && !form
      ? m['approve-device.approved-title']()
      : data.device
        ? m['approve-device.found-title']()
        : m['approve-device.title'](),
  );
</script>

{#snippet choice(value: string, id: string, name: string, detail?: string, first = false)}
  <!-- The label around the radio makes the whole line its target (UI-8). -->
  <label class="flex min-h-11 items-center gap-3">
    <input
      {id}
      type="radio"
      name="account"
      {value}
      required
      checked={chosen === value}
      data-first={first ? '' : undefined}
      class="size-5 shrink-0 accent-primary"
      aria-describedby={form?.error === 'account' ? 'account-problem' : undefined}
    />
    <span class="min-w-0 wrap-anywhere">
      {name}
      {#if detail}
        <span class="block text-sm text-muted-foreground">{detail}</span>
      {/if}
    </span>
  </label>
{/snippet}

<svelte:head>
  <title>{title}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={heading}
    trail={[
      trailStart(data.trailFrom),
      { href: resolve('/account'), text: m['account.title']() },
      { href: resolve('/security'), text: m['security.title']() },
    ]}
  />
  <Card>
    {#if data.approved && !form}
      <p>
        {data.approved === 'child'
          ? m['approve-device.child-approved']()
          : m['approve-device.approved']()}
      </p>
    {:else if data.device}
      {#key form}
        {#if missing}
          <ErrorSummary
            heading={m['approve-device.not-approved']()}
            message={m['household.check']()}
            fields={[missing]}
          />
        {/if}
      {/key}
      <p>{m['approve-device.compare']()}</p>
      <dl class="flex flex-col gap-4 rounded-lg bg-muted p-4">
        <div>
          <dt class="text-sm font-medium">{m['device.code']()}</dt>
          <dd><code class="text-2xl font-semibold tracking-wider">{data.device.code}</code></dd>
        </div>
        <div>
          <dt class="text-sm font-medium">{m['approve-device.device']()}</dt>
          <dd class="wrap-break-word">{deviceName(data.device)}</dd>
        </div>
        <div>
          <dt class="text-sm font-medium">{m['approve-device.asked']()}</dt>
          <dd>{asked(data.device.minutesAgo)}</dd>
        </div>
        {#if !data.children && ownOffered}
          <div>
            <dt class="text-sm font-medium">{m['approve-device.account']()}</dt>
            <dd class="wrap-anywhere">{data.account}</dd>
          </div>
        {/if}
      </dl>
      {#if data.children || ownOffered}
        <p class="font-medium">
          {data.children ? m['approve-device.warning-chosen']() : m['approve-device.warning']()}
        </p>
      {/if}
      {#if data.refused}
        <p>{m['approve-device.others']()}</p>
      {:else if data.shared}
        <!-- What the guardian accepts with it (ADR-0010 §7, clarification). -->
        <p>{m['approve-device.shared']()}</p>
      {/if}
      {#if data.children || data.device.forChild}
        <!-- Why a child isn't among the choices below (ADR-0010 §9). -->
        {#each data.ofAge as name, index (index)}
          <p class="wrap-break-word">{m['child.consent-age']({ name })}</p>
        {/each}
      {/if}
      {#if data.waitDays}
        <!-- After a recovery with a code (ADR-0030 §2). -->
        <p>{m['recovery-wait.action']({ count: data.waitDays })}</p>
      {:else if !data.children && !ownOffered}
        <!-- It asked for a child, so it never signs in to the approver's own account (ADR-0010 §4). -->
        {#if data.ofAge.length === 0 && !data.refused}
          <p>{m['approve-device.childs']()}</p>
        {/if}
      {:else if data.confirm}
        <!-- Approving needs a recent sign-in (ADR-0010 §4, §6); the security page confirms it. -->
        <p>{m['remove.confirm']()}</p>
        <Button href={resolve('/security?confirm=approve-device')} class="wide-on-phone">
          {m['remove.confirm-link']()}
        </Button>
      {:else}
        <!-- A refusal shows with the page loaded again, as without JavaScript: the code is gone. -->
        <form
          method="POST"
          action="?/approve"
          use:enhance={() =>
            ({ update }) =>
              update({ refreshAll: true, reset: false })}
          class="group flex flex-col gap-4"
        >
          <input type="hidden" name="device" value={data.device.id} />
          {#if data.children}
            <!-- Nobody is chosen beforehand, so a child never gets a guardian's account by mistake, or
               the other way round (ADR-0010 §4). -->
            <fieldset class="flex min-w-0 flex-col gap-2">
              <legend class="mb-2 font-semibold">{m['approve-device.who']()}</legend>
              {#if ownOffered}
                {@render choice('own', 'account-own', m['approve-device.me'](), data.account)}
              {/if}
              {#each data.children.accounts as child (child.value)}
                {@render choice(child.value, child.value, child.name, child.household)}
              {/each}
              {#each data.children.profiles as child (child.value)}
                {@render choice(child.value, child.value, child.name, child.household, true)}
              {/each}
              <FieldProblem
                id="account-problem"
                problem={form?.error === 'account' ? m['approve-device.no-one']() : undefined}
              />
            </fieldset>
            {#if data.children.profiles.length > 0}
              <!-- Shown while a child without an account is chosen, also without JavaScript. -->
              <div class="hidden flex-col gap-1 group-has-[[data-first]:checked]:flex">
                <p>{m['approve-device.first']()}</p>
                <input type="hidden" name="shown-in" value={getLocale()} />
                <!-- Never ticked before the guardian ticks it (PRIN-14). -->
                <label class="flex min-h-11 items-start gap-3 py-2">
                  <input
                    id="consent"
                    name="consent"
                    type="checkbox"
                    class="mt-0.5 size-5 shrink-0 accent-primary"
                    aria-invalid={missing?.id === 'consent' ? true : undefined}
                    aria-describedby={missing?.id === 'consent' ? 'consent-problem' : undefined}
                  />
                  {m['approve-device.consent']()}
                </label>
                <FieldProblem
                  id="consent-problem"
                  problem={missing?.id === 'consent' ? missing.problem : undefined}
                />
              </div>
            {/if}
          {:else}
            <input type="hidden" name="account" value="own" />
          {/if}
          <Button type="submit" class="wide-on-phone">{m['approve-device.approve']()}</Button>
        </form>
      {/if}
    {:else}
      <!-- A new summary for every attempt, so it takes the focus again. -->
      {#key form}
        {#if problem}
          <ErrorSummary
            heading={m['approve-device.failed']()}
            message={problem}
            fields={[{ id: 'code', problem }]}
          />
        {/if}
      {/key}
      <p id="code-hint">{m['approve-device.intro']()}</p>
      {#if data.children}
        <p>{m['approve-device.child-hint']()}</p>
      {/if}
      <form method="POST" action="?/find" use:enhance class="flex flex-col gap-4">
        <div class="flex flex-col gap-2">
          <Label for="code">{m['approve-device.code']()}</Label>
          <Input
            id="code"
            name="code"
            autocomplete="off"
            autocapitalize="characters"
            spellcheck="false"
            required
            maxlength={30}
            value={form?.typed ?? ''}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? 'code-hint code-problem' : 'code-hint'}
          />
          <FieldProblem id="code-problem" {problem} />
        </div>
        <Button type="submit" class="wide-on-phone">{m['approve-device.find']()}</Button>
      </form>
    {/if}
  </Card>
</main>
