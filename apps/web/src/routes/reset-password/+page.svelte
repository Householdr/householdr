<script lang="ts">
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { onTheWayBack } from '#lib/after-sign-in.js';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import RecoveryCodes from '#lib/components/RecoveryCodes.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useOneSubmit } from '#lib/hooks/use-one-submit.svelte.js';
  import { usePasskeyRecovery } from '#lib/hooks/use-passkey-recovery.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form: sent }: PageProps = $props();
  const form = $derived(sent && 'error' in sent ? sent : undefined);
  const passkey = usePasskeyRecovery();
  /** Ten new recovery codes, after the last one was used (ADR-0030 §1), and where they lead. */
  const made = $derived.by(() => {
    if (passkey.added && passkey.recoveryCodes) {
      return {
        codes: passkey.recoveryCodes,
        href: onTheWayBack(resolve('/sign-in?passkey=added'), page.url),
      };
    }
    if (!sent?.recoveryCodes) return undefined;
    const href = resolve(sent.saved ? '/sign-in?password=changed' : '/forgot-password');
    return { codes: sent.recoveryCodes, href: onTheWayBack(href, page.url) };
  });

  /** Saving a password replaces what the passkey's failure said. */
  const savePassword = useOneSubmit()(({ update }) => {
    passkey.clear();
    return update();
  });

  /** The error code of a refused password, in words (CODE-13). */
  const problem = $derived.by(() => {
    if (form?.error === 'too-short') return m['reset.too-short']();
    if (form?.error === 'too-long') return m['reset.too-long']();
    if (form?.error === 'breached') return m['reset.breached']();
    return undefined;
  });
  /** Whether only a recovery code is taken: the account has a passkey but no two-factor (ADR-0037 §1). */
  const recoveryOnly = $derived(data.code === 'recovery');
  /** Why a code wasn't taken, in words. */
  const codeProblemOf = (error: string | undefined) => {
    if (error === 'needs-code') {
      return recoveryOnly ? m['reset.needs-recovery-code']() : m['reset.needs-code']();
    }
    if (error === 'incorrect-code') {
      return recoveryOnly ? m['sign-in-code.incorrect-recovery']() : m['reset.incorrect-code']();
    }
    return undefined;
  };
  const codeProblem = $derived(codeProblemOf(form?.error));
  /** After repeated wrong codes, how long until the next try (ADR-0010 §2, clarification). */
  const waitFor = (seconds: number) =>
    seconds < 60
      ? m['reset.wait-seconds']({ count: seconds })
      : m['reset.wait-minutes']({ count: Math.ceil(seconds / 60) });
  const wait = $derived(form?.error === 'wait' ? waitFor(form.seconds) : undefined);
  const expired = $derived(
    data.account === null || form?.error === 'expired' || passkey.problem?.error === 'expired',
  );
  // Also when the link came to need one after the page was opened.
  const asksCode = $derived(data.code !== null || codeProblem !== undefined || wait !== undefined);

  /** Why the code for the passkey wasn't taken, in words. */
  const passkeyCodeProblem = $derived(codeProblemOf(passkey.problem?.error));
  /** Why no passkey was added, in words (CODE-13). */
  const passkeyProblem = $derived.by(() => {
    if (!passkey.problem) return undefined;
    if (passkey.problem.error === 'wait') return waitFor(passkey.problem.seconds);
    if (passkey.problem.error === 'exists') return m['reset.passkey-exists']();
    if (passkey.problem.error === 'unsure') return m['reset.passkey-unsure']();
    return passkeyCodeProblem ?? m['reset.passkey-not-added']();
  });
  /** What a browser that can't make a passkey says about them. */
  const unsupported = $derived(
    data.first ? m['reset.first-passkey-unsupported']() : m['reset.passkey-unsupported'](),
  );
  const codeLabel = $derived(recoveryOnly ? m['sign-in-code.recovery-code']() : m['reset.code']());
  const codeHint = $derived(
    recoveryOnly
      ? m['sign-in-code.recovery-code-hint']()
      : `${m['sign-in-code.intro']()} ${m['reset.recovery-code-hint']()}`,
  );
  // Not again once the server took one, while only the passkey is left to make.
  const passkeyAsksCode = $derived(!passkey.started && (asksCode || passkey.codeAsked));
</script>

<svelte:head>
  <title>{data.first ? m['reset.first-page-title']() : m['reset.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  {#if made}
    <RecoveryCodes
      codes={made.codes}
      level={1}
      next={{ href: made.href, text: m['recovery-codes.continue']() }}
    />
  {:else}
    <h1 class="text-2xl font-semibold">
      {data.first ? m['reset.first-title']() : m['reset.title']()}
    </h1>

    {#if expired}
      <p>{m['reset.expired']()}</p>
      <a
        href={onTheWayBack(resolve('/forgot-password'), page.url)}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['reset.ask-again']()}
      </a>
    {:else}
      <p class="wrap-break-word">{m['reset.account']({ email: data.account ?? '' })}</p>
      {#if data.first}
        <!-- A child who just took the account over (ADR-0010 §7). -->
        <p>{m['reset.first-intro']()}</p>
      {/if}
      {#if data.undoes}
        <p>{m['reset.undoes']()}</p>
      {/if}
      {#if asksCode || passkeyAsksCode}
        <p>{m['reset.no-codes']()}</p>
      {/if}
      {#key sent}
        {#if problem}
          <ErrorSummary heading={m['reset.failed']()} message={problem} />
        {:else if codeProblem}
          <ErrorSummary
            heading={m['reset.failed']()}
            message={codeProblem}
            fields={[{ id: 'code', problem: codeProblem }]}
          />
        {:else if wait}
          <ErrorSummary heading={m['reset.failed']()} message={wait} />
        {/if}
      {/key}

      <form method="POST" use:enhance={savePassword} class="flex flex-col gap-4">
        <div class="flex flex-col gap-2">
          <Label for="password">{m['reset.password']()}</Label>
          <Input
            id="password"
            name="password"
            type="password"
            autocomplete="new-password"
            required
            minlength={12}
            maxlength={128}
            aria-describedby={problem ? 'password-hint password-problem' : 'password-hint'}
            aria-invalid={problem ? true : undefined}
          />
          <p id="password-hint" class="text-sm text-muted-foreground">{m['reset.hint']()}</p>
          {#if problem}
            <p id="password-problem" class="text-sm text-destructive">{problem}</p>
          {/if}
        </div>
        {#if asksCode}
          <!-- One field for either code, told apart by its shape (ADR-0010 §2, §8). -->
          <div class="flex flex-col gap-2">
            <Label for="code">{codeLabel}</Label>
            <Input
              id="code"
              name="code"
              autocomplete="one-time-code"
              autocapitalize="none"
              spellcheck="false"
              required
              aria-invalid={codeProblem ? true : undefined}
              aria-describedby={codeProblem ? 'code-hint code-problem' : 'code-hint'}
            />
            <p id="code-hint" class="text-sm text-muted-foreground">
              {codeHint}
            </p>
            <FieldProblem id="code-problem" problem={codeProblem} />
          </div>
        {/if}
        <Button type="submit" class="mt-2 w-full">{m['reset.submit']()}</Button>
      </form>

      <!-- The same link registers a new passkey, where the browser can (ADR-0010 §8). -->
      {#if data.passkey && passkey.supported}
        <form
          aria-labelledby="new-passkey"
          class="flex flex-col gap-4 border-t pt-6"
          onsubmit={(event) => {
            event.preventDefault();
            void passkey.recover();
          }}
        >
          <h2 id="new-passkey" class="text-lg font-semibold">{m['reset.passkey']()}</h2>
          {#if data.first}
            <p>{m['reset.first-passkey-intro']()}</p>
          {:else}
            <p>
              {m['reset.passkey-intro']()}
              {#if !data.undoes}{m['reset.passkey-keeps']()}{/if}
            </p>
          {/if}
          {#key passkey.attempts}
            {#if passkeyProblem}
              <ErrorSummary
                heading={m['reset.passkey-failed']()}
                message={passkeyProblem}
                fields={passkeyCodeProblem
                  ? [{ id: 'passkey-code', problem: passkeyCodeProblem }]
                  : []}
              />
            {/if}
          {/key}
          {#if passkey.recoveryCodes}
            <RecoveryCodes codes={passkey.recoveryCodes} level={2} />
          {/if}
          {#if passkeyAsksCode}
            <div class="flex flex-col gap-2">
              <Label for="passkey-code">{codeLabel}</Label>
              <Input
                id="passkey-code"
                bind:value={passkey.code}
                autocomplete="one-time-code"
                autocapitalize="none"
                spellcheck="false"
                required
                aria-invalid={passkeyCodeProblem ? true : undefined}
                aria-describedby={passkeyCodeProblem
                  ? 'passkey-code-hint passkey-code-problem'
                  : 'passkey-code-hint'}
              />
              <p id="passkey-code-hint" class="text-sm text-muted-foreground">
                {codeHint}
              </p>
              <FieldProblem id="passkey-code-problem" problem={passkeyCodeProblem} />
            </div>
          {/if}
          <Button type="submit" variant="outline" class="w-full">
            {m['reset.passkey-submit']()}
          </Button>
        </form>
      {:else if data.passkey}
        {#if passkey.supported === false}
          <p class="border-t pt-6">{unsupported}</p>
        {/if}
        <noscript><p class="border-t pt-6">{unsupported}</p></noscript>
      {/if}
    {/if}
  {/if}
</main>
