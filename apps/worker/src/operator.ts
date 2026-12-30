// The operator's commands (ADR-0018 §2, §8, clarifications; ADR-0017 §11), run by hand in the
// worker's container: docs/self-hosting.md says how. They print ids and counts, never a name or an
// address (SEC-3), but for `data`, whose file is for the person themselves (ADR-0012 §6).
import { parseArgs, promisify } from 'node:util';
import { systemClock } from '@householdr/adapters';
import {
  closePausedHousehold,
  connect,
  defaultFlags,
  deleteProfileByOperator,
  inviteHeadAgain,
  jobQueue,
  leaveOutOfFigures,
  operatorFigures,
  type AgeAsked,
  type Clock,
  type Database,
  type Flags,
  type JobQueue,
} from '@householdr/application';
import {
  decideTakeOver,
  deleteByOperator,
  exportByOperator,
  leaveForSuspended,
  liftSuspension,
  openChecks,
  signOutEveryone,
  suspendAccount,
} from '@householdr/auth';
import { figureLines } from './figures';
import { templateNames } from './template-names';

const usage = `Usage:
  suspend <account> --reason <taken-over|lost-access|misuse> --case <number> [--confirm]
  lift <account>
  invite-head <account of its suspended head> --household <id>
  close --household <id> [--confirm]
  leave <suspended account> --household <id> [--show-name] [--confirm]
  delete <suspended or child's managed account> [--show-name] [--confirm]
  data <suspended account>
  data <child's managed account> --guardian <id of the account of the guardian who asks>
  delete-profile --household <id> --member <id> [--confirm]
  take-over
  take-over <account> --decision yes --address <the one the child named> --case <number> [--confirm]
  take-over <account> --decision no --case <number> [--confirm]
  sign-out-everyone [--confirm]
  figures
  figures-out --household <id> [--confirm]
  figures-in --household <id> [--confirm]
<account> is --account <id> or --email <address>, one of the two.
Without --confirm, suspend, close, leave, delete, delete-profile, take-over, sign-out-everyone,
figures-out and figures-in only show what they would do. take-over alone shows what waits for you to
check with a child. figures is over all households, for the last finished month. It needs FIGURES_SINCE,
the day the privacy text about it takes effect, and only reports on months that began after it.`;

/** What a command prints, and whether it did what was asked. */
interface Answer {
  ok: boolean;
  lines: string[];
}

const refused = (...lines: string[]): Answer => ({ ok: false, lines });

/**
 * What the commands need: `origin` is the app's own address, for the links they make, and `queue` tells
 * the members of a household that closes (ADR-0035).
 */
interface OperatorContext {
  db: Database;
  clock: Clock;
  origin: string;
  queue: JobQueue;
  /** The day the privacy text about the figures takes effect, as the operator set it (ADR-0052 §5). */
  figuresSince?: string | undefined;
  /** The flags' defaults, as this program doesn't wait for a flag server; a test's own instead. */
  flags?: Flags;
}

/** Runs the command in `args`, as typed after the program's name. */
export async function operate(context: OperatorContext, args: string[]): Promise<Answer> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        account: { type: 'string' },
        email: { type: 'string' },
        reason: { type: 'string' },
        case: { type: 'string' },
        household: { type: 'string' },
        guardian: { type: 'string' },
        member: { type: 'string' },
        decision: { type: 'string' },
        address: { type: 'string' },
        'show-name': { type: 'boolean', default: false },
        confirm: { type: 'boolean', default: false },
      },
    });
  } catch {
    return refused(usage);
  }
  const { positionals, values } = parsed;
  const [command, ...more] = positionals;
  if (more.length > 0) return refused(usage);
  if (command === 'take-over') return takeOver(context, values);
  if (values.decision !== undefined || values.address !== undefined) return refused(usage);
  if (values.account !== undefined && values.email !== undefined) return refused(usage);
  if (command === 'suspend') return suspend(context, values);
  if (command === 'lift') {
    const result = await liftSuspension(context, values);
    return result.ok
      ? { ok: true, lines: [`Lifted: account ${result.accountId}`] }
      : refused(`Refused: ${result.error}`);
  }
  if (command === 'invite-head') {
    const result = await inviteHeadAgain(context, values);
    if (!result.ok) return refused(`Refused: ${result.error}`);
    return {
      ok: true,
      lines: [
        `Link, once, until ${result.expiresAt.toString({ smallestUnit: 'minute' })}:`,
        `${context.origin}/invitations/${result.token}`,
      ],
    };
  }
  if (command === 'close') return close(context, values);
  if (command === 'delete-profile') return deleteProfile(context, values);
  if (command === 'leave' || command === 'delete') return end(context, command, values);
  if (command === 'figures') return figures(context, values);
  if (command === 'figures-out' || command === 'figures-in') return count(context, command, values);
  if (command === 'sign-out-everyone') return signOutAll(context, values);
  if (command === 'data') {
    const result = await exportByOperator(
      // In English, as this program doesn't wait for a flag server.
      { ...context, templateName: templateNames(defaultFlags) },
      values,
    );
    return result.ok
      ? { ok: true, lines: [JSON.stringify(result.data, null, 2)] }
      : refused(`Refused: ${result.error}`);
  }
  return refused(usage);
}

/**
 * The figures over all households (ADR-0052 §3). It takes no option, so that nobody can ask for two
 * reports that differ by one household (§4).
 */
async function figures(
  context: OperatorContext,
  { confirm, 'show-name': showName, ...named }: { confirm: boolean; 'show-name': boolean },
): Promise<Answer> {
  if (confirm || showName || Object.values(named).some((value) => value !== undefined)) {
    return refused(usage);
  }
  const { figuresSince: since, flags = defaultFlags } = context;
  const result = await operatorFigures({ ...context, flags }, { since });
  if (result.ok) return { ok: true, lines: figureLines(result) };
  return refused(
    result.error === 'failed'
      ? `Failed: a household couldn’t be read (${result.kind}), so there is no report.`
      : `Refused: ${result.error}`,
  );
}

/** Leaves a household out of the figures, or counts it again, as someone in it objects (ADR-0052 §5). */
async function count(
  context: OperatorContext,
  command: 'figures-out' | 'figures-in',
  {
    household,
    confirm,
    'show-name': showName,
    ...unused
  }: { household?: string; confirm: boolean; 'show-name': boolean },
): Promise<Answer> {
  if (showName || Object.values(unused).some((value) => value !== undefined)) return refused(usage);
  const out = command === 'figures-out';
  const result = await leaveOutOfFigures(context, { household, out }, { preview: !confirm });
  if (!result.ok) return refused(`Refused: ${result.error}`);
  if (!result.changes) {
    return { ok: true, lines: [out ? 'It was left out already.' : 'You hadn’t left it out.'] };
  }
  const does = out ? 'left out from the next report on' : 'counted from the next full month';
  return {
    ok: true,
    lines: [
      `${confirm ? 'Done' : 'Would be'}: household ${String(household)}, ${does}`,
      ...(confirm ? [] : ['Nothing has changed. Add --confirm to do it.']),
    ],
  };
}

async function close(
  context: OperatorContext,
  { household, confirm }: { household?: string; confirm: boolean },
): Promise<Answer> {
  const result = await closePausedHousehold(context, { household }, { preview: !confirm });
  if (!result.ok) return refused(`Refused: ${result.error}`);
  return {
    ok: true,
    lines: [
      `${result.closed ? 'Closed, and its 14 days stand still since' : 'Paused since'} ${result.since.toString({ smallestUnit: 'minute' })}`,
      confirm
        ? 'Closed. It is deleted in 14 days.'
        : `Nothing has changed. Add --confirm to close it${result.closed ? ' for good' : ''}: it is deleted 14 days later.`,
    ],
  };
}

/**
 * What waits for a check with a child who takes their account over, in ids and dates, or the decision
 * on one (ADR-0043 §3). It never prints the new address.
 */
async function takeOver(
  context: OperatorContext,
  values: Record<string, string | boolean | undefined> & { confirm: boolean },
): Promise<Answer> {
  const { account, email, decision, address, case: caseNumber, confirm, ...unused } = values;
  if (Object.values(unused).some(Boolean)) return refused(usage);
  if (decision === undefined) {
    if (confirm || [account, email, address, caseNumber].some((value) => value !== undefined)) {
      return refused(usage);
    }
    const open = await openChecks(context);
    return {
      ok: true,
      lines: [
        `Reported, and not done yet: ${String(open.length)}`,
        ...open.flatMap(({ account: child, reported, day, until, ages }) => {
          const now = until ? `decide before ${minute(until)}` : 'yes was given';
          return [
            `- account ${child}: reported ${minute(reported)}, 7 days over on ${day}, ${now}`,
            ...tooYoung(ages),
          ];
        }),
      ],
    };
  }
  const result = await decideTakeOver(
    context,
    { account, email, decision, address, caseNumber },
    { preview: !confirm },
  );
  if (!result.ok) {
    return refused(`Refused: ${result.error}`, ...(result.error === 'invalid' ? [usage] : []));
  }
  const outcomes = {
    'goes-ahead': `it becomes the child's own on ${result.day}`,
    done: "it is the child's own now",
    ended: 'it ended, and the account stays as it was',
    deleted: 'which was deleted just now, so there is nothing left to do',
  };
  return {
    ok: true,
    lines: [
      `${confirm ? 'Decided' : 'Would decide'}: account ${result.accountId}, ${outcomes[result.outcome]}`,
      ...tooYoung(result.ages),
      ...(confirm ? [] : ['Nothing has changed. Add --confirm to do it.']),
    ],
  };
}

/** Why it waits, or also waits, when a household's country asks a higher age (ADR-0043 §5). */
const tooYoung = (ages: AgeAsked[]) =>
  ages.length === 0
    ? []
    : [
        '  Younger than the consent age in the country of a household of theirs:',
        ...ages.map(
          ({ household, age, reached }) =>
            `  - household ${household}: from ${String(age)}, ${reached ? 'old enough' : 'the child is younger'}`,
        ),
      ];

const minute = (instant: Temporal.Instant) => instant.toString({ smallestUnit: 'minute' });

/** Deletes the profile of someone who has no account and objects to it (ADR-0012 §6). */
async function deleteProfile(
  context: OperatorContext,
  { household, member, confirm }: { household?: string; member?: string; confirm: boolean },
): Promise<Answer> {
  const result = await deleteProfileByOperator(
    context,
    { household, member },
    { preview: !confirm },
  );
  if (!result.ok) return refused(`Refused: ${result.error}`);
  const { former, hadAccount, consents, guardians } = result;
  return {
    ok: true,
    lines: [
      `${confirm ? 'Deleted' : 'Would delete'}: profile ${String(member)}`,
      `- ${String(household)}: ${former ? 'former' : 'current'} member${hadAccount ? ', had an account before' : ''}`,
      ...(consents > 0 ? [`Consent records kept: ${String(consents)}`] : []),
      ...(guardians.length > 0 ? [`Guardians with a say: ${guardians.join(' ')}`] : []),
      ...(confirm ? [] : ['Nothing has changed. Add --confirm to do it.']),
    ],
  };
}

/** Signs everyone out (ADR-0017 §11), so it refuses whatever names one account or household. */
async function signOutAll(
  context: OperatorContext,
  { confirm, 'show-name': showName, ...named }: { confirm: boolean; 'show-name': boolean },
): Promise<Answer> {
  if (showName || Object.values(named).some((value) => value !== undefined)) return refused(usage);
  const { sessions, deviceRequests, calendarAddresses, accessKeys } = await signOutEveryone(
    context,
    {
      preview: !confirm,
    },
  );
  return {
    ok: true,
    lines: [
      `${confirm ? 'Signed out' : 'Would sign out'}: everyone`,
      `Sessions: ${String(sessions)}, requests to sign in a new device: ${String(deviceRequests)}`,
      `Calendar addresses: ${String(calendarAddresses)}, access keys: ${String(accessKeys)}`,
      ...(confirm ? [] : ['Nothing has changed. Add --confirm to do it.']),
    ],
  };
}

async function suspend(
  context: OperatorContext,
  values: { account?: string; email?: string; reason?: string; case?: string; confirm: boolean },
): Promise<Answer> {
  const { account, email, reason, case: caseNumber, confirm } = values;
  const result = await suspendAccount(
    context,
    { account, email, reason, caseNumber },
    { preview: !confirm },
  );
  if (!result.ok) return refused(`Refused: ${result.error}`, usage);
  const { accountId, effects, onlyGuardianOf } = result;
  const paused = effects.filter((effect) => effect.paused).length;
  return {
    ok: true,
    lines: [
      `${confirm ? 'Suspended' : 'Would suspend'}: account ${accountId}`,
      `Households: ${String(effects.length)}, paused: ${String(paused)}`,
      ...effects.map(({ household, ...effect }) =>
        [
          `- ${household}:`,
          effect.paused ? 'paused' : 'goes on',
          ...(effect.newHead ? [`new head ${effect.newHead}`] : []),
          ...(effect.onlyGuardianOf.length > 0
            ? [`only guardian of ${effect.onlyGuardianOf.join(' ')}`]
            : []),
        ].join(' '),
      ),
      ...(onlyGuardianOf.length > 0
        ? [`Only guardian of the accounts ${onlyGuardianOf.join(' ')}`]
        : []),
      ...(confirm ? [] : ['Nothing has changed. Add --confirm to do it.']),
    ],
  };
}

/**
 * Leaves a household for a suspended account, or deletes the account, or a child's managed one
 * (ADR-0018 §2, clarification, ADR-0033).
 */
async function end(
  context: OperatorContext,
  command: 'leave' | 'delete',
  values: {
    account?: string;
    email?: string;
    household?: string;
    reason?: string;
    case?: string;
    guardian?: string;
    member?: string;
    'show-name': boolean;
    confirm: boolean;
  },
): Promise<Answer> {
  const { confirm, household: from, reason, case: caseNumber, guardian, member } = values;
  // Neither can be undone, so an option that would change nothing is refused, not ignored.
  const unused = [reason, caseNumber, guardian, member, ...(command === 'delete' ? [from] : [])];
  if (unused.some((value) => value !== undefined)) return refused(usage);
  const shownAs = values['show-name'] ? 'name' : 'former member';
  const does = command === 'leave' ? leaveForSuspended : deleteByOperator;
  const result = await does(context, values, { shownAs, preview: !confirm });
  if (!result.ok) return refused(`Refused: ${result.error}`);
  const [done, would] = command === 'leave' ? ['Left', 'Would leave'] : ['Deleted', 'Would delete'];
  return {
    ok: true,
    lines: [
      `${confirm ? done : would}: account ${result.accountId}`,
      ...result.households.map(({ household, closes, newHead }) =>
        [
          `- ${household}: ${closes ? 'closes' : 'goes on'}`,
          ...(newHead ? [`new head ${newHead}`] : []),
        ].join(' '),
      ),
      ...(result.unguarded
        ? [`Children’s profiles and accounts left without a guardian: ${String(result.unguarded)}`]
        : []),
      ...(!confirm && result.guardians?.length
        ? [`Guardians who have to agree: ${result.guardians.join(' ')}`]
        : []),
      ...(confirm ? [] : ['Nothing has changed. Add --confirm to do it.']),
    ],
  };
}

/** The program: connects as the worker does, runs one command, prints its answer and says how it went. */
async function main(args: string[], env: Record<string, string | undefined>) {
  const url = env.DATABASE_URL;
  const origin = env.ORIGIN;
  if (!url || !origin) throw new Error('Set DATABASE_URL and ORIGIN (.env.example).');
  const { db, close } = await connect(url, () => undefined);
  const queue = jobQueue(db, { onError: () => undefined });
  try {
    await queue.start();
    const answer = await operate(
      { db, clock: systemClock, origin, queue, figuresSince: env.FIGURES_SINCE },
      args,
    );
    // A refusal apart, so that it never ends up in the file `data` is sent to.
    const output = answer.ok ? process.stdout : process.stderr;
    // Fails when it can't be written, so that part of a file never passes for all of it.
    await promisify<string>(output.write.bind(output))(`${answer.lines.join('\n')}\n`);
    return answer.ok;
  } finally {
    await queue.stop({ graceful: false });
    await close();
  }
}

if (import.meta.main) process.exit((await main(process.argv.slice(2), process.env)) ? 0 : 1);
