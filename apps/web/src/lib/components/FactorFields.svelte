<script lang="ts">
  import type { Snippet } from 'svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * What a change to how the account signs in asks for, in the form that makes it (ADR-0028 §3):
   * the current password, or one of the account's passkeys. With `code`, the password needs a code
   * too: a recovery code, or `either` that or one from the app (ADR-0037 §1).
   * It ends with the button that sends the change, labelled `submit`. With `passkey`, a button asks
   * for a passkey and hands the form to `onpasskey`, to send it with the passkey's answer; for an
   * account without a password, that is the button that sends the change. Where the browser can't
   * use passkeys, or runs no JavaScript, such an account is told so in place of the fields (UI-10);
   * `passkey` is null until the browser has said. `problem` is why the
   * last factor wasn't taken, next to the field it is about, `field`. `legend` goes above the fields in
   * place of what they ask for, and `children` after the buttons, such as a way not to do it.
   */
  let {
    id,
    password,
    code,
    passkey,
    submit,
    onpasskey,
    problem,
    field,
    legend: title,
    children,
  }: {
    id: string;
    password: boolean;
    code: 'either' | 'recovery' | null;
    passkey: boolean | null;
    submit: string;
    onpasskey: (form: HTMLFormElement | null) => void;
    problem?: string;
    field?: 'password' | 'code';
    legend?: string;
    children?: Snippet;
  } = $props();
  let fields = $state<HTMLFieldSetElement>();
  /** Hands the form these fields are in to `onpasskey`. */
  const withPasskey = () => {
    onpasskey(fields?.form ?? null);
  };

  /** What the fields ask for, by what the account can give here: its own words, not the confirm step's. */
  const legend = $derived.by(() => {
    if (title !== undefined) return title;
    if (!password) return m['security.factor-legend-passkey']();
    return passkey ? m['security.factor']() : m['security.factor-legend-password']();
  });

  const passwordProblem = $derived(field === 'password' ? problem : undefined);
  const codeProblem = $derived(field === 'code' ? problem : undefined);
</script>

<fieldset bind:this={fields} class="flex flex-col gap-4">
  <legend class="mb-2 font-medium">{legend}</legend>
  {#if password}
    <div class="flex flex-col gap-2">
      <Label for="{id}-password">{m['security.factor-password']()}</Label>
      <!-- The fields marked data-factor are left out when a passkey confirms the change instead. -->
      <Input
        id="{id}-password"
        name="factor-password"
        type="password"
        autocomplete="current-password"
        required
        data-factor
        aria-invalid={passwordProblem ? true : undefined}
        aria-describedby={passwordProblem ? `${id}-password-problem` : undefined}
      />
      <FieldProblem id="{id}-password-problem" problem={passwordProblem} />
    </div>
    {#if code}
      <div class="flex flex-col gap-2">
        <Label for="{id}-code">
          {code === 'recovery' ? m['security.factor-recovery-code']() : m['security.factor-code']()}
        </Label>
        <Input
          id="{id}-code"
          name="factor-code"
          autocomplete="one-time-code"
          autocapitalize="none"
          spellcheck="false"
          required
          data-factor
          aria-invalid={codeProblem ? true : undefined}
          aria-describedby={codeProblem ? `${id}-code-problem` : undefined}
        />
        <FieldProblem id="{id}-code-problem" problem={codeProblem} />
      </div>
    {/if}
  {:else if passkey}
    <p>{m['security.factor-passkey-hint']()}</p>
  {:else if passkey === false}
    <p>{m['security.factor-passkey-unsupported']()}</p>
  {/if}
  {#if !password}
    <noscript><p>{m['security.factor-passkey-unsupported']()}</p></noscript>
  {/if}
  <input type="hidden" name="factor-passkey" value="" />
</fieldset>
<div class="flex flex-wrap gap-3">
  {#if password}
    <Button type="submit">{submit}</Button>
    {#if passkey}
      <Button type="button" variant="outline" onclick={withPasskey}>
        {m['security.factor-passkey']()}
      </Button>
    {/if}
  {:else if passkey}
    <Button type="button" onclick={withPasskey}>
      {submit}
    </Button>
  {/if}
  {@render children?.()}
</div>
