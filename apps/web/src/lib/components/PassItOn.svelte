<script lang="ts">
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { useCopy } from '#lib/hooks/use-copy.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * The instance's privacy policy, for a head to pass on to `name`, whom they just added (ADR-0012
   * §9, clarification): its link to copy, or to select where the browser can't. Nothing where the
   * operator set none.
   */
  let { href, name }: { href: string | null; name: string } = $props();

  const id = $props.id();
  const clipboard = useCopy();
</script>

{#if href}
  <div class="flex flex-col gap-2">
    <p id="pass-on-{id}" class="wrap-break-word">{m['household.pass-on']({ name })}</p>
    <Label for="policy-{id}">{m['household.policy-link']()}</Label>
    <Input id="policy-{id}" readonly value={href} aria-describedby="pass-on-{id}" />
    {#if clipboard.supported}
      <Button type="button" variant="outline" onclick={() => clipboard.copy(href)}>
        {m['household.copy']()}
      </Button>
    {/if}
    <p role="status" class="text-sm empty:hidden">
      {clipboard.copied === href ? m['household.copied']() : ''}
    </p>
  </div>
{/if}
