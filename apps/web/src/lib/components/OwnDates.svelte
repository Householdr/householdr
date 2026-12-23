<script lang="ts">
  import { listOf } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * For a task that `sharesWith` others the dates of one schedule: new dates change theirs too,
   * unless it is given dates of its own (ADR-0004 §1, clarification). Hidden and disabled while it
   * doesn't `apply`.
   */
  let {
    sharesWith,
    checked,
    apply = true,
    locale,
  }: {
    /** The names of the other tasks on its schedule. */
    sharesWith: readonly string[];
    checked: boolean;
    apply?: boolean;
    locale: string;
  } = $props();
</script>

<div class="flex flex-col gap-1" hidden={!apply}>
  <p class="text-sm wrap-break-word">
    {m['tasks.shared-note']({ tasks: listOf(sharesWith, locale) })}
  </p>
  <label class="flex min-h-11 items-center gap-3">
    <input
      type="checkbox"
      name="ownDates"
      {checked}
      disabled={!apply}
      class="size-5 shrink-0 accent-primary"
    />
    {m['tasks.own-dates']()}
  </label>
</div>
