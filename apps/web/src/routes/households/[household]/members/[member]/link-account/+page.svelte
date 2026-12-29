<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useOneSubmit } from '#lib/hooks/use-one-submit.svelte.js';
  import { listOf } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  // The choice stays, to try again once what was in the way is solved.
  const submit = useOneSubmit()(({ update }) => update({ reset: false }));
  const name = $derived(data.name);
  const optionId = (index: number) => `child-${String(index)}`;
  /** The name of the account chosen, for the page that solves what is in the way. */
  const chosen = $derived(data.children.find(({ id }) => id === form?.child)?.name ?? name);

  /** Who looks after an account, by name, as on the page of their children. */
  const guardiansOf = ({ guardians }: (typeof data.children)[number]) =>
    listOf(
      guardians.map((one) => (one.me ? m['co-guardians.me']({ name: one.name }) : one.name)),
      data.locale,
    );

  /** Why the account wasn't linked, in words, and where that is solved. */
  const refusal = $derived.by(() => {
    if (form?.problem === 'birth-date')
      return {
        message: m['link-account.birth-date']({ name }),
        link: {
          href: resolve('/children/[child]/birth-date', { child: form.child }),
          text: m['child-birth-date.title']({ name: chosen }),
        },
      };
    if (form?.problem === 'guardians') {
      // Those without a name stand there once, with what to do when it isn't clear who they are.
      const known = form.guardians.filter((guardian) => guardian !== null);
      const unknown = known.length < form.guardians.length;
      const names = unknown ? [...known, m['link-account.another']()] : known;
      const message = m['link-account.guardians']({ name, names: listOf(names, data.locale) });
      return {
        message: unknown ? `${message} ${m['link-account.who']()}` : message,
        link: {
          href: resolve('/children/[child]/guardians', { child: form.child }),
          text: m['co-guardians.invite-title'](),
        },
      };
    }
    if (form?.problem === 'by-operator') return { message: m['link-account.by-operator']() };
    return undefined;
  });
  const missing = $derived(form?.problem === 'none' ? m['link-account.none']() : undefined);
</script>

<svelte:head>
  <title>{m['link-account.page-title']({ name, household: data.household })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['link-account.title']({ name })}
    trail={[
      sectionLink('household', params.household),
      {
        href: resolve('/households/[household]/members/[member]', params),
        text: m['profile.title']({ name }),
      },
    ]}
  />

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if refusal}
      <ErrorSummary heading={m['link-account.failed']()} {...refusal} />
    {:else if missing}
      <ErrorSummary
        heading={m['link-account.failed']()}
        message={m['household.check']()}
        fields={[{ id: optionId(0), problem: missing }]}
      />
    {/if}
  {/key}

  <Card>
    <p class="wrap-anywhere">{m['link-account.intro']({ name, household: data.household })}</p>
    <p class="wrap-anywhere">{m['link-account.stays']()}</p>
    <p class="wrap-anywhere">{m['link-account.devices']({ name })}</p>
    <a
      href={resolve('/children')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['link-account.see-devices']()}
    </a>

    {#if data.confirm}
      <!-- This needs a recent sign-in (ADR-0010 §6); the security page says so. -->
      <p>{m['remove.confirm']()}</p>
      <Button href={resolve('/security?confirm=child-request')} class="wide-on-phone">
        {m['remove.confirm-link']()}
      </Button>
    {:else}
      <form method="POST" use:enhance={submit} class="flex flex-col gap-4">
        <fieldset class="flex min-w-0 flex-col gap-2">
          <legend class="mb-2 font-semibold wrap-anywhere">
            {m['link-account.which']({ name })}
          </legend>
          <!-- None is chosen yet, also when there is one: it may be another child's. -->
          {#each data.children as child, index (child.id)}
            <!-- The label around the radio makes the whole line its target (UI-8). -->
            <label class="flex min-h-11 items-center gap-3">
              <input
                id={optionId(index)}
                type="radio"
                name="child"
                value={child.id}
                required
                checked={form?.child === child.id}
                class="size-5 shrink-0 accent-primary"
                aria-describedby={missing ? 'child-problem' : undefined}
              />
              <span class="min-w-0 wrap-anywhere">
                {child.name}
                <span class="block text-sm text-muted-foreground">
                  {child.households.length > 0
                    ? listOf(child.households, data.locale)
                    : m['approve-device.no-household']()}
                </span>
                <span class="block text-sm text-muted-foreground">
                  {m['co-guardians.are']({ names: guardiansOf(child) })}
                </span>
              </span>
            </label>
          {/each}
          <FieldProblem id="child-problem" problem={missing} />
        </fieldset>
        <Button type="submit" class="wide-on-phone">
          <span class="min-w-0 whitespace-normal">{m['link-account.submit']()}</span>
        </Button>
      </form>
    {/if}
  </Card>
</main>
