<script lang="ts">
  import type { SubmitFunction } from '$app/forms';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { tick } from 'svelte';
  import AccessKeys from '#lib/components/AccessKeys.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FactorFields from '#lib/components/FactorFields.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import ReportContact from '#lib/components/ReportContact.svelte';
  import QrCode from '#lib/components/QrCode.svelte';
  import RecoveryCodes from '#lib/components/RecoveryCodes.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { deviceName } from '#lib/device-name.js';
  import { enhance } from '#lib/enhance.js';
  import { useFactor, waitFor } from '#lib/hooks/use-factor.svelte.js';
  import { usePasskeys } from '#lib/hooks/use-passkeys.svelte.js';
  import { dayText } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  let passkeysHeading = $state<HTMLElement>();
  let removeHeading = $state<HTMLElement>();
  let addHeading = $state<HTMLElement>();
  let passwordHeading = $state<HTMLElement>();
  let emailHeading = $state<HTMLElement>();
  let takeOverHeading = $state<HTMLElement>();
  let twoFactorHeading = $state<HTMLElement>();
  let turnOffHeading = $state<HTMLElement>();
  let newCodesHeading = $state<HTMLElement>();
  let setupHeading = $state<HTMLElement>();
  const passkeys = usePasskeys();
  /** Whether there is an access key, which signing out all other devices ends (ADR-0025 §2). */
  const hasKeys = $derived(Boolean(data.keys?.list.length));
  /** The ids of what the page says that ends besides. */
  const othersAlsoEnd = $derived(
    [data.hasCalendar && 'others-calendar', hasKeys && 'others-keys'].filter(Boolean).join(' ') ||
      undefined,
  );

  const lastUsed = (days: number) =>
    days < 1 ? m['security.used-today']() : m['security.used-days']({ count: days });

  const added = (days: number) =>
    days < 1 ? m['security.added-today']() : m['security.added-days']({ count: days });

  /** What the last change did, for the status message (UI-12). */
  const status = $derived.by(() => {
    if (form?.done === 'signed-out') return m['security.signed-out']();
    if (form?.done === 'signed-out-others') return m['security.signed-out-others']();
    if (form?.done === 'not-found') return m['security.not-found']();
    return '';
  });

  const {
    problemOf: factorProblemOf,
    fieldsOf: factorField,
    asking,
    afterChange,
  } = useFactor(
    () => ({
      form,
      password: data.factor.password,
      code: data.factor.code,
      waitDays: data.waitDays,
    }),
    passkeys,
  );

  /**
   * Whether a passkey can confirm a change here: the account has one, and the browser can. Null
   * until the browser has said.
   */
  const withPasskey = $derived(data.factor.passkey && passkeys.supported);

  /** The passkey whose removal asks for a factor (ADR-0028 §3), while it is still there. */
  const removing = $derived(
    form?.change === 'remove-passkey'
      ? data.passkeys?.find((passkey) => passkey.id === form.passkey)
      : undefined,
  );

  /** What the last change to the passkeys did, for their status message (UI-12). */
  const passkeysStatus = $derived.by(() => {
    if (passkeys.outcome === 'added') return m['security.passkey-added']();
    if (passkeys.outcome === 'not-added' || passkeys.outcome === 'refused') {
      return m['security.passkey-failed']();
    }
    if (passkeys.outcome === 'expired') return m['security.passkey-add-expired']();
    if (form?.done === 'passkey-removed') return m['security.passkey-removed']();
    if (form?.done === 'passkey-not-found') return m['security.passkey-not-found']();
    // Asked to remove it, but it is gone, and the form that asks for a factor with it.
    if (form?.change === 'remove-passkey' && !removing) return m['security.passkey-not-found']();
    return '';
  });

  /** Why a passkey wasn't removed, in words (CODE-13). */
  const passkeysProblem = $derived(
    form?.passkeys === 'head' ? m['security.passkey-head']() : undefined,
  );

  const removeFactor = $derived(factorProblemOf('remove-passkey'));

  /**
   * Adding a passkey, in two steps (ADR-0028 §3): a factor confirms it first; then the browser makes
   * the passkey, on a click of its own, as some browsers make one only right after a click.
   */
  const addFactor = $derived(factorProblemOf('add-passkey'));
  const addConfirmed = $derived(form?.adding === true && !passkeys.confirmationUsed);

  /** Adds the passkey. Its button leaves once that is done or too late, so the focus moves on. */
  async function addPasskey() {
    await passkeys.add();
    await tick();
    if (!addConfirmed) passkeysHeading?.focus();
  }

  /** Why no link went to the new address, in words (CODE-13). */
  const emailProblem = $derived.by(() => {
    switch (form?.email ?? form?.takeOver) {
      case 'invalid':
        return m['sign-up.invalid']();
      case 'same':
        return m['security.email-same']();
      case 'later':
        return m['security.email-later']();
      default:
        return undefined;
    }
  });

  /** The problem next to the address field, when the address is what's wrong (UI-10). */
  const emailFieldProblem = $derived(
    form?.email === 'later' || form?.takeOver === 'later' ? undefined : emailProblem,
  );
  const emailFactor = $derived(factorProblemOf('email', { inline: true }));
  /** What asking to take the account over, or stopping that, did (UI-12). */
  const takeOverStatus = $derived.by(() => {
    if (form?.takeOver === 'sent') return m['take-over.sent']({ email: form.to });
    if (form?.takeOver === 'stopped') return m['take-over.stopped']();
    if (form?.takeOver === 'not-open') return m['take-over.not-open']();
    if (form?.takeOver === 'only-link') return m['take-over.not-here']();
    return '';
  });
  const takeOverFactor = $derived(factorProblemOf('take-over', { inline: true }));

  /** Why the new password wasn't saved, in words, next to its field (CODE-13, UI-10). */
  const passwordProblem = $derived.by(() => {
    switch (form?.password) {
      case 'too-short':
        return m['reset.too-short']();
      case 'too-long':
        return m['reset.too-long']();
      case 'breached':
        return m['reset.breached']();
      default:
        return undefined;
    }
  });
  const passwordFactor = $derived(factorProblemOf('password', { inline: true }));

  /** Why confirming it's you didn't work, in words (CODE-13). */
  const confirmProblem = $derived.by(() => {
    if (passkeys.outcome === 'not-signed' && passkeys.failedChange === null) {
      return data.password.set
        ? m['security.passkey-confirm-failed']()
        : m['security.factor-passkey-failed']();
    }
    if (!form?.confirm) return undefined;
    if (form.confirm === 'incorrect-code') return m['security.incorrect-code']();
    if (form.confirm !== 'wait') return m['security.incorrect-password']();
    return waitFor(form.seconds);
  });

  /** The app's setup, while turning two-factor on: after starting, or after a wrong code. */
  const setup = $derived(form?.setup);

  /** The setup key in groups of four, easier to read and type; apps ignore the spaces. */
  const groupsOfFour = /.{1,4}/g;
  const grouped = (key: string) => key.match(groupsOfFour)?.join(' ') ?? key;

  /** Why the last change to two-factor didn't work, in words (CODE-13). */
  const twoFactorProblem = $derived.by(() => {
    switch (form?.twoFactor) {
      case 'incorrect':
        return m['security.setup-incorrect']();
      case 'setup-gone':
        return m['security.setup-gone']();
      case 'unavailable':
        return m['security.two-factor-unavailable']();
      case 'recovery-wait':
        return m['recovery-wait.action']({ count: data.waitDays ?? 0 });
      case 'head':
        return m['security.two-factor-head']();
      default:
        return undefined;
    }
  });
  const turnOffFactor = $derived(factorProblemOf('two-factor-off'));
  const finishFactor = $derived(factorProblemOf('two-factor-on', { inline: true }));
  const newCodesFactor = $derived(factorProblemOf('recovery-codes'));

  /** Two-factor's state, and what the last change to it did, for its status message (UI-12). */
  const twoFactorStatus = $derived(
    data.twoFactor?.on ? m['security.two-factor-on']() : m['security.two-factor-off'](),
  );

  // The list is loaded again also after a refusal: the device was signed out already, so the page is
  // behind.
  const endSession: SubmitFunction =
    () =>
    async ({ update }) => {
      passkeys.clear();
      await update({ refreshAll: true });
    };

  /** Confirms `change` with a passkey, sending its form with the passkey's answer. */
  const confirmWith = (change: string) => (target: HTMLFormElement | null) => {
    void passkeys.confirm(target, change);
  };

  /** What confirming it's you is now good for, for the next 10 minutes (ADR-0010 §6, UI-12). */
  const confirmedStatus = $derived.by(() => {
    if (!data.confirmed || !data.changeable) return '';
    if (data.confirmFor === 'remove-member') return m['security.confirmed-member']();
    if (data.confirmFor === 'delete-profile') return m['security.confirmed-profile']();
    if (data.confirmFor === 'data-export') return m['security.confirmed-export']();
    if (data.confirmFor === 'calendar-address') return m['security.confirmed-calendar']();
    if (data.confirmFor === 'access-key') return m['security.confirmed-key']();
    if (data.confirmFor === 'approve-device') return m['security.confirmed-device']();
    if (data.confirmFor === 'head-role') return m['security.confirmed-head']();
    if (data.confirmFor === 'delete-account') return m['security.confirmed-deletion']();
    if (data.confirmFor === 'delete-child-account') return m['security.confirmed-child-account']();
    if (data.confirmFor === 'child-request') return m['security.confirmed-child-request']();
    if (data.confirmFor === 'delete-household') return m['security.confirmed-household']();
    if (data.confirmFor === 'unlink-account') return m['security.confirmed-unlink']();
    return '';
  });

  /** Where what it was confirmed for is done: in the account, or in one of its households. */
  const back = $derived.by(() => {
    if (data.confirmFor === 'approve-device')
      return { href: resolve('/approve-device'), text: m['security.back-to-device']() };
    if (data.confirmFor === 'access-key')
      return {
        href: resolve('/security#access-keys'),
        text: m['access-keys.notice-link'](),
      };
    if (
      data.confirmFor === 'data-export' ||
      data.confirmFor === 'calendar-address' ||
      data.confirmFor === 'delete-account'
    )
      return { href: resolve('/account'), text: m['security.back-to-account']() };
    return { href: resolve('/'), text: m['notification-settings.back']() };
  });

  /** Confirms it's you with one of the account's passkeys, then shows the page again. */
  async function confirmWithPasskey() {
    if (await passkeys.sign('/security/passkeys/confirm')) {
      await goto(resolve(`/security?confirm=${data.confirmFor ?? 'remove-member'}&confirmed`), {
        refreshAll: true,
      });
    }
  }

  /** A password sent to confirm it's you replaces what a passkey's failure said. */
  const confirmWithPassword: SubmitFunction = () => {
    passkeys.clear();
  };
</script>

<svelte:head>
  <title>{m['security.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['security.title']()}</h1>

  {#if data.waitDays}
    <!-- What waits after a recovery with a code, before anyone tries (ADR-0030 §2). -->
    <p class="rounded-lg border p-4">{m['recovery-wait.security']({ count: data.waitDays })}</p>
  {/if}

  <section aria-labelledby="devices" class="flex flex-col gap-4">
    <h2 id="devices" class="text-lg font-semibold">
      {m['security.devices']()}
    </h2>
    <ul aria-labelledby="devices" class="flex flex-col divide-y rounded-lg border">
      {#each data.devices as device (device.id)}
        <li class="flex flex-wrap items-center justify-between gap-3 p-4">
          <div id="device-{device.id}">
            <p class="font-medium">{deviceName(device)}</p>
            <p class="text-sm text-muted-foreground">
              {device.current ? m['security.this-device']() : lastUsed(device.daysSinceUse)}
            </p>
          </div>
          <!-- This device signs out below, as on every page (ADR-0010 §6, clarification). -->
          {#if !device.current}
            <form method="POST" action="?/signOutDevice" data-send-anyway use:enhance={endSession}>
              <input type="hidden" name="session" value={device.id} />
              <Button type="submit" variant="outline" aria-describedby="device-{device.id}">
                {m['security.sign-out']()}
              </Button>
            </form>
          {/if}
        </li>
      {/each}
    </ul>
    <!-- Also without other devices: one signed out by itself can have left a calendar address or an
         access key, which this ends (ADR-0041 §2, ADR-0025 §2). -->
    {#if data.hasCalendar || hasKeys || data.devices.some((device) => !device.current)}
      <form
        method="POST"
        action="?/signOutOthers"
        data-send-anyway
        use:enhance={endSession}
        class="flex flex-col items-start gap-2"
      >
        <Button type="submit" variant="outline" aria-describedby={othersAlsoEnd}>
          {m['security.sign-out-others']()}
        </Button>
        {#if data.hasCalendar}
          <p id="others-calendar" class="text-sm text-muted-foreground">
            {m['security.sign-out-others-calendar']()}
          </p>
        {/if}
        {#if hasKeys}
          <p id="others-keys" class="text-sm text-muted-foreground">
            {m['security.sign-out-others-keys']()}
          </p>
        {/if}
      </form>
    {/if}
    <p role="status">{status}</p>
    {#if data.mayApprove}
      <a
        href={resolve('/approve-device')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['security.approve-device']()}
      </a>
    {/if}
    {#if data.guards}
      <p id="children-devices">{m['security.children-intro']()}</p>
      <a
        href={resolve('/children')}
        aria-describedby="children-devices"
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['children.title']()}
      </a>
    {/if}
  </section>

  <!-- Where confirming it's you can be asked: takes no room while empty, but stays in place to be
       announced (UI-12). -->
  <p role="status" class="empty:-mb-6">
    {confirmedStatus}
  </p>
  {#if confirmedStatus}
    <!-- A way straight back: a new device's code works for minutes (ADR-0010 §4), and confirming for
         ten (§6). -->
    <Button href={back.href} class="self-start">{back.text}</Button>
  {/if}

  {#if data.confirming}
    <!-- For the page that sent someone here: it asks for a sign-in in the last 10 minutes (ADR-0010
         §6). -->
    <section aria-labelledby="confirm" class="flex flex-col gap-4">
      <h2 id="confirm" tabindex="-1" class="text-lg font-semibold">{m['security.confirm']()}</h2>
      <p id="confirm-intro">
        {#if data.confirmFor === 'delete-profile'}
          {m['security.confirm-intro-profile']()}
        {:else if data.confirmFor === 'data-export'}
          {m['security.confirm-intro-export']()}
        {:else if data.confirmFor === 'calendar-address'}
          {m['security.confirm-intro-calendar']()}
        {:else if data.confirmFor === 'access-key'}
          {m['security.confirm-intro-key']()}
        {:else if data.confirmFor === 'approve-device'}
          {m['security.confirm-intro-device']()}
        {:else if data.confirmFor === 'head-role'}
          {m['security.confirm-intro-head']()}
        {:else if data.confirmFor === 'delete-account'}
          {m['security.confirm-intro-deletion']()}
        {:else if data.confirmFor === 'delete-child-account'}
          {m['security.confirm-intro-child-account']()}
        {:else if data.confirmFor === 'child-request'}
          {m['security.confirm-intro-child-request']()}
        {:else if data.confirmFor === 'delete-household'}
          {m['security.confirm-intro-household']()}
        {:else if data.confirmFor === 'unlink-account'}
          {m['security.confirm-intro-unlink']()}
        {:else}
          {m['security.confirm-intro-member']()}
        {/if}
      </p>
      {#key form}
        {#key passkeys.attempts}
          {#if confirmProblem}
            <ErrorSummary heading={m['security.confirm-failed']()} message={confirmProblem} />
          {/if}
        {/key}
      {/key}
      {#if data.passkeys && data.passkeys.length > 0 && passkeys.supported}
        <Button type="button" variant="outline" onclick={confirmWithPasskey}>
          {m['security.confirm-passkey']()}
        </Button>
      {/if}
      {#if data.password.set}
        <!-- Keeps what it's for, should the page load again with a refusal. -->
        <form
          method="POST"
          action={data.confirmFor ? `?/confirm&confirm=${data.confirmFor}` : '?/confirm'}
          use:enhance={confirmWithPassword}
          class="flex flex-col gap-4"
        >
          <div class="flex flex-col gap-2">
            <Label for="confirm-password">{m['security.confirm-password']()}</Label>
            <Input
              id="confirm-password"
              name="password"
              type="password"
              autocomplete="current-password"
              required
              aria-describedby="confirm-intro"
            />
          </div>
          {#if data.confirmWithCode}
            <div class="flex flex-col gap-2">
              <Label for="confirm-code">{m['security.confirm-code']()}</Label>
              <Input
                id="confirm-code"
                name="code"
                autocomplete="one-time-code"
                inputmode="numeric"
                required
              />
            </div>
          {/if}
          <Button type="submit">{m['security.confirm-submit']()}</Button>
        </form>
      {:else}
        <!-- An account without a password has only its passkeys (ADR-0010 §2). -->
        {#if passkeys.supported === false}
          <p>{m['security.factor-passkey-unsupported']()}</p>
        {/if}
        <noscript><p>{m['security.factor-passkey-unsupported']()}</p></noscript>
      {/if}
    </section>
  {/if}

  {#if data.becomesOwn || data.takeOver}
    <!-- A child of the consent age makes a managed account their own (ADR-0010 §7). -->
    <section aria-labelledby="take-over" class="flex flex-col gap-4">
      <h2 id="take-over" tabindex="-1" bind:this={takeOverHeading} class="text-lg font-semibold">
        {m['take-over.title']()}
      </h2>
      {#if data.becomesOwn}
        {@const { state, day } = data.becomesOwn}
        <!-- They see when that happens, or that it is checked with them first (ADR-0043 §3). -->
        {#if state === 'checking'}
          <p>{m['take-over.checking']()}</p>
          <p>{m['take-over.checking-how']()}</p>
          <ReportContact contact={data.contact} />
        {:else if state === 'approved'}
          <p>{m['take-over.approved']({ day: dayText(day, data.locale) })}</p>
        {:else}
          <p>{m['take-over.open']({ day: dayText(day, data.locale) })}</p>
        {/if}
        {#if state === 'approved'}
          <p>{m['take-over.only-link']()}</p>
        {:else}
          <!-- They can stop it (ADR-0043 §2). -->
          <p>{m['take-over.open-stop']()}</p>
          <form
            method="POST"
            action="?/stopTakeOver"
            data-send-anyway
            use:enhance={afterChange(() => takeOverHeading)}
          >
            <Button type="submit" variant="outline">{m['take-over.stop']()}</Button>
          </form>
        {/if}
        {#if state !== 'checking'}
          <p>{m['take-over.worried']()}</p>
          <ReportContact contact={data.contact} />
        {/if}
      {:else if data.takeOver}
        <p>
          {data.takeOver.by === 'adult' ? m['take-over.intro-adult']() : m['take-over.intro']()}
        </p>
        <p>
          {data.takeOver.by === 'adult' ? m['take-over.wait-adult']() : m['take-over.wait']()}
        </p>
        <p>{m['take-over.worried']()}</p>
        <ReportContact contact={data.contact} />
        {#if data.takeOver.by === 'adult' && data.shares}
          <!-- As it was before they turned 18, until the account is their own (ADR-0010 §7). -->
          <p>{m['take-over.shared']()}</p>
        {/if}
        {#key form}
          {#key passkeys.attempts}
            {#if emailProblem}
              <ErrorSummary
                heading={m['security.email-failed']()}
                message={emailProblem}
                fields={emailFieldProblem
                  ? [{ id: 'take-over-email', problem: emailFieldProblem }]
                  : []}
              />
            {:else if takeOverFactor}
              <ErrorSummary
                heading={m['security.email-failed']()}
                message={takeOverFactor.message}
              />
            {/if}
          {/key}
        {/key}
        {#if data.takeOver.approved || data.factor.passkey}
          <form
            method="POST"
            action="?/takeOver"
            use:enhance={afterChange(() => takeOverHeading)}
            class="flex flex-col gap-4"
          >
            <div class="flex flex-col gap-2">
              <Label for="take-over-email">{m['take-over.email']()}</Label>
              <Input
                id="take-over-email"
                name="email"
                type="email"
                autocomplete="email"
                required
                maxlength={254}
                value={form?.typed ?? ''}
                aria-invalid={emailFieldProblem ? true : undefined}
                aria-describedby={emailFieldProblem
                  ? 'take-over-hint take-over-problem'
                  : 'take-over-hint'}
              />
              <p id="take-over-hint" class="text-sm text-muted-foreground">
                {m['take-over.hint']()}
              </p>
              <FieldProblem id="take-over-problem" problem={emailFieldProblem} />
            </div>
            {#if data.takeOver.approved}
              <Button type="submit" class="self-start">{m['security.change-email']()}</Button>
            {:else}
              <FactorFields
                id="take-over-factor"
                password={false}
                code={null}
                passkey={withPasskey}
                submit={m['security.change-email']()}
                onpasskey={confirmWith('take-over')}
                problem={takeOverFactor?.message}
              />
            {/if}
          </form>
        {/if}
        {#if data.takeOver.by === 'adult'}
          {#if !data.takeOver.approved && !data.factor.passkey}
            <p>{m['take-over.no-passkey']()}</p>
          {/if}
        {:else if !data.takeOver.approved}
          <!-- The other way to say it's them, and the only one without a passkey (ADR-0010 §7). -->
          <p>{m['take-over.ask']()}</p>
          <a
            href={resolve('/sign-in/device?child')}
            class="flex min-h-11 items-center self-start underline underline-offset-4"
          >
            {m['device.child-title']()}
          </a>
        {/if}
      {/if}
      <p role="status" class="wrap-break-word">
        {takeOverStatus}
      </p>
    </section>
  {/if}

  <!-- A managed account has no address, password or recovery codes (ADR-0010 §7, ADR-0030 §1). -->
  {#if data.password.address !== null}
    <section aria-labelledby="email" class="flex flex-col gap-4">
      <h2 id="email" tabindex="-1" bind:this={emailHeading} class="text-lg font-semibold">
        {m['security.email']()}
      </h2>
      <p class="wrap-break-word">{m['security.email-intro']({ email: data.password.address })}</p>
      {#key form}
        {#key passkeys.attempts}
          {#if emailProblem}
            <ErrorSummary
              heading={m['security.email-failed']()}
              message={emailProblem}
              fields={emailFieldProblem ? [{ id: 'new-email', problem: emailFieldProblem }] : []}
            />
          {:else if emailFactor}
            <ErrorSummary
              heading={m['security.email-failed']()}
              message={emailFactor.message}
              fields={factorField('email-factor', emailFactor)}
            />
          {/if}
        {/key}
      {/key}
      <form
        method="POST"
        action="?/email"
        use:enhance={afterChange(() => emailHeading)}
        class="flex flex-col gap-4"
      >
        <div class="flex flex-col gap-2">
          <Label for="new-email">{m['security.new-email']()}</Label>
          <Input
            id="new-email"
            name="email"
            type="email"
            autocomplete="email"
            required
            maxlength={254}
            value={form?.typed ?? ''}
            aria-invalid={emailFieldProblem ? true : undefined}
            aria-describedby={emailFieldProblem
              ? 'new-email-hint new-email-problem'
              : 'new-email-hint'}
          />
          <p id="new-email-hint" class="text-sm text-muted-foreground">
            {m['security.new-email-hint']()}
          </p>
          <FieldProblem id="new-email-problem" problem={emailFieldProblem} />
        </div>
        <FactorFields
          id="email-factor"
          password={data.factor.password}
          code={data.factor.code}
          passkey={withPasskey}
          submit={m['security.change-email']()}
          onpasskey={confirmWith('email')}
          problem={emailFactor?.message}
          field={emailFactor?.field}
        />
      </form>
      <p role="status" class="wrap-break-word">
        {form?.email === 'sent' ? m['security.email-sent']({ email: form.to }) : ''}
      </p>
    </section>

    <section aria-labelledby="password" class="flex flex-col gap-4">
      <h2 id="password" tabindex="-1" bind:this={passwordHeading} class="text-lg font-semibold">
        {m['security.password']()}
      </h2>
      <p>{data.password.set ? m['security.password-intro']() : m['security.no-password']()}</p>
      <!-- What a password means for a head's and a guardian's powers, before one is added (ADR-0037 §1). -->
      {#if !data.twoFactorOffered}
        <p>{m['security.password-no-two-factor']()}</p>
      {:else if !data.password.set}
        <p>{m['security.password-powers']()}</p>
      {/if}
      {#key form}
        {#key passkeys.attempts}
          {#if passwordProblem}
            <ErrorSummary
              heading={m['security.password-failed']()}
              message={passwordProblem}
              fields={[{ id: 'new-password', problem: passwordProblem }]}
            />
          {:else if passwordFactor}
            <ErrorSummary
              heading={m['security.password-failed']()}
              message={passwordFactor.message}
              fields={factorField('password-factor', passwordFactor)}
            />
          {/if}
        {/key}
      {/key}
      <form
        method="POST"
        action="?/password"
        use:enhance={afterChange(() => passwordHeading)}
        class="flex flex-col gap-4"
      >
        <!-- What password managers save the new password under; never shown or focused (UI-14). -->
        <input hidden type="email" autocomplete="username" value={data.password.address} />
        <div class="flex flex-col gap-2">
          <Label for="new-password">{m['security.new-password']()}</Label>
          <Input
            id="new-password"
            name="password"
            type="password"
            autocomplete="new-password"
            required
            minlength={12}
            maxlength={128}
            aria-invalid={passwordProblem ? true : undefined}
            aria-describedby={passwordProblem
              ? 'new-password-hint new-password-problem'
              : 'new-password-hint'}
          />
          <p id="new-password-hint" class="text-sm text-muted-foreground">
            {m['reset.hint']()}
          </p>
          <FieldProblem id="new-password-problem" problem={passwordProblem} />
        </div>
        <FactorFields
          id="password-factor"
          password={data.factor.password}
          code={data.factor.code}
          passkey={withPasskey}
          submit={data.password.set
            ? m['security.change-password']()
            : m['security.add-password']()}
          onpasskey={confirmWith('password')}
          problem={passwordFactor?.message}
          field={passwordFactor?.field}
        />
      </form>
      <p role="status">{form?.password === 'saved' ? m['security.password-saved']() : ''}</p>
    </section>
  {/if}

  {#if data.passkeys}
    <section aria-labelledby="passkeys" class="flex flex-col gap-4">
      <h2 id="passkeys" tabindex="-1" bind:this={passkeysHeading} class="text-lg font-semibold">
        {m['security.passkeys']()}
      </h2>
      <p>{m['security.passkeys-intro']()}</p>
      {#if data.shares}
        <p>{m['security.passkeys-shared']()}</p>
      {/if}
      {#key form}
        {#if passkeysProblem}
          <ErrorSummary heading={m['security.passkey-remove-failed']()} message={passkeysProblem} />
        {/if}
      {/key}
      {#if data.passkeys.length > 0}
        <ul aria-labelledby="passkeys" class="flex flex-col divide-y rounded-lg border">
          {#each data.passkeys as passkey (passkey.id)}
            <li class="flex flex-wrap items-center justify-between gap-3 p-4">
              <div id="passkey-{passkey.id}">
                <p class="font-medium">{deviceName(passkey)}</p>
                <p class="text-sm text-muted-foreground">{added(passkey.daysSinceAdded)}</p>
              </div>
              <!-- Asks for a factor first, below the list (ADR-0028 §3). -->
              <form
                method="POST"
                action="?/removePasskey"
                use:enhance={afterChange(
                  () => passkeysHeading,
                  () => removeHeading,
                )}
              >
                <input type="hidden" name="passkey" value={passkey.id} />
                <Button type="submit" variant="outline" aria-describedby="passkey-{passkey.id}">
                  {m['security.remove-passkey']()}
                </Button>
              </form>
            </li>
          {/each}
        </ul>
      {:else}
        <p>{m['security.no-passkeys']()}</p>
      {/if}
      {#if removing}
        <form
          method="POST"
          action="?/removePasskey"
          use:enhance={afterChange(() => passkeysHeading)}
          aria-labelledby="remove-passkey"
          class="flex flex-col gap-4"
        >
          <h3 id="remove-passkey" tabindex="-1" bind:this={removeHeading} class="font-semibold">
            {m['security.remove-passkey-heading']({ device: deviceName(removing) })}
          </h3>
          {#key form}
            {#key passkeys.attempts}
              {#if removeFactor}
                <ErrorSummary
                  heading={m['security.passkey-remove-failed']()}
                  message={removeFactor.message}
                  fields={factorField('remove-factor', removeFactor)}
                />
              {/if}
            {/key}
          {/key}
          <input type="hidden" name="passkey" value={removing.id} />
          <FactorFields
            id="remove-factor"
            password={data.factor.password}
            code={data.factor.code}
            passkey={withPasskey}
            submit={m['security.remove-passkey']()}
            onpasskey={confirmWith('remove-passkey')}
            problem={removeFactor?.message}
            field={removeFactor?.field}
          />
        </form>
      {/if}
      {#if passkeys.supported}
        {#if addConfirmed}
          <div class="flex flex-col gap-4">
            <h3 id="add-passkey" tabindex="-1" bind:this={addHeading} class="font-semibold">
              {m['security.add-passkey-now']()}
            </h3>
            <p id="add-passkey-intro">{m['security.add-passkey-now-intro']()}</p>
            <Button type="button" onclick={addPasskey} aria-describedby="add-passkey-intro">
              {m['security.add-passkey-now']()}
            </Button>
          </div>
        {:else if asking('add-passkey')}
          <form
            method="POST"
            action="?/addPasskey"
            use:enhance={afterChange(() => addHeading)}
            aria-labelledby="add-passkey"
            class="flex flex-col gap-4"
          >
            <h3 id="add-passkey" tabindex="-1" bind:this={addHeading} class="font-semibold">
              {m['security.add-passkey']()}
            </h3>
            {#key form}
              {#key passkeys.attempts}
                {#if addFactor}
                  <ErrorSummary
                    heading={m['security.passkey-add-failed']()}
                    message={addFactor.message}
                    fields={factorField('add-factor', addFactor)}
                  />
                {/if}
              {/key}
            {/key}
            {#if data.takeOver?.by === 'adult' && !data.factor.passkey}
              <p>{m['take-over.no-passkey']()}</p>
            {:else if !data.mayApprove && !data.factor.passkey}
              <!-- A child's account has nothing to confirm with but a new approval (ADR-0010 §7). -->
              <p>{m['security.add-passkey-ask']()}</p>
              <a
                href={resolve('/sign-in/device?child')}
                class="flex min-h-11 items-center self-start underline underline-offset-4"
              >
                {m['device.child-title']()}
              </a>
            {:else}
              <FactorFields
                id="add-factor"
                password={data.factor.password}
                code={data.factor.code}
                passkey={withPasskey}
                submit={m['security.add-passkey-continue']()}
                onpasskey={confirmWith('add-passkey')}
                problem={addFactor?.message}
                field={addFactor?.field}
              />
            {/if}
          </form>
        {:else}
          <!-- Asks for a factor first, here (ADR-0028 §3). -->
          <form
            method="POST"
            action="?/addPasskey"
            use:enhance={afterChange(
              () => addHeading,
              () => addHeading,
            )}
          >
            <Button type="submit">{m['security.add-passkey']()}</Button>
          </form>
        {/if}
      {/if}
      <p role="status">{passkeysStatus}</p>
    </section>
  {/if}

  {#if data.twoFactor}
    <section aria-labelledby="two-factor" class="flex flex-col gap-4">
      <h2 id="two-factor" tabindex="-1" bind:this={twoFactorHeading} class="text-lg font-semibold">
        {m['security.two-factor']()}
      </h2>
      <p>{m['security.two-factor-intro']()} {m['security.two-factor-powers']()}</p>
      {#if !data.twoFactor.on}
        <p>{m['security.two-factor-signs-out']()}</p>
      {/if}
      <p role="status">{twoFactorStatus}</p>
      {#key form}
        {#key passkeys.attempts}
          {#if twoFactorProblem}
            <ErrorSummary
              heading={m['security.two-factor-failed']()}
              message={twoFactorProblem}
              fields={form?.twoFactor === 'incorrect'
                ? [{ id: 'setup-code', problem: twoFactorProblem }]
                : []}
            />
          {:else if finishFactor}
            <ErrorSummary
              heading={m['security.two-factor-failed']()}
              message={finishFactor.message}
              fields={factorField('finish-factor', finishFactor)}
            />
          {/if}
        {/key}
      {/key}
      {#if setup}
        <h3 id="setup" tabindex="-1" bind:this={setupHeading} class="font-semibold">
          {m['security.setup']()}
        </h3>
        <ol class="flex list-decimal flex-col gap-4 ps-5">
          <li>
            <div class="flex flex-col gap-2">
              <p>{m['security.setup-scan']()}</p>
              <QrCode size={setup.qr.size} path={setup.qr.path} label={m['security.setup-qr']()} />
            </div>
          </li>
          <li>
            <div class="flex flex-col gap-2">
              <p>{m['security.setup-key']()}</p>
              <p><code class="font-mono">{grouped(setup.key)}</code></p>
            </div>
          </li>
          <li>
            <form
              method="POST"
              action="?/finishTwoFactor"
              use:enhance={afterChange(() => twoFactorHeading)}
              class="flex flex-col gap-4"
            >
              <!-- Says which setup this is, should another have been started elsewhere since. -->
              <input type="hidden" name="key" value={setup.key} />
              <div class="flex flex-col gap-2">
                <Label for="setup-code">{m['security.setup-code']()}</Label>
                <Input
                  id="setup-code"
                  name="code"
                  autocomplete="one-time-code"
                  inputmode="numeric"
                  required
                  aria-invalid={form?.twoFactor === 'incorrect' || undefined}
                  aria-describedby={form?.twoFactor === 'incorrect'
                    ? 'setup-code-hint setup-code-problem'
                    : 'setup-code-hint'}
                />
                <p id="setup-code-hint" class="text-sm text-muted-foreground">
                  {m['security.setup-code-hint']()}
                </p>
                <FieldProblem
                  id="setup-code-problem"
                  problem={form?.twoFactor === 'incorrect' ? twoFactorProblem : undefined}
                />
              </div>
              <!-- Turning it on asks for one of the account's factors, with the code (ADR-0028 §3). -->
              <FactorFields
                id="finish-factor"
                password={data.factor.password}
                code={data.factor.code}
                passkey={withPasskey}
                submit={m['security.setup-submit']()}
                onpasskey={confirmWith('two-factor-on')}
                problem={finishFactor?.message}
                field={finishFactor?.field}
              />
            </form>
          </li>
        </ol>
      {:else if data.twoFactor.on}
        {#if asking('two-factor-off')}
          <!-- Turning it off asks for a factor first (ADR-0028 §3). -->
          <form
            method="POST"
            action="?/turnOffTwoFactor"
            use:enhance={afterChange(() => twoFactorHeading)}
            aria-labelledby="turn-off"
            class="flex flex-col gap-4"
          >
            <h3 id="turn-off" tabindex="-1" bind:this={turnOffHeading} class="font-semibold">
              {m['security.turn-off']()}
            </h3>
            {#key form}
              {#key passkeys.attempts}
                {#if turnOffFactor}
                  <ErrorSummary
                    heading={m['security.two-factor-failed']()}
                    message={turnOffFactor.message}
                    fields={factorField('turn-off-factor', turnOffFactor)}
                  />
                {/if}
              {/key}
            {/key}
            <FactorFields
              id="turn-off-factor"
              password={data.factor.password}
              code={data.factor.code}
              passkey={withPasskey}
              submit={m['security.turn-off']()}
              onpasskey={confirmWith('two-factor-off')}
              problem={turnOffFactor?.message}
              field={turnOffFactor?.field}
            />
          </form>
        {:else}
          <form
            method="POST"
            action="?/turnOffTwoFactor"
            use:enhance={afterChange(
              () => twoFactorHeading,
              () => turnOffHeading,
            )}
          >
            <Button type="submit" variant="outline">{m['security.turn-off']()}</Button>
          </form>
        {/if}
      {:else}
        <form method="POST" action="?/startTwoFactor" use:enhance={afterChange(() => setupHeading)}>
          <Button type="submit">{m['security.turn-on']()}</Button>
        </form>
      {/if}
    </section>
  {/if}

  {#if data.password.address !== null}
    <section aria-labelledby="recovery-codes" class="flex flex-col gap-4">
      <h2 id="recovery-codes" class="text-lg font-semibold">{m['security.recovery-codes']()}</h2>
      <p>{m['security.recovery-codes-intro']()}</p>
      <p role="status">
        {form?.recoveryCodes
          ? m['security.recovery-codes-made']()
          : m['security.recovery-codes-left']({ count: data.recoveryCodesLeft })}
      </p>
      {#if form?.recoveryCodes}
        <RecoveryCodes
          codes={form.recoveryCodes}
          level={3}
          next={{ href: resolve('/security'), text: m['security.recovery-codes-done']() }}
        />
      {:else}
        {#if asking('recovery-codes')}
          <!-- Making new codes asks for a factor first (ADR-0028 §3). -->
          <form
            method="POST"
            action="?/newRecoveryCodes"
            use:enhance={afterChange(() => undefined)}
            aria-labelledby="new-codes"
            class="flex flex-col gap-4"
          >
            <h3 id="new-codes" tabindex="-1" bind:this={newCodesHeading} class="font-semibold">
              {m['security.new-recovery-codes']()}
            </h3>
            {#key form}
              {#key passkeys.attempts}
                {#if newCodesFactor}
                  <ErrorSummary
                    heading={m['security.recovery-codes-failed']()}
                    message={newCodesFactor.message}
                    fields={factorField('new-codes-factor', newCodesFactor)}
                  />
                {/if}
              {/key}
            {/key}
            <FactorFields
              id="new-codes-factor"
              password={data.factor.password}
              code={data.factor.code}
              passkey={withPasskey}
              submit={m['security.new-recovery-codes']()}
              onpasskey={confirmWith('recovery-codes')}
              problem={newCodesFactor?.message}
              field={newCodesFactor?.field}
            />
          </form>
        {:else}
          <form
            method="POST"
            action="?/newRecoveryCodes"
            use:enhance={afterChange(
              () => undefined,
              () => newCodesHeading,
            )}
          >
            <Button type="submit" variant="outline">{m['security.new-recovery-codes']()}</Button>
          </form>
        {/if}
      {/if}
    </section>
  {/if}

  {#if data.keys}
    <AccessKeys
      keys={data.keys.list}
      max={data.keys.max}
      addresses={data.keys.addresses}
      waitDays={data.waitDays}
      confirm={!data.changeable}
      locale={data.locale}
      sent={form?.key}
    />
  {/if}

  <a href={resolve('/')} class="flex min-h-11 items-center self-start underline underline-offset-4">
    {m['notification-settings.back']()}
  </a>

  {#if data.signingOut}
    <!-- Right before the button to sign out, which a managed account has only here: nobody comes back
         by themselves with a password (ADR-0010 §7, clarification). -->
    <p>
      {data.signingOut === 'adult'
        ? m['security.sign-out-adult']()
        : m['security.sign-out-child']()}
    </p>
  {/if}
</main>
