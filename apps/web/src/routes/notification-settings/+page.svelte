<script lang="ts">
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import NotificationSettingsForm from '#lib/components/NotificationSettingsForm.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { keepingFocus } from '#lib/enhance.js';
  import { usePush, type PushState } from '#lib/hooks/use-push.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { trailStart } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  const push = usePush(() => data.push);
  /** Where push stands on this device, in words. */
  const pushSaid: Record<PushState, () => string> = {
    'no-script': m['notification-settings.push-no-script'],
    unsupported: m['notification-settings.push-unsupported'],
    blocked: m['notification-settings.push-blocked'],
    off: m['notification-settings.push-off'],
    on: m['notification-settings.push-on'],
    failed: m['notification-settings.push-failed'],
  };

  /** Turning push on or off puts another button in place of the one pressed (UI-7). */
  const keeping = (act: () => Promise<void>) => (event: { currentTarget: Element }) =>
    keepingFocus(event.currentTarget, act);
</script>

<svelte:head>
  <title>{m['notification-settings.page-title']()}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['notification-settings.title']()}
    trail={[trailStart(data.trailFrom), { href: resolve('/account'), text: m['account.title']() }]}
    intro={data.preferences ? m['notification-settings.intro']() : undefined}
  />
  {#if data.preferences}
    <Card>
      <NotificationSettingsForm
        preferences={data.preferences}
        offered={data.offered}
        {form}
        locale={data.locale}
        children={data.flags['children-accounts']}
      />
    </Card>
  {:else}
    <Card>
      <p>
        {data.needsAddress
          ? m['notification-settings.needs-address']()
          : m['notification-settings.by-guardian']()}
      </p>
    </Card>
  {/if}

  <!-- Turned on and off for the device in hand, apart from the form: it needs JavaScript and the
       browser's permission (ADR-0014 §7, clarification). -->
  <Card as="section" aria-labelledby="push">
    <h2 id="push" class="text-lg font-semibold">{m['notification-settings.push-title']()}</h2>
    <p>{m['notification-settings.push-intro']()}</p>
    {#if data.push}
      {#if data.shares}
        <p>{m['notification-settings.push-shared']()}</p>
      {/if}
      <p role="status">{pushSaid[push.state]()}</p>
      {#if push.state === 'off' || push.state === 'failed'}
        <!-- What the button agrees to, all of it above the button (ADR-0014 §7, clarification). -->
        <div id="push-consent" class="flex flex-col gap-3">
          <p>{m['notification-settings.push-through']()}</p>
          <p>
            {m['notification-settings.push-abroad']()}
            <strong>{m['notification-settings.push-no-decision']()}</strong>
            {m['notification-settings.push-risk']()}
          </p>
          <p>{m['notification-settings.push-consent']()}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={push.busy}
          aria-describedby="push-consent"
          onclick={keeping(push.turnOn)}
        >
          {m['notification-settings.push-turn-on']()}
        </Button>
      {:else if push.state === 'on'}
        <Button
          type="button"
          variant="outline"
          disabled={push.busy}
          onclick={keeping(push.turnOff)}
        >
          {m['notification-settings.push-turn-off']()}
        </Button>
      {/if}
    {:else}
      <p>
        {data.preferences
          ? m['notification-settings.push-unavailable']()
          : m['notification-settings.push-unavailable-child']()}
      </p>
    {/if}
  </Card>
</main>
