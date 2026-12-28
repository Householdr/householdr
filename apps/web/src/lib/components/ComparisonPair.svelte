<script lang="ts">
  import type { SubmitFunction } from '$app/forms';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { Attachment } from 'svelte/attachments';

  /**
   * The comparison game's question: which of two tasks is harder (ADR-0003 §3a). `question` marks its
   * heading, which takes the focus after an answer or a skip, by `autofocus` where the page loads
   * with it. `progress`, if any, says how far they are. With `keepsSkips`, the count of skips
   * carries on after an answer, so a pair just skipped is less likely to come straight back.
   */
  let {
    pair,
    skipped,
    answer,
    question,
    autofocus,
    progress,
    keepsSkips = false,
  }: {
    pair: readonly { id: string; name: string }[];
    skipped: number;
    answer: SubmitFunction;
    question: Attachment<HTMLElement>;
    autofocus: boolean;
    progress?: string;
    keepsSkips?: boolean;
  } = $props();

  // The page's own address when nothing was skipped, so an answer adds nothing to the history.
  const action = $derived(
    keepsSkips && skipped > 0 ? `?skipped=${String(skipped)}&/answer` : '?/answer',
  );
</script>

<form method="POST" {action} use:enhance={answer}>
  <fieldset class="flex min-w-0 flex-col gap-4">
    <legend class="mb-4">
      <!-- After an answer or a skip, the next question takes the focus: here when the page loads with
           it, as without JavaScript, and through the hook otherwise. -->
      <!-- svelte-ignore a11y_autofocus -->
      <h2
        id="question"
        tabindex="-1"
        {autofocus}
        aria-describedby={progress ? 'progress' : undefined}
        {@attach question}
        class="text-lg font-semibold"
      >
        {m['comparisons.question']()}
      </h2>
    </legend>
    {#if progress}
      <p id="progress" class="text-sm text-muted-foreground">{progress}</p>
    {/if}
    {#each pair as task (task.id)}
      <input type="hidden" name="tasks" value={task.id} />
    {/each}
    <!-- Both look the same, so neither answer is suggested, and the server put them in a random
         order (ADR-0003 §3a, clarification); side by side where they fit. -->
    <div class="@container">
      <div class="grid gap-3 @sm:grid-cols-2">
        {#each pair as task (task.id)}
          <Button
            type="submit"
            name="harder"
            value={task.id}
            variant="outline"
            class="min-h-20 px-4 py-4 text-lg wrap-break-word"
          >
            {task.name}
          </Button>
        {/each}
      </div>
    </div>
  </fieldset>
</form>
<!-- Skipping records nothing: it asks for the same page, one pair further on. -->
<form method="GET" class="flex justify-center">
  <input type="hidden" name="skipped" value={skipped + 1} />
  <Button type="submit" variant="ghost" class="underline underline-offset-4">
    {m['comparisons.skip']()}
  </Button>
</form>
