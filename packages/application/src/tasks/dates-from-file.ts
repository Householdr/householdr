import { households, inHousehold } from '@householdr/db';
import { calendarFile, can, readCalendarFile, type CalendarFile } from '@householdr/domain';
import * as v from 'valibot';
import type { HouseholdContext } from '../households/membership';
import { editDays } from './edit-days';
import type { EditTaskResult } from './edit-task';
import { day, taskReference } from './task-fields';

/** Today for the household `context` works in, and its time zone. */
async function todayIn({ db, clock, householdId }: HouseholdContext) {
  const [household] = await inHousehold(db, householdId, (tx) =>
    tx.select({ timeZone: households.timeZone }).from(households),
  );
  if (!household) throw new Error('The household of a member is gone.');
  const { timeZone } = household;
  return { timeZone, today: clock.now().toZonedDateTimeISO(timeZone).toPlainDate() };
}

/**
 * The text of a file, whatever it is written in: as its first bytes say, or UTF-8, which the format
 * asks for, or what Windows used before if it can't be that.
 */
function textOf(bytes: Uint8Array): string {
  const [first, second] = bytes;
  if (first === 0xff && second === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (first === 0xfe && second === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/**
 * What a head can take from the calendar file `bytes` for a task: its titles, each with its dates
 * (ADR-0042 §1, §2; `readCalendarFile`). Nothing of it is kept or logged.
 */
export async function datesInFile(
  context: HouseholdContext,
  bytes: Uint8Array,
): Promise<CalendarFile | { ok: false; error: 'not-allowed' }> {
  if (!can(context.member, { action: 'household.tasks' })) {
    return { ok: false, error: 'not-allowed' };
  }
  if (bytes.length > calendarFile.bytes) return { ok: false, error: 'too-large' };
  return readCalendarFile(textOf(bytes), await todayIn(context));
}

/**
 * The titles of a calendar file with their dates as `YYYY-MM-DD`, as the page that shows them sends
 * them along: nothing of the file is kept meanwhile (ADR-0042 §1). So they come back as something
 * anyone may have written: their size is limited, and their dates are the use case's to check.
 */
const titledDates = v.pipe(
  v.string(),
  // Room for as many titles and dates as a file has entries.
  v.maxLength(calendarFile.bytes),
  v.parseJson(),
  v.array(
    v.object({
      name: v.pipe(v.string(), v.maxLength(calendarFile.title)),
      dates: v.pipe(
        v.array(v.pipe(v.string(), v.isoDate())),
        v.nonEmpty(),
        v.maxLength(calendarFile.entries),
      ),
    }),
  ),
  v.maxLength(calendarFile.entries),
);

export type TitledDay = v.InferOutput<typeof titledDates>[number];

/** The titles `sent` with a form, or undefined if they aren't as the page sends them. */
export function sentTitles(sent: unknown): TitledDay[] | undefined {
  const parsed = v.safeParse(titledDates, sent);
  return parsed.success ? parsed.output : undefined;
}

const sentDates = v.pipe(v.array(day), v.maxLength(calendarFile.entries));

/**
 * Puts a task on the dates a head took from a calendar file, from the version of the task they saw
 * (ADR-0042 §1): they replace its rules, extra dates and exception dates, and the rest of the task
 * stays as it is (`editDays`). The dates come back from the page, so they are checked as ones typed
 * by hand are. One that has passed since the file was read, or that two titles have, is no reason to
 * refuse the others.
 */
export async function setDatesFromFile(
  context: HouseholdContext,
  input: unknown,
): Promise<EditTaskResult> {
  if (!can(context.member, { action: 'household.tasks' })) {
    return { ok: false, error: 'not-allowed' };
  }
  const target = v.safeParse(taskReference, input);
  if (!target.success) return { ok: false, error: 'not-found' };
  const { taskId, version, dates, ownDates } = target.output;
  const sent = v.safeParse(sentDates, dates);
  if (!sent.success) return { ok: false, error: 'invalid', fields: ['extraDates'] };
  const { today } = await todayIn(context);
  const ahead = sent.output.filter((date) => Temporal.PlainDate.compare(date, today) >= 0);
  const extraDates = [...new Set(ahead.map(String))].toSorted();
  return editDays(context, {
    taskId,
    version,
    rules: [],
    extraDates,
    exceptionDates: [],
    ownDates,
  });
}
