<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { FinishableStep } from '@householdr/domain';

  /**
   * Finishes or skips a step of setting up `household`, and goes on (ADR-0007 §2). `beside` another
   * main button, such as Add, it is only outlined, as a page has one (ADR-0049 §1).
   */
  let {
    step,
    household,
    beside = false,
  }: { step: FinishableStep; household: string; beside?: boolean } = $props();
</script>

<!-- An endpoint answers it by leading to the next step's page. -->
<form method="POST" action={resolve('/households/[household]/setup', { household })}>
  <Button
    type="submit"
    name="step"
    value={step}
    variant={beside ? 'outline' : 'default'}
    class="w-full"
  >
    {m['setup.continue']()}
  </Button>
</form>
