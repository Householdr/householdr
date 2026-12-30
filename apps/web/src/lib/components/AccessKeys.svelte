<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useCopy } from '#lib/hooks/use-copy.svelte.js';
  import { dayText } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * The access keys for someone's own tools, on the security page (ADR-0025 §2, §3): what each may do
   * and until when, ending one, and making one, whose secret shows just this once. The connections with
   * assistants that they allowed are among them (ADR-0053 §1).
   */
  let {
    keys,
    max,
    allows,
    addresses,
    waitDays,
    confirm,
    locale,
    sent,
  }: {
    keys: {
      id: string;
      name: string;
      /** Whether it is a connection with an assistant. */
      connection: boolean;
      mayMark: boolean;
      madeOn: string;
      until: string;
    }[];
    /** How many an account can have. */
    max: number;
    /** Whether some assistants can connect without a key (ADR-0053). */
    allows: boolean;
    /** Where a tool sends its key: the MCP server (ADR-0026 §2), and the API (ADR-0025 §1). */
    addresses: { assistant: string; tool: string };
    /** While making one waits after a recovery with a code (ADR-0030 §2). */
    waitDays: number | null;
    /** Whether they confirm it's them first (ADR-0010 §6). */
    confirm: boolean;
    locale: string;
    /** What the last form of this part came to. */
    sent:
      | {
          secret?: string;
          ended?: boolean;
          /** The assistant whose connection ended, if it was one. */
          connection?: string | null;
          problem?: 'invalid' | 'later';
          name?: string;
          mayMark?: boolean;
        }
      | undefined;
  } = $props();

  const clipboard = useCopy();
  const nameProblem = $derived(
    sent?.problem === 'invalid' ? m['access-keys.invalid']() : undefined,
  );
  const endedStatus = $derived.by(() => {
    if (!sent?.ended) return '';
    return sent.connection
      ? m['access-keys.connection-ended']({ assistant: sent.connection })
      : m['access-keys.ended']();
  });
  const hasConnections = $derived(keys.some(({ connection }) => connection));

  /** What a key or a connection may do. */
  const does = ({ name, connection, mayMark }: (typeof keys)[number]) => {
    if (connection) {
      return mayMark
        ? m['access-keys.connection-marks']({ assistant: name })
        : m['access-keys.connection-reads']({ assistant: name });
    }
    return mayMark ? m['access-keys.marks']() : m['access-keys.reads']();
  };
</script>

<Card as="section" aria-labelledby="access-keys">
  <h2 id="access-keys" tabindex="-1" class="text-lg font-semibold">{m['access-keys.title']()}</h2>
  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key sent}
    {#if sent?.problem}
      <ErrorSummary
        heading={m['access-keys.failed']()}
        message={nameProblem ?? m['access-keys.later']()}
        fields={nameProblem ? [{ id: 'key-name', problem: nameProblem }] : []}
      />
    {/if}
  {/key}
  <p role="status" class="empty:hidden">{endedStatus}</p>
  <p>{m['access-keys.intro']()}</p>
  <p>{m['access-keys.ends']()}</p>

  {#if sent?.secret}
    <div data-shown-once class="flex flex-col gap-2">
      <Label for="new-key">{m['access-keys.new']()}</Label>
      <!-- It takes the focus, so a screen reader reads it out (UI-7). SvelteKit looks for
           `autofocus` after a form that went through. -->
      <Input id="new-key" readonly value={sent.secret} aria-describedby="new-key-help" autofocus />
      <p id="new-key-help" class="text-sm text-muted-foreground">{m['access-keys.new-help']()}</p>
      {#if clipboard.supported}
        <Button type="button" onclick={() => clipboard.copy(sent.secret ?? '')}>
          {m['access-keys.copy']()}
        </Button>
      {/if}
      <p role="status" class="text-sm empty:hidden">
        {clipboard.copied === sent.secret ? m['access-keys.copied']() : ''}
      </p>
    </div>
  {/if}

  <!-- Beside the new key and the list, as a tool asks for both. -->
  <div class="flex flex-col gap-2">
    <p>{m['access-keys.addresses']()}</p>
    <dl class="flex flex-col gap-2">
      <div>
        <dt>{m['access-keys.assistant']()}</dt>
        <dd class="font-medium wrap-break-word select-all">{addresses.assistant}</dd>
      </div>
      <div>
        <dt>{m['access-keys.other-tool']()}</dt>
        <dd class="font-medium wrap-break-word select-all">{addresses.tool}</dd>
      </div>
    </dl>
    {#if allows}
      <p>{m['access-keys.allows']()}</p>
    {/if}
    <!-- In a new tab, as the key above shows only this once. -->
    <a
      href="https://github.com/Householdr/householdr/blob/main/docs/api.md"
      target="_blank"
      rel="external noopener noreferrer"
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['access-keys.docs']()}
    </a>
  </div>

  {#if keys.length > 0}
    <ul aria-labelledby="access-keys" class="rows">
      {#each keys as key (key.id)}
        <li class="flex flex-col items-start gap-3 p-4">
          <div class="w-full wrap-break-word">
            <p id="key-{key.id}" class="font-medium">{key.name}</p>
            <p>{does(key)}</p>
            <p class="text-sm text-muted-foreground">
              {m['access-keys.works']({
                day: dayText(key.madeOn, locale),
                until: dayText(key.until, locale),
              })}
            </p>
          </div>
          <form method="POST" action="?/endKey" use:enhance>
            <input type="hidden" name="key" value={key.id} />
            <Button type="submit" variant="outline" aria-describedby="key-{key.id}">
              {key.connection ? m['access-keys.connection-end']() : m['access-keys.end']()}
            </Button>
          </form>
        </li>
      {/each}
    </ul>
  {/if}

  <h3 class="font-semibold">{m['access-keys.make']()}</h3>
  {#if keys.length >= max}
    <p>
      {hasConnections
        ? m['access-keys.full-connections']({ count: max })
        : m['access-keys.full']({ count: max })}
    </p>
  {:else if waitDays}
    <p>{m['recovery-wait.action']({ count: waitDays })}</p>
  {:else if confirm}
    <!-- Making one needs a recent sign-in (ADR-0010 §6), confirmed further up this page. -->
    <p>{m['access-keys.confirm']()}</p>
    <a
      href={resolve('/security?confirm=access-key#confirm')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['remove.confirm-link']()}
    </a>
  {:else}
    <form method="POST" action="?/makeKey" use:enhance class="flex flex-col gap-4">
      <!-- All of it before the button, as whoever presses it agrees to it (ADR-0025 §3). -->
      <div id="key-agree" class="flex flex-col gap-2">
        <p>{m['access-keys.agree-tools']()}</p>
        <p>{m['access-keys.agree-assistants']()}</p>
        <p>{m['access-keys.agree']()}</p>
      </div>
      <div class="flex flex-col gap-2">
        <Label for="key-name">{m['access-keys.name']()}</Label>
        <Input
          id="key-name"
          name="name"
          required
          maxlength={50}
          autocomplete="off"
          value={sent?.name ?? ''}
          aria-invalid={nameProblem ? true : undefined}
          aria-describedby={nameProblem ? 'key-name-help key-name-problem' : 'key-name-help'}
        />
        <p id="key-name-help" class="text-sm text-muted-foreground">
          {m['access-keys.name-help']()}
        </p>
        <FieldProblem id="key-name-problem" problem={nameProblem} />
      </div>
      <div class="flex flex-col gap-1">
        <!-- The label around the box makes the whole line its target (UI-8). -->
        <label class="flex min-h-11 items-center gap-3">
          <input
            name="mayMark"
            type="checkbox"
            class="size-5 shrink-0 accent-primary"
            checked={sent?.mayMark ?? false}
            aria-describedby="key-mark-help"
          />
          {m['access-keys.may-mark']()}
        </label>
        <p id="key-mark-help" class="text-sm text-muted-foreground">
          {m['access-keys.may-mark-help']()}
        </p>
      </div>
      <Button type="submit" variant="outline" aria-describedby="key-agree">
        {m['access-keys.submit']()}
      </Button>
    </form>
  {/if}
</Card>
