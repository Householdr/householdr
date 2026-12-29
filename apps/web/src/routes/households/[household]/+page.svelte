<script lang="ts">
  import type { SubmitFunction } from '$app/forms';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import InvitationLink from '#lib/components/InvitationLink.svelte';
  import PassItOn from '#lib/components/PassItOn.svelte';
  import SetupContinue from '#lib/components/SetupContinue.svelte';
  import SetupStep from '#lib/components/SetupStep.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useHeadProposals } from '#lib/hooks/use-head-proposals.svelte.js';
  import { dayAndTime, weekDay } from '#lib/intl.js';
  import { memberLink } from '#lib/invitation-words.js';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import type { NewChildProblem, Role } from '@householdr/application';
  import { setupStepCount } from '@householdr/domain';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  /** When the first plan comes, right after a head started the household (ADR-0007 §3). */
  const started = $derived.by(() => {
    if (!data.started) return '';
    const { week, draftAt, publishAt, timeZone } = data.started;
    const first = {
      week: weekDay(week, data.locale),
      draft: dayAndTime(draftAt, timeZone, data.locale),
    };
    // Alone, there is nobody else to see it from then on (ADR-0036 §3).
    if (data.alone) return m['household.started-alone'](first);
    return m['household.started']({
      ...first,
      publish: dayAndTime(publishAt, timeZone, data.locale),
    });
  });

  /** The name of the member `id`, for the messages about their invitation. */
  const nameOf = (id: string) => data.members.find((member) => member.id === id)?.name ?? '';

  /** That it was just restored, or what the last change to an invitation did, for the status (UI-12). */
  const invitationStatus = $derived.by(() => {
    if (data.restored && !form) return m['household.restored']();
    if (data.removed && !form) return m['household.removed']();
    if (data.deleted && !form) return m['delete-former.deleted']();
    if (data.unlinked && !form) return m['household.unlinked']();
    if (data.linked && !form) return m['household.linked']();
    if (form?.revoked) return m['household.revoked']({ name: nameOf(form.revoked) });
    if (form?.notInvited === 'later') return m['household.invite-later']();
    if (form?.notInvited) return m['household.not-invitable']();
    return '';
  });

  // After a refusal the page loads again, as without JavaScript (CODE-13): the member may have joined
  // in the meantime.
  const invite: SubmitFunction =
    () =>
    ({ update }) =>
      update({ refreshAll: true });

  const proposals = useHeadProposals(
    () => ({ ...data, form }),
    (id) => nameOf(id),
  );

  /** What answering the last head's naming did, or why it didn't (ADR-0018 §2, clarification). */
  const headStatus = $derived.by(() => {
    if (form?.answered === 'took on') return m['household.took-on']();
    if (form?.answered === 'declined') return m['household.declined-head']();
    if (form?.headProblem === 'only-adult') return m['household.named-head-only']();
    return '';
  });

  /** A role in words. */
  const roles: Record<Role, () => string> = {
    head: m['household.head'],
    adult: m['household.adult'],
    child: m['household.child'],
  };

  /** Why the server refused the child's profile, in words, next to the field it is about. */
  const childProblems: Record<NewChildProblem, { field: string; problem: () => string }> = {
    name: { field: 'child-name', problem: m['household.invalid-name'] },
    birthDate: { field: 'birth-date', problem: m['household.invalid-birth-date'] },
    adult: { field: 'birth-date', problem: m['household.child-is-adult'] },
    consent: { field: 'consent', problem: m['household.invalid-consent'] },
  };
  const refusedChild = $derived(
    (form?.child?.problems ?? []).map((problem) => ({
      id: childProblems[problem].field,
      problem: childProblems[problem].problem(),
    })),
  );
  const childProblemOf = (field: string) => refusedChild.find(({ id }) => id === field)?.problem;

  /** A field's own attributes for its problem, if the server refused it (UI-10). */
  const childProblemAttributes = (field: string) =>
    childProblemOf(field) === undefined
      ? {}
      : { 'aria-invalid': true, 'aria-describedby': `${field}-problem` };
</script>

<svelte:head>
  <title>{m['household.page-title']({ name: data.name })}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold wrap-break-word">{data.name}</h1>

  {#if data.mayChangeChild}
    <!-- What children who share a device do every day (ADR-0010 §7, clarification). -->
    <a
      href={resolve('/change-child')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['change-child.title']()}
    </a>
  {/if}

  <p role="status" class="wrap-break-word empty:hidden">{started}</p>

  <p role="status" class="wrap-break-word empty:hidden">{headStatus}</p>

  <!-- The last head named them head as they left: they take it on or decline it (ADR-0018 §2,
       clarification). -->
  {#if data.namedHead}
    <section aria-labelledby="named-head" class="flex flex-col gap-4 rounded-lg border p-4">
      <h2 id="named-head" class="text-lg font-semibold">{m['household.named-head-title']()}</h2>
      <p>
        {data.namedHead.mayDecline ? m['household.named-head']() : m['household.named-head-only']()}
      </p>
      <form method="POST" action="?/answerHeadRole" use:enhance class="flex flex-col gap-3">
        <Button type="submit" name="answer" value="take on" class="w-full">
          {m['household.take-on']()}
        </Button>
        {#if data.namedHead.mayDecline}
          <Button type="submit" name="answer" value="decline" variant="outline" class="w-full">
            {m['household.decline-head']()}
          </Button>
        {/if}
      </form>
    </section>
  {/if}

  <p role="status" class="wrap-break-word empty:hidden">{proposals.status}</p>

  <!-- A head asks them to become head too: they accept or decline (ADR-0010 §3, clarification). -->
  {#if data.askedAsHead}
    {@const asked = data.askedAsHead}
    <section aria-labelledby="asked-as-head" class="flex flex-col gap-4 rounded-lg border p-4">
      <h2 id="asked-as-head" class="text-lg font-semibold">{m['household.asked-title']()}</h2>
      <p class="wrap-break-word">{m['household.asked']({ name: asked.by })}</p>
      {#if asked.stepsDown}
        <p class="wrap-break-word">{m['household.asked-steps-down']({ name: asked.by })}</p>
      {/if}
      {#if asked.needsTwoFactors}
        {#if data.waitDays}
          <p>{m['recovery-wait.head']({ count: data.waitDays })}</p>
        {:else}
          <p>{m['household.asked-two-factors']()}</p>
          <a
            href={resolve('/security')}
            class="flex min-h-11 items-center self-start underline underline-offset-4"
          >
            {m['household.two-factors-link']()}
          </a>
        {/if}
      {/if}
      <form
        method="POST"
        action="?/answerHeadProposal"
        use:enhance={proposals.send}
        class="flex flex-col gap-3"
      >
        <!-- Which question this page asks: another one since isn't answered by it. -->
        <input type="hidden" name="proposal" value={asked.proposal} />
        {#if !asked.needsTwoFactors}
          <Button type="submit" name="answer" value="accept" class="w-full">
            {m['household.accept-head']()}
          </Button>
        {/if}
        <Button type="submit" name="answer" value="decline" variant="outline" class="w-full">
          {m['household.decline-head']()}
        </Button>
      </form>
    </section>
  {/if}

  <!-- A head started deleting the household: the others confirm it, or any of them cancels it
       (ADR-0012 §6, clarification). -->
  {#if data.deletion}
    <section aria-labelledby="deletion" class="flex flex-col gap-2 rounded-lg border p-4">
      <h2 id="deletion" class="text-lg font-semibold">{m['household.deletion-title']()}</h2>
      <p>
        {data.deletion.agreed ? m['household.deletion-agreed']() : m['household.deletion-asked']()}
      </p>
      {#if data.deletion.mayAct}
        <a
          href={resolve('/households/[household]/delete', params)}
          class="flex min-h-11 items-center self-start underline underline-offset-4"
        >
          {m['household.deletion-link']()}
        </a>
      {/if}
    </section>
  {/if}

  <!-- Head powers wait for two factors on every way in (ADR-0037 §1), and for 7 days after a recovery
       with a code (ADR-0030 §2). -->
  {#if data.needsTwoFactors && data.waitDays}
    <p class="rounded-lg border p-4">{m['recovery-wait.head']({ count: data.waitDays })}</p>
  {:else if data.needsTwoFactors}
    <section aria-labelledby="two-factors" class="flex flex-col gap-2 rounded-lg border p-4">
      <h2 id="two-factors" class="text-lg font-semibold">{m['household.two-factors-title']()}</h2>
      <p>
        {data.twoFactorOffered
          ? m['household.two-factors']()
          : m['household.two-factors-not-offered']()}
      </p>
      {#if data.twoFactorOffered}
        <a
          href={resolve('/security')}
          class="flex min-h-11 items-center self-start underline underline-offset-4"
        >
          {m['household.two-factors-link']()}
        </a>
      {/if}
    </section>
  {/if}

  <!-- Their first round of the comparison game, until they finish or skip it (ADR-0007 §4). -->
  {#if data.firstRound}
    <section aria-labelledby="first-round" class="flex flex-col gap-4 rounded-lg border p-4">
      <h2 id="first-round" class="text-lg font-semibold">{m['comparisons.title']()}</h2>
      <p>{m['first-round.offer']()}</p>
      <Button href={resolve('/households/[household]/comparisons/first', params)} class="w-full">
        {m['first-round.start']()}
      </Button>
      <form
        method="POST"
        action="{resolve('/households/[household]/comparisons/first', params)}?/skip"
        use:enhance
      >
        <Button type="submit" variant="outline" class="w-full">{m['first-round.skip']()}</Button>
      </form>
    </section>
  {/if}

  <!-- Step 2 of setting up is this page's members; from a later one, the way back to it. -->
  {#if data.setup}
    <section aria-labelledby="setup" class="flex flex-col gap-4 rounded-lg border p-4">
      <h2 id="setup" class="text-lg font-semibold">{m['setup.title']()}</h2>
      {#if data.setup.next === 2}
        <SetupStep step={2} tasks={data.setup.tasks} household={params.household} />
        <p>{data.alone ? m['setup.members-alone']() : m['setup.members']()}</p>
        <SetupContinue step={2} household={params.household} />
      {:else}
        <p>{m['setup.reached']({ step: data.setup.next, count: setupStepCount })}</p>
        <Button
          href={resolve('/households/[household]/setup', params)}
          data-sveltekit-reload
          class="w-full"
        >
          {m['setup.resume']()}
        </Button>
      {/if}
    </section>
  {/if}

  <!-- Step 4 of setting up, for heads, until the household has started (ADR-0007 §2). -->
  {#if data.mayStart}
    <section aria-labelledby="choose-tasks" class="flex flex-col gap-4 rounded-lg border p-4">
      <h2 id="choose-tasks" class="text-lg font-semibold">{m['household.tasks-title']()}</h2>
      <p>{data.alone ? m['household.tasks-intro-alone']() : m['household.tasks-intro']()}</p>
      <Button
        href={resolve('/households/[household]/tasks/catalogue', params)}
        variant="outline"
        class="w-full"
      >
        {m['household.tasks-link']()}
      </Button>
    </section>
  {/if}

  <!-- The last step of setting up, for heads, once there is a task and until the household has
       started (ADR-0007 §2, clarification). -->
  {#if data.mayStart && data.hasTasks}
    <section aria-labelledby="start" class="flex flex-col gap-4 rounded-lg border p-4">
      <h2 id="start" class="text-lg font-semibold">{m['household.start-title']()}</h2>
      <p>{data.alone ? m['household.start-intro-alone']() : m['household.start-intro']()}</p>
      <Button href={resolve('/households/[household]/start', params)} class="w-full">
        {m['household.start']()}
      </Button>
    </section>
  {/if}

  <section aria-labelledby="members" class="flex flex-col gap-4">
    <h2 id="members" class="text-lg font-semibold">
      {m['household.members']()}
    </h2>
    <p role="status" class="wrap-break-word empty:hidden">{invitationStatus}</p>
    <ul aria-labelledby="members" class="flex flex-col divide-y rounded-lg border">
      {#each data.members as member (member.id)}
        <li class="flex flex-col gap-3 p-4">
          <div class="flex flex-col gap-1">
            <span class="font-medium wrap-break-word">
              {member.id === data.you ? m['household.you']({ name: member.name }) : member.name}
            </span>
            <span class="text-sm text-muted-foreground">{roles[member.role]()}</span>
            {#if member.account}
              <!-- Who accepted the invitation, which heads see (ADR-0010 §5). -->
              <span class="text-sm wrap-break-word text-muted-foreground">
                {m['household.joined-as']({
                  name: member.account.name,
                  email: member.account.email,
                })}
              </span>
            {/if}
          </div>

          {#if member.correctable}
            <a
              href={resolve('/households/[household]/members/[member]', {
                household: params.household,
                member: member.id,
              })}
              class="flex min-h-11 items-center self-start underline underline-offset-4"
            >
              {member.id === data.you
                ? m['household.correct-own']()
                : m['household.correct']({ name: member.name })}
            </a>
          {/if}

          <!-- A child without an account plays on this device; heads see only that they did
               (ADR-0007 §4). -->
          {#if member.firstRound?.done}
            <p class="text-sm">{m['first-round.child-done']()}</p>
          {:else if member.firstRound}
            <a
              href={resolve('/households/[household]/members/[member]/comparisons', {
                household: params.household,
                member: member.id,
              })}
              class="flex min-h-11 items-center self-start underline underline-offset-4"
            >
              {m['first-round.child-start']({ name: member.name })}
            </a>
          {/if}

          {#if member.proposable}
            <a
              href={resolve('/households/[household]/members/[member]/propose', {
                household: params.household,
                member: member.id,
              })}
              class="flex min-h-11 items-center self-start underline underline-offset-4"
            >
              {m['household.propose-head']({ name: member.name })}
            </a>
          {/if}

          {#if member.headProposal}
            <p class="text-sm">{m['household.head-proposed']()}</p>
            {#if member.headProposal.stepsDown}
              <p class="text-sm">{m['household.head-proposed-steps-down']()}</p>
            {/if}
            <form method="POST" action="?/withdrawHeadProposal" use:enhance>
              <input type="hidden" name="proposal" value={member.headProposal.id} />
              <input type="hidden" name="member" value={member.id} />
              <Button type="submit" variant="outline">
                {m['household.withdraw-head']({ name: member.name })}
              </Button>
            </form>
          {/if}

          {#if member.unlinkable}
            <a
              href={resolve('/households/[household]/members/[member]/account', {
                household: params.household,
                member: member.id,
              })}
              class="flex min-h-11 items-center self-start underline underline-offset-4"
            >
              {m['household.account']({ name: member.name })}
            </a>
          {/if}

          {#if member.removable}
            <a
              href={resolve('/households/[household]/members/[member]/remove', {
                household: params.household,
                member: member.id,
              })}
              class="flex min-h-11 items-center self-start underline underline-offset-4"
            >
              {m['household.remove']({ name: member.name })}
            </a>
          {/if}

          {#if member.invitable}
            {#if form?.link && form.invited === member.id}
              <InvitationLink
                link={form.link}
                qr={form.qr}
                words={memberLink({ name: member.name, household: data.name })}
              />
            {:else if member.invitationDaysLeft !== null}
              <p class="text-sm">
                {m['household.link-out']({ count: member.invitationDaysLeft })}
              </p>
            {/if}
            <div class="flex flex-wrap gap-2">
              <form method="POST" action="?/invite" use:enhance={invite}>
                <input type="hidden" name="member" value={member.id} />
                <Button type="submit" variant="outline">
                  {member.invitationDaysLeft === null
                    ? m['household.invite']({ name: member.name })
                    : m['household.new-link']({ name: member.name })}
                </Button>
              </form>
              {#if member.invitationDaysLeft !== null}
                <form method="POST" action="?/revokeInvitation" use:enhance>
                  <input type="hidden" name="member" value={member.id} />
                  <Button type="submit" variant="ghost">
                    {m['household.revoke']({ name: member.name })}
                  </Button>
                </form>
              {/if}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </section>

  <!-- Alone, former members are here, as there is no balances page (ADR-0036 §2). -->
  {#if data.former.length > 0}
    <section aria-labelledby="former" class="flex flex-col gap-4">
      <h2 id="former" class="text-lg font-semibold">{m['balances.former-members']()}</h2>
      <ul aria-labelledby="former" class="flex flex-col divide-y rounded-lg border">
        <!-- One without a name has no id either. -->
        {#each data.former as member, place (member.id ?? place)}
          <li class="flex flex-col gap-1 p-4">
            <span class="font-medium wrap-break-word">
              {member.name ?? m['balances.former-member']()}
            </span>
            {#if member.deletes !== null}
              <a
                href={resolve('/households/[household]/members/[member]/delete', {
                  household: params.household,
                  member: member.deletes,
                })}
                class="flex min-h-11 items-center self-start underline underline-offset-4"
              >
                {m['delete-former.title']()}
              </a>
            {/if}
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if data.mayAddMembers}
    <section aria-labelledby="add-adult" class="flex flex-col gap-4">
      <h2 id="add-adult" class="text-lg font-semibold">{m['household.add-adult']()}</h2>
      <p>{m['household.add-adult-intro']()}</p>

      <!-- A new summary for every attempt, so it takes the focus again. -->
      {#key form}
        {#if form?.invalid}
          <ErrorSummary
            heading={m['household.add-failed']()}
            message={m['household.invalid-name']()}
          />
        {/if}
      {/key}

      <!-- Whoever is added is told by the head, not by us (ADR-0012 §9). -->
      <p role="status" class="wrap-break-word empty:hidden">
        {form?.added ? m['household.added']({ name: form.added }) : ''}
      </p>
      {#if form?.added}
        <PassItOn href={data.privacy} name={form.added} />
      {/if}

      <form method="POST" action="?/addAdult" use:enhance class="flex flex-col gap-4">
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
        <Button type="submit" class="w-full">{m['household.add']()}</Button>
      </form>
    </section>

    <section aria-labelledby="add-child" class="flex flex-col gap-4">
      <h2 id="add-child" class="text-lg font-semibold">{m['household.add-child']()}</h2>
      <!-- Only someone with parental responsibility adds a child (ADR-0007 §2, ADR-0039 §2). -->
      <p>{m['household.add-child-intro']()}</p>

      {#key form}
        {#if form?.child}
          <ErrorSummary
            heading={m['household.add-failed']()}
            message={m['household.check']()}
            fields={refusedChild}
          />
        {/if}
      {/key}

      <p role="status" class="wrap-break-word empty:hidden">
        {form?.addedChild ? m['household.child-added']({ name: form.addedChild }) : ''}
      </p>
      {#if form?.addedChild}
        <PassItOn href={data.privacy} name={form.addedChild} />
      {/if}

      <form method="POST" action="?/addChild" use:enhance class="flex flex-col gap-4">
        <div class="flex flex-col gap-2">
          <Label for="child-name">{m['household.name']()}</Label>
          <Input
            id="child-name"
            name="name"
            autocomplete="off"
            required
            maxlength={100}
            value={form?.child?.name ?? ''}
            {...childProblemAttributes('child-name')}
          />
          <FieldProblem id="child-name-problem" problem={childProblemOf('child-name')} />
        </div>
        <div class="flex flex-col gap-2">
          <Label for="birth-date">{m['household.birth-date']()}</Label>
          <Input
            id="birth-date"
            name="birthDate"
            type="date"
            required
            value={form?.child?.birthDate ?? ''}
            {...childProblemAttributes('birth-date')}
          />
          <FieldProblem id="birth-date-problem" problem={childProblemOf('birth-date')} />
        </div>
        <div class="flex flex-col gap-1">
          <!-- Never ticked before the head ticks it (PRIN-14); the label around the box makes the
               whole sentence its target (UI-8). -->
          <!-- The language of the sentence, which the consent is kept with (ADR-0010 §9). -->
          <input type="hidden" name="shown-in" value={getLocale()} />
          <label class="flex min-h-11 items-start gap-3 py-2">
            <input
              id="consent"
              name="consent"
              type="checkbox"
              class="mt-0.5 size-5 shrink-0 accent-primary"
              required
              checked={form?.child?.consent ?? false}
              {...childProblemAttributes('consent')}
            />
            {m['household.child-consent']()}
          </label>
          <FieldProblem id="consent-problem" problem={childProblemOf('consent')} />
        </div>
        <Button type="submit" class="w-full">{m['household.add']()}</Button>
      </form>
    </section>
  {/if}

  <nav aria-label={m['household.more']()} class="flex flex-wrap gap-x-6 gap-y-2">
    <!-- In the menu, on the pages that have one. -->
    {#if !data.menu}
      <a
        href={resolve('/households/[household]/plan', params)}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['plan.title']()}
      </a>
      {#if !data.alone}
        <a
          href={resolve('/households/[household]/balances', params)}
          class="flex min-h-11 items-center self-start underline underline-offset-4"
        >
          {m['household.balances']()}
        </a>
      {/if}
      <a
        href={resolve('/households/[household]/tasks', params)}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['tasks.title']()}
      </a>
    {/if}
    <a
      href={resolve('/households/[household]/notifications', params)}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['household.notifications']()}
    </a>
    <!-- Only for a household with a child that has started: nothing is done before (ADR-0006 §4). -->
    {#if data.mayApprove}
      <a
        href={resolve('/households/[household]/approvals', params)}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['approvals.title']()}
      </a>
    {/if}
    {#if data.mayChangeSettings}
      <a
        href={resolve('/households/[household]/settings', params)}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['household.settings']()}
      </a>
    {/if}
    <a
      href={resolve('/households/[household]/activity', params)}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['household.activity']()}
    </a>
    <!-- Only about dividing (ADR-0036 §2). -->
    {#if !data.alone}
      <a
        href={resolve('/households/[household]/shares', params)}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['household.shares']()}
      </a>
      <a
        href={resolve('/households/[household]/comparisons', params)}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['comparisons.title']()}
      </a>
    {/if}
    <a
      href={resolve('/households/[household]/availability', params)}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {data.alone ? m['availability.title-alone']() : m['availability.title']()}
    </a>
    <a
      href={resolve('/account')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['account.title']()}
    </a>
    <a
      href={resolve('/security')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['security.title']()}
    </a>
    <a
      href={resolve('/notification-settings')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['household.notification-settings']()}
    </a>
    {#if data.flags.walkthrough}
      <a
        href={resolve('/how-it-works')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['how-it-works.link']()}
      </a>
    {/if}
    {#if data.whatsNew}
      <!-- Opening it is what makes its entries seen, so it isn't loaded ahead (ADR-0032). -->
      <a
        href={resolve('/whats-new')}
        data-sveltekit-preload-data="off"
        class="flex min-h-11 items-center gap-2 self-start"
      >
        <span class="underline underline-offset-4">{m['whats-new.title']()}</span>
        {#if data.whatsNew === 'unread'}
          <span
            aria-hidden="true"
            class="inline-block shrink-0 rounded-md bg-primary px-2 py-0.5 text-sm font-medium text-primary-foreground"
          >
            {m['whats-new.marker']()}
          </span>
          <span class="sr-only">{m['whats-new.unread']()}</span>
        {/if}
      </a>
    {/if}
    <!-- Alone, there is nobody to take over (ADR-0036 §2). -->
    {#if data.mayStepDown && !data.alone}
      <a
        href={resolve('/households/[household]/step-down', params)}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['household.step-down']()}
      </a>
    {/if}
    {#if data.mayLeave}
      <a
        href={resolve('/households/[household]/leave', params)}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['household.leave']()}
      </a>
    {/if}
  </nav>
</main>
