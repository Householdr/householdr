<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { FinishableStep } from '@householdr/domain';

  /** Finishes or skips a step of setting up `household`, and goes on (ADR-0007 §2). */
  let { step, household }: { step: FinishableStep; household: string } = $props();
</script>

<!-- An endpoint answers it by leading to the next step's page. -->
<form method="POST" action={resolve('/households/[household]/setup', { household })}>
  <Button type="submit" name="step" value={step} class="w-full">{m['setup.continue']()}</Button>
</form>
