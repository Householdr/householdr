<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import PassItOn from '#lib/components/PassItOn.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';

  interface Props {
    /** Whom the head just added, if anyone. */
    name: string | undefined;
    /** The instance's privacy policy, if its operator set one. */
    privacy: string | null;
    /** Whether the household is being set up, which this then leads back to. */
    setup: boolean;
    household: string;
  }
  /**
   * What a head does once they added someone: pass the privacy policy on, as they tell them and we
   * don't (ADR-0012 §9), and go on setting the household up (ADR-0007 §2).
   */
  let { name, privacy, setup, household }: Props = $props();
</script>

{#if name && (privacy || setup)}
  <Card>
    <PassItOn href={privacy} {name} />
    {#if setup}
      <Button
        href={resolve('/households/[household]/setup', { household })}
        data-sveltekit-reload
        class="wide-on-phone"
      >
        {m['setup.resume']()}
      </Button>
    {/if}
  </Card>
{/if}
