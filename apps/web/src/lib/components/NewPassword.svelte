<script lang="ts">
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * The field for a new password, with its one rule and why it wasn't taken, if it wasn't (ADR-0010
   * §2). `email` is what password managers save it under, where the page has no field for it (UI-14).
   */
  let {
    id,
    label,
    problem,
    email,
    ref = $bindable(null),
  }: {
    id: string;
    label: string;
    problem: string | undefined;
    email?: string | null;
    ref?: HTMLElement | null;
  } = $props();
</script>

{#if email !== undefined}
  <!-- Never shown or focused. -->
  <input hidden type="email" autocomplete="username" value={email} />
{/if}
<div class="flex flex-col gap-2">
  <Label for={id}>{label}</Label>
  <Input
    {id}
    bind:ref
    name="password"
    type="password"
    autocomplete="new-password"
    required
    minlength={12}
    maxlength={128}
    aria-invalid={problem ? true : undefined}
    aria-describedby={problem ? `${id}-hint ${id}-problem` : `${id}-hint`}
  />
  <p id="{id}-hint" class="text-sm text-muted-foreground">{m['reset.hint']()}</p>
  <FieldProblem id="{id}-problem" {problem} />
</div>
