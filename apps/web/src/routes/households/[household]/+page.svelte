<script lang="ts">
  import { resolve } from '$app/paths';
  import Add from '#lib/components/Add.svelte';
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import Row from '#lib/components/Row.svelte';
  import SetupContinue from '#lib/components/SetupContinue.svelte';
  import SetupStep from '#lib/components/SetupStep.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useHeadProposals } from '#lib/hooks/use-head-proposals.svelte.js';
  import airplaneTilt from '#lib/icons/airplane-tilt.js';
  import barbell from '#lib/icons/barbell.js';
  import bell from '#lib/icons/bell.js';
  import calendarCheck from '#lib/icons/calendar-check.js';
  import chartBar from '#lib/icons/chart-bar.js';
  import chartPieSlice from '#lib/icons/chart-pie-slice.js';
  import checkCircle from '#lib/icons/check-circle.js';
  import clockCounterClockwise from '#lib/icons/clock-counter-clockwise.js';
  import crown from '#lib/icons/crown.js';
  import gear from '#lib/icons/gear.js';
  import listChecks from '#lib/icons/list-checks.js';
  import scales from '#lib/icons/scales.js';
  import signOut from '#lib/icons/sign-out.js';
  import sparkle from '#lib/icons/sparkle.js';
  import student from '#lib/icons/student.js';
  import user from '#lib/icons/user.js';
  import usersThree from '#lib/icons/users-three.js';
  import { dayAndTime, weekDay } from '#lib/intl.js';
  import { memberRow } from '#lib/member-detail.js';
  import { m } from '#lib/paraglide/messages.js';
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

  /** That it was just restored, or that someone was removed or deleted, for the status (UI-12). */
  const membersStatus = $derived.by(() => {
    if (form) return '';
    if (data.restored) return m['household.restored']();
    if (data.removed) return m['household.removed']();
    return data.deleted ? m['delete-former.deleted']() : '';
  });

  /** Whom a head can add, each on a page of its own (ADR-0049 §1). */
  const choices = $derived(
    data.mayAddMembers
      ? [
          {
            href: resolve('/households/[household]/members/new/adult', params),
            text: m['household.add-choice-adult'](),
            icon: user,
          },
          {
            href: resolve('/households/[household]/members/new/child', params),
            text: m['household.add-choice-child'](),
            icon: student,
          },
        ]
      : [],
  );

  const proposals = useHeadProposals(() => ({ ...data, form }));

  /** What answering the last head's naming did, or why it didn't (ADR-0018 §2, clarification). */
  const headStatus = $derived.by(() => {
    if (form?.answered === 'took on') return m['household.took-on']();
    if (form?.answered === 'declined') return m['household.declined-head']();
    if (form?.headProblem === 'only-adult') return m['household.named-head-only']();
    return '';
  });
</script>

<svelte:head>
  <title>{m['household.page-title']({ name: data.name })}</title>
</svelte:head>

<main class="page">
  <PageHeader title={data.name}>
    {#snippet actions()}<Add {choices} variant={data.setup ? 'outline' : 'default'} />{/snippet}
  </PageHeader>

  {#if data.mayChangeChild}
    <!-- What children who share a device do every day (ADR-0010 §7, clarification; ADR-0049 §8). -->
    <Card>
      <ul class="rows">
        <Row href={resolve('/change-child')} text={m['change-child.title']()} icon={usersThree} />
      </ul>
    </Card>
  {/if}

  <p role="status" class="wrap-break-word empty:hidden">{started}</p>

  <p role="status" class="wrap-break-word empty:hidden">{headStatus}</p>

  <!-- The last head named them head as they left: they take it on or decline it (ADR-0018 §2,
       clarification). -->
  {#if data.namedHead}
    <Card as="section" aria-labelledby="named-head">
      <h2 id="named-head" class="text-lg font-semibold">{m['household.named-head-title']()}</h2>
      <p>
        {data.namedHead.mayDecline ? m['household.named-head']() : m['household.named-head-only']()}
      </p>
      <form method="POST" action="?/answerHeadRole" use:enhance class="flex flex-col gap-3">
        <Button type="submit" name="answer" value="take on" class="wide-on-phone">
          {m['household.take-on']()}
        </Button>
        {#if data.namedHead.mayDecline}
          <Button
            type="submit"
            name="answer"
            value="decline"
            variant="outline"
            class="wide-on-phone"
          >
            {m['household.decline-head']()}
          </Button>
        {/if}
      </form>
    </Card>
  {/if}

  <p role="status" class="wrap-break-word empty:hidden">{proposals.status}</p>

  <!-- A head asks them to become head too: they accept or decline (ADR-0010 §3, clarification). -->
  {#if data.askedAsHead}
    {@const asked = data.askedAsHead}
    <Card as="section" aria-labelledby="asked-as-head">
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
          <Button type="submit" name="answer" value="accept" class="wide-on-phone">
            {m['household.accept-head']()}
          </Button>
        {/if}
        <Button type="submit" name="answer" value="decline" variant="outline" class="wide-on-phone">
          {m['household.decline-head']()}
        </Button>
      </form>
    </Card>
  {/if}

  <!-- A head started deleting the household: the others confirm it, or any of them cancels it
       (ADR-0012 §6, clarification). -->
  {#if data.deletion}
    <Card as="section" aria-labelledby="deletion">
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
    </Card>
  {/if}

  <!-- Head powers wait for two factors on every way in (ADR-0037 §1), and for 7 days after a recovery
       with a code (ADR-0030 §2). -->
  {#if data.needsTwoFactors && data.waitDays}
    <Card><p>{m['recovery-wait.head']({ count: data.waitDays })}</p></Card>
  {:else if data.needsTwoFactors}
    <Card as="section" aria-labelledby="two-factors">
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
    </Card>
  {/if}

  <!-- Their first round of the comparison game, until they finish or skip it (ADR-0007 §4). -->
  {#if data.firstRound}
    <Card as="section" aria-labelledby="first-round">
      <h2 id="first-round" class="text-lg font-semibold">{m['comparisons.title']()}</h2>
      <p>{m['first-round.offer']()}</p>
      <Button
        href={resolve('/households/[household]/comparisons/first', params)}
        class="wide-on-phone"
      >
        {m['first-round.start']()}
      </Button>
      <form
        method="POST"
        action="{resolve('/households/[household]/comparisons/first', params)}?/skip"
        use:enhance
      >
        <Button type="submit" variant="outline" class="wide-on-phone">
          {m['first-round.skip']()}
        </Button>
      </form>
    </Card>
  {/if}

  <!-- Step 2 of setting up is this page's members; from a later one, the way back to it. -->
  {#if data.setup}
    <Card as="section" aria-labelledby="setup">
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
          class="wide-on-phone"
        >
          {m['setup.resume']()}
        </Button>
      {/if}
    </Card>
  {/if}

  <!-- Step 4 of setting up, for heads, until the household has started (ADR-0007 §2). -->
  {#if data.mayStart}
    <Card as="section" aria-labelledby="choose-tasks">
      <h2 id="choose-tasks" class="text-lg font-semibold">{m['household.tasks-title']()}</h2>
      <p>{data.alone ? m['household.tasks-intro-alone']() : m['household.tasks-intro']()}</p>
      <Button
        href={resolve('/households/[household]/tasks/catalogue', params)}
        variant="outline"
        class="wide-on-phone"
      >
        {m['household.tasks-link']()}
      </Button>
    </Card>
  {/if}

  <!-- The last step of setting up, for heads, once there is a task and until the household has
       started (ADR-0007 §2, clarification). -->
  {#if data.mayStart && data.hasTasks}
    <Card as="section" aria-labelledby="start">
      <h2 id="start" class="text-lg font-semibold">{m['household.start-title']()}</h2>
      <p>{data.alone ? m['household.start-intro-alone']() : m['household.start-intro']()}</p>
      <Button href={resolve('/households/[household]/start', params)} class="wide-on-phone">
        {m['household.start']()}
      </Button>
    </Card>
  {/if}

  <Card as="section" aria-labelledby="members">
    <h2 id="members" class="text-lg font-semibold">
      {m['household.members']()}
    </h2>
    <p role="status" class="wrap-break-word empty:hidden">{membersStatus}</p>
    <ul aria-labelledby="members" class="rows">
      {#each data.members as member (member.id)}
        {@const page = resolve('/households/[household]/members/[member]', {
          household: params.household,
          member: member.id,
        })}
        {@const { name } = member}
        {#snippet invite()}
          <!-- The link shows on the member's page, so the browser goes there by itself. -->
          <form method="POST" action="{page}?/invite">
            <Button type="submit" variant="outline" aria-label={m['household.invite']({ name })}>
              {m['member.invite']()}
            </Button>
          </form>
        {/snippet}
        <Row
          href={member.openable ? page : undefined}
          text={member.id === data.you ? m['household.you']({ name }) : name}
          detail={memberRow(member)}
          person={{ name, own: member.id === data.you }}
          beside={member.invitable && member.invitationDaysLeft === null ? invite : undefined}
        />
      {/each}
    </ul>
  </Card>

  <!-- Alone, former members are here, as there is no balances page (ADR-0036 §2). -->
  {#if data.former.length > 0}
    <Card as="section" aria-labelledby="former">
      <h2 id="former" class="text-lg font-semibold">{m['balances.former-members']()}</h2>
      <ul aria-labelledby="former" class="rows">
        <!-- One without a name has no id either. -->
        {#each data.former as member, place (member.id ?? place)}
          <Row text={member.name ?? m['balances.former-member']()}>
            {#snippet beside()}
              {#if member.deletes !== null}
                <Button
                  href={resolve('/households/[household]/members/[member]/delete', {
                    household: params.household,
                    member: member.deletes,
                  })}
                  variant="outline"
                  aria-label={data.former.length > 1
                    ? m['delete-former.one-of']({ place: place + 1, count: data.former.length })
                    : undefined}
                >
                  {m['delete-former.title']()}
                </Button>
              {/if}
            {/snippet}
          </Row>
        {/each}
      </ul>
    </Card>
  {/if}

  <Card as="nav" aria-label={m['household.more']()}>
    <!-- Opening What's new is what makes its entries seen, so while some aren't, nothing here is loaded
         ahead (ADR-0032). -->
    <ul class="rows" data-sveltekit-preload-data={data.whatsNew === 'unread' ? 'off' : undefined}>
      <!-- In the menu, on the pages that have one. -->
      {#if !data.menu}
        <Row
          href={resolve('/households/[household]/plan', params)}
          text={m['plan.title']()}
          icon={calendarCheck}
        />
        {#if !data.alone}
          <Row
            href={resolve('/households/[household]/balances', params)}
            text={m['household.balances']()}
            icon={scales}
          />
        {/if}
        <Row
          href={resolve('/households/[household]/tasks', params)}
          text={m['tasks.title']()}
          icon={listChecks}
        />
      {/if}
      <Row
        href={resolve('/households/[household]/notifications', params)}
        text={m['household.notifications']()}
        icon={bell}
      />
      <!-- Only for a household with a child that has started: nothing is done before (ADR-0006 §4). -->
      {#if data.mayApprove}
        <Row
          href={resolve('/households/[household]/approvals', params)}
          text={m['approvals.title']()}
          icon={checkCircle}
        />
      {/if}
      <Row
        href={resolve('/households/[household]/availability', params)}
        text={data.alone ? m['availability.title-alone']() : m['availability.title']()}
        icon={airplaneTilt}
      />
      <!-- Only about dividing (ADR-0036 §2). -->
      {#if !data.alone}
        <Row
          href={resolve('/households/[household]/shares', params)}
          text={m['household.shares']()}
          icon={chartPieSlice}
        />
        <Row
          href={resolve('/households/[household]/comparisons', params)}
          text={m['comparisons.title']()}
          icon={barbell}
        />
      {/if}
      {#if data.insights}
        <Row
          href={resolve('/households/[household]/insights', params)}
          text={m['insights.title']()}
          icon={chartBar}
        />
      {/if}
      <Row
        href={resolve('/households/[household]/activity', params)}
        text={m['household.activity']()}
        icon={clockCounterClockwise}
      />
      {#if data.mayChangeSettings}
        <Row
          href={resolve('/households/[household]/settings', params)}
          text={m['household.settings']()}
          icon={gear}
        />
      {/if}
      {#if data.whatsNew}
        <Row
          href={resolve('/whats-new')}
          text={m['whats-new.title']()}
          detail={data.whatsNew === 'unread' ? m['whats-new.unread']() : undefined}
          icon={sparkle}
        />
      {/if}
    </ul>
  </Card>

  <!-- Alone, there is nobody to take over (ADR-0036 §2). -->
  {#if (data.mayStepDown && !data.alone) || data.mayLeave}
    <Card>
      <ul class="rows">
        {#if data.mayStepDown && !data.alone}
          <Row
            href={resolve('/households/[household]/step-down', params)}
            text={m['household.step-down']()}
            icon={crown}
          />
        {/if}
        {#if data.mayLeave}
          <Row
            href={resolve('/households/[household]/leave', params)}
            text={m['household.leave']()}
            icon={signOut}
          />
        {/if}
      </ul>
    </Card>
  {/if}
</main>
