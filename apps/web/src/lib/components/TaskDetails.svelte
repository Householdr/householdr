<script lang="ts">
  import { factorText, listOf, minutesText, nearDays } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import {
    duenessWords,
    howOften,
    howOftenBriefly,
    onMissWords,
    windowWords,
  } from '#lib/task-words.js';
  import type { ScheduleData } from '#lib/task-schedule.js';
  import type { Repeat } from '@householdr/application';
  import type { Dueness, Interval, PlanTask } from '@householdr/domain';

  /**
   * A task in words (ADR-0004 §3, §8): how often, how long and what happens if it isn't done;
   * `full`, with its name and its first time too, as its form has them. A "since last done" task
   * says how due it is (ADR-0049 §4). `rest` leaves out what its row in the list says already.
   */
  let {
    task,
    full = false,
    rest = false,
    first = full,
    alone,
    locale,
  }: {
    task: {
      name: string;
      duration: number;
      /** How hard it is for the household, where a head can say so (ADR-0003 §3c). */
      burden?: number | undefined;
      frequency: Repeat;
      every?: Interval | undefined;
      /** On an advanced schedule: its rules and dates, its days as `YYYY-MM-DD`. */
      schedule?: ScheduleData | undefined;
      /** The names of the other tasks on its schedule, if it shares one (ADR-0004 §1). */
      sharedWith?: string[] | undefined;
      /** The name of the task the same member does next (ADR-0001 §7). */
      linkedTo?: string | undefined;
      dueness?: Dueness | undefined;
      /** `YYYY-MM-DD`. */
      start?: string | undefined;
      onMiss: PlanTask['onMiss'];
      /** At set times: the window around each date, its times as `HH:MM`. */
      window?:
        | { from: { dayOffset: number; time: string }; to: { dayOffset: number; time: string } }
        | undefined;
    };
    full?: boolean;
    rest?: boolean;
    /** Whether to say its first time, which its next ones follow from. */
    first?: boolean;
    /** Whether it is of a household of one, so not who does it nor how hard it is (ADR-0036 §2). */
    alone: boolean;
    /** The locale values are written in: the page's language, the account's conventions (ADR-0008 §6). */
    locale: string;
  } = $props();
</script>

<dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
  {#if full}
    <dt class="text-muted-foreground">{m['tasks.name']()}</dt>
    <dd class="wrap-break-word">{task.name}</dd>
  {/if}
  <!-- The row doesn't say that it is counted from when it was last done. -->
  {#if !rest || howOften(task, locale) !== howOftenBriefly(task, locale)}
    <dt class="text-muted-foreground">{m['tasks.how-often']()}</dt>
    <dd>{howOften(task, locale)}</dd>
  {/if}
  {#if task.sharedWith && task.sharedWith.length > 0}
    <dt class="text-muted-foreground">{m['tasks.shared-with']()}</dt>
    <dd class="wrap-break-word">{listOf(task.sharedWith, locale)}</dd>
  {/if}
  {#if !alone && typeof task.linkedTo === 'string'}
    <dt class="text-muted-foreground">{m['tasks.linked-to']()}</dt>
    <dd class="wrap-break-word">{task.linkedTo}</dd>
  {/if}
  {#if !rest && task.dueness}
    <dt class="text-muted-foreground">{m['tasks.how-due']()}</dt>
    <dd>{duenessWords(task.dueness)}</dd>
  {/if}
  {#if task.window}
    <dt class="text-muted-foreground">{m['tasks.window']()}</dt>
    <dd>{windowWords(task.window)}</dd>
  {/if}
  {#if !rest}
    <dt class="text-muted-foreground">{m['tasks.how-long']()}</dt>
    <dd>{minutesText(task.duration, locale)}</dd>
  {/if}
  {#if full && !alone && task.burden !== undefined}
    <dt class="text-muted-foreground">{m['tasks.burden']()}</dt>
    <dd>{factorText(task.burden, locale)}</dd>
  {/if}
  {#if first && task.start}
    <dt class="text-muted-foreground">{m['tasks.start']()}</dt>
    <dd><time datetime={task.start}>{nearDays({ first: task.start }, locale)}</time></dd>
  {/if}
  <dt class="text-muted-foreground">{m['tasks.if-not-done']()}</dt>
  <dd>{onMissWords[task.onMiss]()}</dd>
</dl>
