import { wholePoints } from '@householdr/domain';
import { exportOf, type ExportContext } from './export-account';

// The file about a child's managed account that a guardian asks the operator for (ADR-0012 §6,
// clarification): what §3 lets a guardian see, of the file the child can download once the account
// is their own. What isn't named here is left out, also what is added to that file later.

/**
 * What of `T` goes in: of an object the fields named, of a list the same of each entry. A moment goes
 * in as its day, unless it says `exact`, and points can go in as `whole points`.
 */
type Shown<T> = T extends readonly (infer Entry)[]
  ? Shown<Entry>
  : T extends null
    ? never
    : T extends Date
      ? 'day' | 'exact'
      : T extends object
        ? { [Field in keyof T]?: Shown<T[Field]> }
        : T extends number
          ? true | 'whole points'
          : true;

type AccountExport = NonNullable<Awaited<ReturnType<typeof exportOf>>>;

const device = { browser: true, system: true } as const;
/** Someone as the household shows them, and the child as `me`. */
const person = { me: true, name: true, member: true, formerMember: true } as const;
const days = { firstDay: true, lastDay: true } as const;

const shown: Shown<AccountExport> = {
  madeAt: true,
  account: { name: true, managed: true, birthDate: true, createdAt: 'day' },
  // Without where from, or when a device was last used, as on the guardians' page (ADR-0018 §3).
  signIn: { passkeys: { ...device, addedAt: 'day' } },
  sessions: { ...device, startedAt: 'day', approvedOnOtherDevice: true },
  signIns: { ...device, at: 'day' },
  deviceApprovals: { ...device, at: 'day', approvedBy: true },
  households: {
    name: true,
    // Who agreed for the child there (ADR-0012 §6, clarification).
    consentsForMe: {
      givenOn: true,
      givenBy: { ...person, otherGuardian: true },
      text: true,
      language: true,
    },
    memberships: {
      name: true,
      role: true,
      birthDate: true,
      joinedOn: true,
      leftOn: true,
      share: {
        percent: true,
        changes: { fromWeek: true, percent: true },
        temporary: { ...days, percent: true },
      },
      patterns: {
        ...days,
        kind: true,
        days: true,
        start: true,
        toDay: true,
        fromTime: true,
        toTime: true,
      },
      absences: days,
      unavailable: { firstDay: 'day', lastDay: 'day' },
      // Without the points, which tell how hard the child finds a task (ADR-0003 §5).
      assignments: {
        week: true,
        plan: true,
        task: true,
        date: true,
        from: 'exact',
        until: 'exact',
        reason: true,
      },
      completions: {
        task: true,
        date: true,
        at: 'day',
        loggedBy: person,
        doneBy: person,
        waitsForApproval: true,
      },
      // The changes of the balance, as every member sees them (ADR-0002 §6, clarification).
      ledger: {
        kind: true,
        week: true,
        points: 'whole points',
        postedAt: 'day',
        by: person,
        reason: true,
      },
      activity: {
        action: true,
        at: 'day',
        by: person,
        member: person,
        task: true,
        setBeforeStart: { what: true, for: person },
      },
    },
  },
};

/** Of `value`, what `spec` names. */
function keep(value: unknown, spec: unknown): unknown {
  if (value === null || spec === true || spec === 'exact') return value;
  if (Array.isArray(value)) return value.map((entry) => keep(entry, spec));
  if (spec === 'whole points') return wholePoints(value as number);
  if (spec === 'day') return value instanceof Date ? value.toISOString().slice(0, 10) : value;
  const from = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(spec as object)
      .filter(([field]) => field in from)
      .map(([field, of]) => [field, keep(from[field], of)]),
  );
}

/**
 * The file about managed account `account` for `guardian`, who guards it, or null if it is gone: only
 * of the households that guardian is a member of now (ADR-0018 §6), and with the day of what the
 * child did, never the time.
 */
export async function guardianExport(context: ExportContext, account: string, guardian: string) {
  const file = await exportOf(context, account, guardian);
  return file && (keep(file, shown) as object);
}
