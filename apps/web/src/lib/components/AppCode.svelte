<script lang="ts">
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { m } from '#lib/paraglide/messages.js';

  /** The field for the first code of an app just set up, and why it wasn't taken, if it wasn't. */
  let { problem }: { problem: string | undefined } = $props();
</script>

<div class="flex flex-col gap-2">
  <Label for="setup-code">{m['security.setup-code']()}</Label>
  <Input
    id="setup-code"
    name="code"
    autocomplete="one-time-code"
    inputmode="numeric"
    required
    aria-invalid={problem ? true : undefined}
    aria-describedby={problem ? 'setup-code-hint setup-code-problem' : 'setup-code-hint'}
  />
  <p id="setup-code-hint" class="text-sm text-muted-foreground">
    {m['security.setup-code-hint']()}
  </p>
  <FieldProblem id="setup-code-problem" {problem} />
</div>
