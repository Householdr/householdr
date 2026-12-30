<script lang="ts">
  import QrCode from '#lib/components/QrCode.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { useCopy } from '#lib/hooks/use-copy.svelte.js';
  import { useShare } from '#lib/hooks/use-share.svelte.js';
  import type { InvitationWords } from '#lib/invitation-words.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * An invitation `link`, shown to whoever made it, this once: to share, to copy, and as a QR code for
   * when both are in the same room (ADR-0010 §5). Its `words` say whom it is for.
   */
  let {
    link,
    qr,
    words,
  }: {
    link: string;
    qr: { size: number; path: string } | undefined;
    words: InvitationWords;
  } = $props();

  const id = $props.id();
  const clipboard = useCopy();
  const sharing = useShare();
</script>

<div data-shown-once class="flex flex-col gap-2">
  <Label for="link-{id}">{words.label}</Label>
  <!-- The new link takes the focus, so a screen reader reads it out and the next Tab carries on from
       there (UI-7). SvelteKit looks for `autofocus` after a form that went through. -->
  <Input id="link-{id}" readonly value={link} aria-describedby="link-help-{id}" autofocus />
  <p id="link-help-{id}" class="text-sm text-muted-foreground">
    {words.help}
  </p>
  {#if sharing.supported}
    <Button
      type="button"
      onclick={() =>
        sharing.share({
          title: words.shareTitle,
          text: words.shareText,
          url: link,
        })}
    >
      {m['household.share']()}
    </Button>
  {/if}
  {#if clipboard.supported}
    <Button type="button" variant="outline" onclick={() => clipboard.copy(link)}>
      {m['household.copy']()}
    </Button>
  {/if}
  <p role="status" class="text-sm empty:hidden">
    {clipboard.copied === link ? m['household.copied']() : ''}
  </p>
  <p class="text-sm">{words.qrHelp}</p>
  {#if qr}
    <QrCode size={qr.size} path={qr.path} label={words.qr} />
  {/if}
</div>
