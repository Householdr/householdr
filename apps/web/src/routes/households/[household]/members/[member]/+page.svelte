<script lang="ts">
  import { resolve } from '$app/paths';
  import AskGuardians from '#lib/components/AskGuardians.svelte';
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import InvitationLink from '#lib/components/InvitationLink.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import Row from '#lib/components/Row.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import barbell from '#lib/icons/barbell.js';
  import calendarDots from '#lib/icons/calendar-dots.js';
  import deviceMobile from '#lib/icons/device-mobile.js';
  import linkIcon from '#lib/icons/link.js';
  import trash from '#lib/icons/trash.js';
  import userCircle from '#lib/icons/user-circle.js';
  import userGear from '#lib/icons/user-gear.js';
  import userMinus from '#lib/icons/user-minus.js';
  import { dayText } from '#lib/intl.js';
  import { memberLink } from '#lib/invitation-words.js';
  import { memberIntro } from '#lib/member-detail.js';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { sectionLink } from '#lib/sections.js';
  import type { ProfileProblem } from '@householdr/application';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const name = $derived(data.member.name);
  /** The profile as it stands, if they may correct any of it. */
  const profile = $derived(data.correction?.profile);
  /** What the form shows: what was entered when saving didn't work, the profile otherwise. */
  const values = $derived(form?.values ?? (profile && { ...profile, consent: false }));

  /** What was just done for the member (UI-12). Saving says so beside its form. */
  const status = $derived.by(() => {
    if (form?.withdrawn) return m['household.head-withdrawn']({ name });
    if (form?.revoked) return m['household.revoked']({ name });
    if (form) return '';
    if (data.unlinked) return m['household.unlinked']();
    return data.linked ? m['household.linked']() : '';
  });

  /** Whether the card with what else there is to do for them has a row. */
  const hasRows = $derived(
    data.account !== null ||
      data.accountToLink ||
      data.device === 'set-up' ||
      data.usualDays ||
      data.firstRound !== null ||
      data.proposable,
  );

  const roles = [
    { value: 'adult', id: 'role-adult', label: m['household.adult'] },
    { value: 'child', id: 'role-child', label: m['household.child'] },
  ] as const;

  /**
   * Why a child can't be made an adult yet, with the birth date kept, as its field is hidden then.
   * Without one, they were changed on another device since.
   */
  const underAge = () =>
    profile?.birthDate
      ? m['profile.under-age']({ date: dayText(profile.birthDate, data.locale) })
      : m['profile.invalid-role']();
  /** Why the server refused a correction, in words, next to the field it is about (CODE-13). */
  const problems: Record<ProfileProblem, { id: string; problem: () => string }> = $derived({
    name: {
      id: 'name',
      problem: data.own ? m['account.name-invalid'] : m['household.invalid-name'],
    },
    role: { id: 'role-adult', problem: m['profile.invalid-role'] },
    underAge: { id: 'role-adult', problem: underAge },
    birthDate: { id: 'birth-date', problem: m['household.invalid-birth-date'] },
    adult: { id: 'birth-date', problem: m['profile.is-adult'] },
    consent: { id: 'consent', problem: m['profile.invalid-consent'] },
  });
  const refused = $derived(
    (form?.problems ?? []).map((key) => ({
      id: problems[key].id,
      problem: problems[key].problem(),
    })),
  );
  const problemOf = (id: string) => refused.find((field) => field.id === id)?.problem;
  /** A field's own attributes for its problem, if the server refused it (UI-10). */
  const problemAttributes = (id: string) =>
    problemOf(id) === undefined
      ? {}
      : { 'aria-invalid': true, 'aria-describedby': `${id}-problem` };
  /** The name's hint, for one's own, and its problem, if it has one. */
  const nameDescribedBy = $derived(
    [data.own && 'name-hint', problemOf('name') && 'name-problem'].filter(Boolean).join(' ') ||
      undefined,
  );
  /** The birth date's hint, which a child's has, and its problem, if it has one. */
  const birthDateDescribedBy = $derived(
    [
      profile?.role === 'child' && 'birth-date-hint',
      problemOf('birth-date') && 'birth-date-problem',
    ]
      .filter(Boolean)
      .join(' ') || undefined,
  );

  type Correction = NonNullable<typeof data.correction>;
  type Values = NonNullable<typeof values>;
</script>

<svelte:head>
  <title>{m['member.page-title']({ name, household: data.household })}</title>
</svelte:head>

{#snippet correct({ profile, details, others }: Correction, values: Values)}
  <!--
    What was saved stays in the form: resetting it would show the role from before. The profile is
    loaded again after a refusal too, as without JavaScript: the consent depends on its role now.
  -->
  <form
    method="POST"
    action="?/correct"
    use:enhance={() =>
      ({ update }) =>
        update({ reset: false, refreshAll: true })}
    class="group flex max-w-md flex-col gap-4"
  >
    <input type="hidden" name="version" value={values.version} />
    <div class="flex flex-col gap-2">
      <Label for="name">{data.own ? m['account.name']() : m['household.name']()}</Label>
      <Input
        id="name"
        name="name"
        autocomplete="off"
        required
        maxlength={100}
        value={values.name}
        aria-invalid={problemOf('name') ? true : undefined}
        aria-describedby={nameDescribedBy}
      />
      {#if data.own}
        <p id="name-hint" class="text-sm text-muted-foreground">
          {m['profile.own-hint']({ household: data.household })}
        </p>
      {/if}
      <FieldProblem id="name-problem" problem={problemOf('name')} />
    </div>
    {#if details}
      <fieldset class="flex min-w-0 flex-col gap-2">
        <legend class="mb-2 font-semibold">{m['profile.role']()}</legend>
        <!--
          Drawn again once saved: a birth date of 18 or older makes Adult of the Child chosen here,
          which an unchanged value wouldn't show (ADR-0029).
        -->
        {#key profile.version}
          {#each roles as role (role.value)}
            <!-- The label around the radio makes the whole line its target (UI-8). -->
            <label class="flex min-h-11 items-center gap-3">
              <input
                id={role.id}
                type="radio"
                name="role"
                value={role.value}
                required
                checked={values.role === role.value}
                class="size-5 shrink-0 accent-primary"
                {...problemAttributes(role.id)}
              />
              <span>{role.label()}</span>
            </label>
          {/each}
        {/key}
        <FieldProblem id="role-adult-problem" problem={problemOf('role-adult')} />
      </fieldset>
    {/if}
    <!-- Only a child has these, shown while Child is chosen, also without JavaScript (CODE-13). -->
    {#if details}
      <div class="hidden flex-col gap-2 group-has-[#role-child:checked]:flex">
        <Label for="birth-date">{m['household.birth-date']()}</Label>
        <Input
          id="birth-date"
          name="birthDate"
          type="date"
          value={values.birthDate ?? ''}
          {...problemAttributes('birth-date')}
          aria-describedby={birthDateDescribedBy}
        />
        {#if profile.role === 'child'}
          <p id="birth-date-hint" class="text-sm text-muted-foreground">
            {m['profile.adult-hint']()}
          </p>
        {/if}
        <FieldProblem id="birth-date-problem" problem={problemOf('birth-date')} />
      </div>
    {/if}
    {#if details && profile.role !== 'child'}
      <div class="hidden flex-col gap-1 group-has-[#role-child:checked]:flex">
        <!-- Never ticked before the head ticks it (PRIN-14). -->
        <!-- The language of the sentence, which the consent is kept with (ADR-0010 §9). -->
        <input type="hidden" name="shown-in" value={getLocale()} />
        <label class="flex min-h-11 items-start gap-3 py-2">
          <input
            id="consent"
            name="consent"
            type="checkbox"
            class="mt-0.5 size-5 shrink-0 accent-primary"
            checked={values.consent}
            {...problemAttributes('consent')}
          />
          {m['profile.child-consent']()}
        </label>
        <FieldProblem id="consent-problem" problem={problemOf('consent')} />
        <p class="text-sm text-muted-foreground">{m['profile.invitation-ends']()}</p>
      </div>
    {/if}
    {#if !data.own}
      <p class="text-sm text-muted-foreground">{m['profile.logged']()}</p>
    {/if}
    <Button
      type="submit"
      name={others ? 'ask' : undefined}
      value={others ? 'yes' : undefined}
      class="wide-on-phone"
    >
      <span class="min-w-0 whitespace-normal">
        {others ? m['guardian-requests.ask']() : m['profile.save']()}
      </span>
    </Button>
  </form>
{/snippet}

{#snippet invite(text: string, variant: 'default' | 'outline')}
  <!-- After a refusal the page loads again, as without JavaScript (CODE-13): the member may have
       joined in the meantime. -->
  <form
    method="POST"
    action="?/invite"
    use:enhance={() =>
      ({ update }) =>
        update({ refreshAll: true })}
  >
    <Button type="submit" {variant}>{text}</Button>
  </form>
{/snippet}

<main class="page">
  <PageHeader
    title={data.own ? m['household.you']({ name }) : name}
    trail={[sectionLink('household', params.household)]}
    intro={memberIntro(data.member)}
    person={{ name, own: data.own }}
    {status}
  >
    {#snippet actions()}
      {#if data.member.invitable && data.member.invitationDaysLeft === null}
        {@render invite(m['household.invite']({ name }), 'default')}
      {/if}
    {/snippet}
  </PageHeader>

  <!-- A new summary for every attempt, so it takes the focus again, also after the button on the
       household's page. -->
  {#key form}
    {#if form?.notInvited}
      <ErrorSummary
        heading={m['co-guardians.failed']()}
        message={form.notInvited === 'later'
          ? m['household.invite-later']()
          : m['household.not-invitable']()}
      />
    {/if}
  {/key}

  <!-- Its link, shown this once, or that one is out (ADR-0010 §5). -->
  {#if data.member.invitationDaysLeft !== null}
    <Card as="section" aria-labelledby="invitation">
      <h2 id="invitation" class="text-lg font-semibold">{m['member.invitation']()}</h2>
      {#if form?.link}
        <InvitationLink
          link={form.link}
          qr={form.qr}
          words={memberLink({ name, household: data.household })}
        />
      {:else}
        <p>{m['household.link-out']({ count: data.member.invitationDaysLeft })}</p>
      {/if}
      <div class="flex flex-wrap gap-2">
        {@render invite(m['household.new-link']({ name }), 'outline')}
        <form method="POST" action="?/revokeInvitation" use:enhance>
          <Button type="submit" variant="ghost">{m['household.revoke']({ name })}</Button>
        </form>
      </div>
    </Card>
  {/if}

  {#if data.headProposal}
    <Card>
      <p>{m['household.head-proposed']()}</p>
      {#if data.headProposal.stepsDown}
        <p>{m['household.head-proposed-steps-down']()}</p>
      {/if}
      <form method="POST" action="?/withdrawHeadProposal" use:enhance>
        <input type="hidden" name="proposal" value={data.headProposal.id} />
        <Button type="submit" variant="outline">{m['household.withdraw-head']({ name })}</Button>
      </form>
    </Card>
  {/if}

  {#if data.correction && values}
    <Card as="section" aria-labelledby="profile">
      <h2 id="profile" class="text-lg font-semibold">
        {data.own ? m['profile.own-title']({ household: data.household }) : m['member.profile']()}
      </h2>
      <!-- A new summary for every attempt, so it takes the focus again. -->
      {#key form}
        {#if form?.current}
          <ErrorSummary heading={m['settings.failed']()} message={m['profile.conflict']()} />
          <!-- The profile as it is now, to compare with what is still in the form (ADR-0019 §5). -->
          <section aria-labelledby="current" class="flex flex-col gap-2 rounded-lg bg-muted p-4">
            <h2 id="current" class="font-semibold">{m['profile.current']()}</h2>
            <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt>{m['household.name']()}</dt>
              <dd class="wrap-break-word">{form.current.name}</dd>
              {#if data.correction.details}
                <dt>{m['profile.role']()}</dt>
                <dd>
                  {form.current.role === 'child' ? m['household.child']() : m['household.adult']()}
                </dd>
              {/if}
              {#if form.current.birthDate}
                <dt>{m['household.birth-date']()}</dt>
                <dd>
                  <time datetime={form.current.birthDate}>
                    {dayText(form.current.birthDate, data.locale)}
                  </time>
                </dd>
              {/if}
            </dl>
          </section>
        {:else if form?.guarded}
          <ErrorSummary
            heading={m['settings.failed']()}
            message={data.correction.others
              ? m['guardian-requests.not-alone']()
              : m['profile.guarded']({ name: name })}
          />
        {:else if form?.later}
          <ErrorSummary
            heading={m['guardian-requests.not-asked']()}
            message={m['guardian-requests.later']()}
          />
        {:else if form?.problems}
          <ErrorSummary
            heading={m['settings.failed']()}
            message={m['household.check']()}
            fields={refused}
          />
        {/if}
      {/key}

      <p role="status" class="empty:hidden">{form?.saved ? m['profile.saved']() : ''}</p>

      {#if data.correction.others}
        <AskGuardians asked={data.correction.others.asked} confirm={false}>
          {@render correct(data.correction, values)}
        </AskGuardians>
      {:else}
        {@render correct(data.correction, values)}
      {/if}
    </Card>
  {/if}

  {#if data.device === 'consent-age'}
    <Card><p class="wrap-break-word">{m['member.consent-age']({ name })}</p></Card>
  {/if}

  {#if hasRows}
    <Card>
      <ul class="rows">
        {#if data.account}
          <Row
            href={resolve('/households/[household]/members/[member]/account', params)}
            text={m['member.account']({ name })}
            detail={data.account.invitable
              ? m['member.account-invitable']()
              : m['member.account-unlink']()}
            icon={userCircle}
          />
        {/if}
        {#if data.accountToLink}
          <!-- Before setting up a device, which makes another account for the child (ADR-0010 §9). -->
          <Row
            href={resolve('/households/[household]/members/[member]/link-account', params)}
            text={m['profile.link-account']({ name })}
            icon={linkIcon}
          />
        {/if}
        {#if data.device === 'set-up'}
          <Row
            href={resolve('/approve-device')}
            text={m['profile.set-up-device']({ name })}
            icon={deviceMobile}
          />
        {/if}
        {#if data.usualDays}
          <Row
            href={resolve('/households/[household]/availability/[member]', params)}
            text={data.own ? m['pattern.title-you']() : m['pattern.title']({ name })}
            icon={calendarDots}
          />
        {/if}
        <!-- A child without an account plays on this device; heads see only that they did (ADR-0007
             §4). -->
        {#if data.firstRound === 'offered'}
          <Row
            href={resolve('/households/[household]/members/[member]/comparisons', params)}
            text={m['first-round.child-start']({ name })}
            icon={barbell}
          />
        {:else if data.firstRound === 'done'}
          <Row text={m['first-round.child-done']()} icon={barbell} />
        {/if}
        {#if data.proposable}
          <Row
            href={resolve('/households/[household]/members/[member]/propose', params)}
            text={m['household.propose-head']({ name })}
            icon={userGear}
          />
        {/if}
      </ul>
    </Card>
  {/if}

  {#if data.removable || data.deletable}
    <Card>
      <ul class="rows">
        {#if data.removable}
          <Row
            href={resolve('/households/[household]/members/[member]/remove', params)}
            text={m['household.remove']({ name })}
            detail={m['member.remove-detail']()}
            icon={userMinus}
            destructive
          />
        {/if}
        {#if data.deletable}
          <Row
            href={resolve('/households/[household]/members/[member]/delete', params)}
            text={m['profile.delete']({ name })}
            detail={m['member.delete-detail']()}
            icon={trash}
            destructive
          />
        {/if}
      </ul>
    </Card>
  {/if}
</main>
