<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import KeepTasks from '#lib/components/KeepTasks.svelte';
  import OpeningRow from '#lib/components/OpeningRow.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import Row from '#lib/components/Row.svelte';
  import ThemeChoice from '#lib/components/ThemeChoice.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import bell from '#lib/icons/bell.js';
  import calendarDots from '#lib/icons/calendar-dots.js';
  import clock from '#lib/icons/clock.js';
  import deviceMobile from '#lib/icons/device-mobile.js';
  import downloadSimple from '#lib/icons/download-simple.js';
  import envelope from '#lib/icons/envelope.js';
  import house from '#lib/icons/house.js';
  import lock from '#lib/icons/lock.js';
  import moon from '#lib/icons/moon.js';
  import personArmsSpread from '#lib/icons/person-arms-spread.js';
  import shieldCheck from '#lib/icons/shield-check.js';
  import translate from '#lib/icons/translate.js';
  import trash from '#lib/icons/trash.js';
  import userCircle from '#lib/icons/user-circle.js';
  import { countryName, languageName, nearDays } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import { trailStart } from '#lib/sections.js';
  import { themeNames } from '#lib/theme-names.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  /** What the form shows: what was typed when saving didn't work, the saved name otherwise. */
  const values = $derived(form?.values ?? data.details);
  /** The name as saved now, which after a conflict is another device's (ADR-0019 §5). */
  const name = $derived(form?.conflict ?? data.details.name);
  /** Why the name wasn't accepted, next to its field (UI-10). */
  const problem = $derived(form?.invalid ? m['account.name-invalid']() : undefined);
  /** Whether the page came anew after saving the name. */
  const nameSaved = $derived(data.nameSaved && !form);
  /** What the copy of their data is at, in the row that opens to it. */
  const copies = {
    none: m['account.data-detail'],
    preparing: m['account.data-detail-preparing'],
    ready: m['account.data-detail-ready'],
    downloaded: m['account.data-detail'],
  };
</script>

<svelte:head>
  <title>{m['account.page-title']()}</title>
</svelte:head>

<main class="page">
  <PageHeader title={m['account.title']()} trail={[trailStart(data.trailFrom)]} />

  <!-- A new summary for every attempt, so it takes the focus again. The row it is about is open. -->
  {#key form}
    {#if form?.conflict}
      <ErrorSummary heading={m['account.failed']()} message={m['account.conflict']()} />
    {:else if problem}
      <ErrorSummary
        heading={m['account.failed']()}
        message={m['household-setup.check']()}
        fields={[{ id: 'name', problem }]}
      />
    {:else if form?.exportLater}
      <ErrorSummary heading={m['account.data-failed']()} message={m['account.data-later']()} />
    {/if}
  {/key}

  <Card>
    <ul class="rows">
      <!-- A managed account has no address of its own (ADR-0010 §7). -->
      <Row text={name} detail={data.details.email ?? undefined} person={{ name, own: true }} />
      <OpeningRow
        text={m['account.name']()}
        detail={name}
        icon={userCircle}
        heading={2}
        open={nameSaved || form?.values !== undefined}
      >
        <p role="status" class="empty:hidden">{nameSaved ? m['account.saved']() : ''}</p>
        {#if form?.conflict}
          <!-- To compare with what is still in the form. -->
          <p class="rounded-lg bg-muted p-4 wrap-break-word">
            {m['account.name-now']({ name })}
          </p>
        {/if}
        <form method="POST" action="?/name" use:enhance class="flex flex-col gap-4 print:hidden">
          <input type="hidden" name="version" value={values.version} />
          <div class="flex flex-col gap-2">
            <Label for="name">{m['account.name']()}</Label>
            <Input
              id="name"
              name="name"
              autocomplete="name"
              maxlength={100}
              value={values.name}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? 'name-hint name-problem' : 'name-hint'}
            />
            <p id="name-hint" class="text-sm text-muted-foreground">{m['account.name-hint']()}</p>
            <FieldProblem id="name-problem" {problem} />
          </div>
          <Button type="submit" class="wide-on-phone">{m['account.save-name']()}</Button>
        </form>
      </OpeningRow>
      {#if data.details.email !== null}
        <Row
          text={m['account.email']()}
          detail={data.details.email}
          icon={envelope}
          href={resolve('/security#email')}
        />
      {/if}
    </ul>
  </Card>

  <Card>
    <ul class="rows">
      {#if data.culture}
        <Row
          text={m['account.culture-title']()}
          detail={m['account.culture-now']({
            language: languageName(data.culture.language ?? 'en'),
            country: countryName(data.culture.country, data.locale),
          })}
          icon={translate}
          href={resolve('/account/language')}
        />
      {/if}
      <OpeningRow
        text={m['theme.title']()}
        detail={themeNames[data.theme]()}
        icon={moon}
        heading={2}
        open={data.themeSaved && !form}
      >
        <ThemeChoice current={data.theme} saved={data.themeSaved && !form} />
      </OpeningRow>
      {#if data.keepsTasks !== null}
        <OpeningRow
          text={m['kept.title']()}
          detail={data.keepsTasks ? m['kept.on']() : m['kept.off']()}
          icon={deviceMobile}
          heading={2}
          open={data.tasksSaved && !form}
        >
          <KeepTasks on={data.keepsTasks} {...data.tasksDevice} saved={data.tasksSaved && !form} />
        </OpeningRow>
      {/if}
      <Row
        text={m['notification-settings.title']()}
        icon={bell}
        href={resolve('/notification-settings')}
      />
      <Row
        text={m['security.title']()}
        detail={m['account.security-detail']()}
        icon={shieldCheck}
        href={resolve('/security')}
      />
      {#if data.calendar}
        <Row
          text={m['own-calendar.title']()}
          detail={data.calendar.madeOn
            ? m['own-calendar.made']({
                day: nearDays({ first: data.calendar.madeOn }, data.locale),
              })
            : m['own-calendar.none']()}
          icon={calendarDots}
          href={resolve('/account/calendar')}
        />
      {/if}
      {#if data.formerHouseholds > 0}
        <Row
          text={m['account.former-title']()}
          detail={m['account.former-count']({ count: data.formerHouseholds })}
          icon={clock}
          href={resolve('/account/former-households')}
        />
      {/if}
      <!-- Not of a managed account, which its guardians run (ADR-0010 §7, ADR-0012 §6). -->
      {#if data.dataExport}
        <OpeningRow
          text={m['account.data-title']()}
          detail={copies[data.dataExport.state]()}
          icon={downloadSimple}
          heading={2}
          open={data.dataOpen ||
            data.dataExport.state === 'ready' ||
            form?.exportLater !== undefined}
        >
          <p>{m['account.data-intro']()}</p>
          <p role="status" class="empty:hidden">
            {data.dataExport.state === 'preparing' ? m['account.data-preparing']() : ''}
          </p>
          {#if !data.waitDays && (data.dataExport.state === 'ready' || data.dataExport.state === 'downloaded')}
            <p>{m['account.data-ready']()}</p>
          {/if}
          {#if data.waitDays}
            <!-- After a recovery with a code (ADR-0030 §2). -->
            <p>{m['recovery-wait.action']({ count: data.waitDays })}</p>
          {:else if data.dataExport.state !== 'preparing' && data.dataExport.confirm}
            <!-- Asking for a copy and downloading it need a recent sign-in (ADR-0010 §6,
               clarification); the security page says so. -->
            <p>{m['remove.confirm']()}</p>
            <a
              href={resolve('/security?confirm=data-export')}
              class="flex min-h-11 items-center self-start underline underline-offset-4"
            >
              {m['remove.confirm-link']()}
            </a>
          {:else}
            {#if data.dataExport.state === 'ready' || data.dataExport.state === 'downloaded'}
              <Button href={resolve('/account/export')} data-sveltekit-reload class="wide-on-phone">
                {m['account.data-download']()}
              </Button>
            {/if}
            {#if data.dataExport.state === 'none' || data.dataExport.state === 'downloaded'}
              <form method="POST" action="?/export" use:enhance class="flex flex-col print:hidden">
                <Button type="submit" variant="outline" class="wide-on-phone">
                  {data.dataExport.state === 'none'
                    ? m['account.data-ask']()
                    : m['account.data-again']()}
                </Button>
              </form>
            {/if}
          {/if}
        </OpeningRow>
      {/if}
    </ul>
  </Card>

  {#if data.mayStart || data.privacy || data.accessibility}
    <Card>
      <ul class="rows">
        {#if data.mayStart}
          <Row text={m['new-household.title']()} icon={house} href={resolve('/households/new')} />
        {/if}
        <!-- Never folded away (ADR-0012 §9, ADR-0011 §9). -->
        {#if data.privacy}
          <Row
            text={m['privacy.row']()}
            detail={m['link.new-tab']()}
            icon={lock}
            site={data.privacy}
          />
        {/if}
        {#if data.accessibility}
          <Row
            text={m['accessibility.row']()}
            detail={m['link.new-tab']()}
            icon={personArmsSpread}
            site={data.accessibility}
          />
        {/if}
      </ul>
    </Card>
  {/if}

  {#if data.dataExport}
    <Card>
      <ul class="rows">
        <Row
          text={m['account.delete']()}
          icon={trash}
          destructive
          href={resolve('/account/delete')}
        />
      </ul>
    </Card>
  {/if}
</main>
