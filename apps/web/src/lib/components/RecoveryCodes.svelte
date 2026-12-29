<script lang="ts">
  import type { ResolvedPathname } from '$app/types';
  import type { Attachment } from 'svelte/attachments';
  import { Button } from '#lib/components/ui/button/index.js';
  import { useCopy } from '#lib/hooks/use-copy.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * An account's ten new recovery codes, shown this once, to copy, download or print (ADR-0030 §1),
   * under a heading of `level`, which takes the focus when they appear in a page already open.
   * `next`, if any, goes on, also without saving them, and loads its page anew: who is signed in
   * may have changed. While they show, the bar offers no other language, which would take them away.
   */
  let {
    codes,
    level,
    next,
  }: {
    codes: string[];
    level: 1 | 2 | 3;
    next?: { href: ResolvedPathname; text: string };
  } = $props();
  const id = $props.id();
  const clipboard = useCopy();
  const text = $derived(codes.join('\n'));
  /** The file says what they are for, as it is found long after. */
  const file = $derived(`${m['recovery-codes.file']()}\n\n${text}\n`);
  const focus: Attachment<HTMLElement> = (heading) => {
    heading.focus();
  };
</script>

<svelte:element
  this={`h${String(level)}`}
  {id}
  data-shown-once
  tabindex="-1"
  {@attach focus}
  class={level === 1 ? 'text-2xl font-semibold' : 'text-lg font-semibold'}
>
  {m['recovery-codes.title']()}
</svelte:element>
<p>{m['recovery-codes.intro']()}</p>
<ul aria-labelledby={id} class="flex flex-wrap gap-x-6 gap-y-2 rounded-lg bg-muted p-4 font-mono">
  {#each codes as code (code)}
    <li>{code}</li>
  {/each}
</ul>
<div class="flex flex-wrap gap-2 print:hidden">
  {#if clipboard.supported}
    <Button type="button" variant="outline" onclick={() => clipboard.copy(text)}>
      {m['recovery-codes.copy']()}
    </Button>
  {/if}
  <a
    href="data:text/plain;charset=utf-8,{encodeURIComponent(file)}"
    download="householdr-recovery-codes.txt"
    class="flex min-h-11 items-center px-2 underline underline-offset-4"
  >
    {m['recovery-codes.download']()}
  </a>
  {#if clipboard.supported}
    <Button
      type="button"
      variant="outline"
      onclick={() => {
        globalThis.print();
      }}
    >
      {m['recovery-codes.print']()}
    </Button>
  {/if}
</div>
<p role="status" class="empty:hidden">
  {clipboard.copied === text ? m['recovery-codes.copied']() : ''}
</p>
{#if next}
  <a
    href={next.href}
    data-sveltekit-reload
    class="flex min-h-11 items-center self-start underline underline-offset-4 print:hidden"
  >
    {next.text}
  </a>
{/if}
