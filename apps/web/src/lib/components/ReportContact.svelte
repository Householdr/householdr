<script lang="ts">
  import { m } from '#lib/paraglide/messages.js';

  // Whom to ask: the instance's contact, or whoever runs it (ADR-0018 §8, clarifications).
  let { contact }: { contact: string | null } = $props();
</script>

{#if contact}
  <a
    href={contact}
    rel="external noreferrer"
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['contact.ask']()}
  </a>
{:else}
  <p>{m['contact.whoever-runs-it']()}</p>
{/if}
