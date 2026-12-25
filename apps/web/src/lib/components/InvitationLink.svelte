<script lang="ts">
  import QrCode from '#lib/components/QrCode.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { useCopy } from '#lib/hooks/use-copy.svelte.js';
  import { useShare } from '#lib/hooks/use-share.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * An invitation `link` for `name`, shown to the head who made it, this once: to share, to copy,
   * and as a QR code for when both are in the same room (ADR-0010 §5).
   */
  let {
    link,
    qr,
    name,
    household,
  }: {
    link: string;
    qr: { size: number; path: string } | undefined;
    name: string;
    household: string;
  } = $props();

  const id = $props.id();
  const clipboard = useCopy();
  const sharing = useShare();
</script>

<div class="flex flex-col gap-2">
  <Label for="link-{id}">{m['household.link']({ name })}</Label>
  <!-- The new link takes the focus, so a screen reader reads it out and the next Tab carries on from
       there (UI-7). SvelteKit looks for `autofocus` after a form that went through. -->
  <Input id="link-{id}" readonly value={link} aria-describedby="link-help-{id}" autofocus />
  <p id="link-help-{id}" class="text-sm text-muted-foreground">
    {m['household.link-help']({ name })}
  </p>
  {#if sharing.supported}
    <Button
      type="button"
      onclick={() =>
        sharing.share({
          title: m['household.share-title']({ household }),
          text: m['household.share-text']({ household }),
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
  <p class="text-sm">{m['household.qr-help']({ name })}</p>
  {#if qr}
    <QrCode size={qr.size} path={qr.path} label={m['household.qr']({ name })} />
  {/if}
</div>
