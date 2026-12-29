<script lang="ts">
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { onTheWayBack } from '#lib/after-sign-in.js';
  import AccessibilityLink from '#lib/components/AccessibilityLink.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import QrCode from '#lib/components/QrCode.svelte';
  import SmallLink from '#lib/components/SmallLink.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useDeviceWait } from '#lib/hooks/use-device-wait.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  const wait = useDeviceWait(() => data.asked?.code);

  const title = $derived.by(() => {
    if (data.asked) return m['device.code-page-title']();
    return data.child ? m['device.child-page-title']() : m['device.page-title']();
  });

  /** Why a code ended without signing in, in words (CODE-13). */
  const endings = { expired: m['device.expired'], others: m['device.others'] };

  /** The error code of what was asked, in words (CODE-13). */
  const problem = $derived.by(() => {
    if (form?.error === 'limit') return m['device.limit']();
    // Only while the code is there: once it expired, the page says that instead.
    if (form?.error === 'waiting' && data.asked) return m['device.waiting']();
    if (form?.error === 'expired' || form?.error === 'others') return endings[form.error]();
    return undefined;
  });
</script>

<svelte:head>
  <title>{title}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">
    {data.child ? m['device.child-title']() : m['device.title']()}
  </h1>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if problem}
      <ErrorSummary heading={m['device.failed']()} message={problem} />
    {/if}
  {/key}
  <p role="status" class="empty:-mb-6">
    {wait.ended && !problem ? endings[wait.ended]() : ''}
  </p>

  {#if data.asked}
    <ol class="flex list-decimal flex-col gap-2 pl-5">
      <li>{data.child ? m['device.child-step-scan']() : m['device.step-scan']()}</li>
      <li>{m['device.step-approve']()}</li>
    </ol>
    <QrCode size={data.asked.qr.size} path={data.asked.qr.path} label={m['device.qr']()} />
    <dl class="flex flex-col gap-1">
      <dt class="text-sm font-medium">{m['device.code']()}</dt>
      <dd><code class="text-2xl font-semibold tracking-wider">{data.asked.code}</code></dd>
    </dl>
    <p>{m['device.valid']()}</p>
    <form
      method="POST"
      action={onTheWayBack(data.child ? '?/collect&child' : '?/collect', page.url)}
      use:enhance
    >
      <Button type="submit" class="w-full">{m['device.continue']()}</Button>
    </form>
    <form
      method="POST"
      action={onTheWayBack(data.child ? '?/ask&child' : '?/ask', page.url)}
      use:enhance
    >
      <Button type="submit" variant="outline" class="w-full">{m['device.new-code']()}</Button>
    </form>
  {:else}
    <p>{data.child ? m['device.child-intro']() : m['device.intro']()}</p>
    <form
      method="POST"
      action={onTheWayBack(data.child ? '?/ask&child' : '?/ask', page.url)}
      use:enhance
    >
      <Button type="submit" class="w-full">{m['device.show-code']()}</Button>
    </form>
  {/if}

  {#if data.mayChangeChild}
    <!-- A child on the device goes back to who is using it (ADR-0010 §7, clarification). -->
    <SmallLink href={resolve('/change-child')} text={m['change-child.title']()} />
  {:else}
    <SmallLink href={onTheWayBack(resolve('/sign-in'), page.url)} text={m['device.other-way']()} />
  {/if}
  <AccessibilityLink href={data.accessibility} quiet />
</main>
