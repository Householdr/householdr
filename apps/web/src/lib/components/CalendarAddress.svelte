<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useCopy } from '#lib/hooks/use-copy.svelte.js';
  import { dayText } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * The private address of the member's own calendar, on the account page (ADR-0041): what it does
   * before there is one, the address itself just this once, and ending it.
   */
  let {
    calendar,
    waitDays,
    locale,
    sent,
  }: {
    calendar: { madeOn: string | null; confirm: boolean };
    /** While making one waits after a recovery with a code (ADR-0030 §2). */
    waitDays: number | null;
    locale: string;
    /** What the last form of this part came to. */
    sent: { address?: string; ended?: boolean; later?: boolean } | undefined;
  } = $props();

  const clipboard = useCopy();
</script>

<Card as="section" aria-labelledby="calendar-title">
  <h2 id="calendar-title" class="text-lg font-semibold">{m['own-calendar.title']()}</h2>
  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key sent}
    {#if sent?.later}
      <ErrorSummary heading={m['own-calendar.failed']()} message={m['own-calendar.later']()} />
    {/if}
  {/key}
  <p role="status" class="empty:hidden">{sent?.ended ? m['own-calendar.ended']() : ''}</p>
  <p>{m['own-calendar.intro']()}</p>
  <p>{m['own-calendar.who']()}</p>
  <p>{m['own-calendar.late']()}</p>

  {#if sent?.address}
    <div class="flex flex-col gap-2">
      <Label for="calendar-address">{m['own-calendar.address']()}</Label>
      <!-- It takes the focus, so a screen reader reads it out (UI-7). SvelteKit looks for
           `autofocus` after a form that went through. -->
      <Input
        id="calendar-address"
        readonly
        value={sent.address}
        aria-describedby="calendar-address-help"
        autofocus
      />
      <p id="calendar-address-help" class="text-sm text-muted-foreground">
        {m['own-calendar.address-help']()}
      </p>
      {#if clipboard.supported}
        <Button type="button" onclick={() => clipboard.copy(sent.address ?? '')}>
          {m['own-calendar.copy']()}
        </Button>
      {/if}
      <p role="status" class="text-sm empty:hidden">
        {clipboard.copied === sent.address ? m['own-calendar.copied']() : ''}
      </p>
    </div>
  {/if}

  {#if calendar.madeOn}
    <p>{m['own-calendar.since']({ day: dayText(calendar.madeOn, locale) })}</p>
    <form method="POST" action="?/endCalendar" use:enhance class="flex flex-col">
      <Button type="submit" variant="outline">{m['own-calendar.end']()}</Button>
    </form>
  {/if}

  {#if waitDays}
    <p>{m['recovery-wait.action']({ count: waitDays })}</p>
  {:else if calendar.confirm}
    <!-- Making one needs a recent sign-in (ADR-0010 §6); the security page says so. -->
    <p>{m['remove.confirm']()}</p>
    <a
      href={resolve('/security?confirm=calendar-address')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['remove.confirm-link']()}
    </a>
  {:else}
    <form method="POST" action="?/makeCalendar" use:enhance class="flex flex-col gap-2">
      <!-- Before the button, whole, as whoever presses it agrees to it (ADR-0041 §3). -->
      <p id="calendar-agree">{m['own-calendar.agree']()}</p>
      {#if calendar.madeOn}
        <p id="calendar-again" class="text-sm text-muted-foreground">
          {m['own-calendar.again-help']()}
        </p>
      {/if}
      <Button
        type="submit"
        variant="outline"
        aria-describedby={calendar.madeOn ? 'calendar-agree calendar-again' : 'calendar-agree'}
      >
        {calendar.madeOn ? m['own-calendar.again']() : m['own-calendar.make']()}
      </Button>
    </form>
  {/if}
</Card>
