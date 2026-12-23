// The operator's commands (ADR-0018 §8, clarifications), run by hand in the worker's container:
// docs/self-hosting.md says how. They print ids and counts, never a name or an address (SEC-3).
import { setTimeout } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { flagSource, systemClock } from '@householdr/adapters';
import {
  closePausedHousehold,
  connect,
  inviteHeadAgain,
  type Clock,
  type Database,
  type Flags,
} from '@householdr/application';
import { liftSuspension, suspendAccount } from '@householdr/auth';

const usage = `Usage:
  suspend --email <address> --reason <taken-over|lost-access|misuse> --case <number> [--confirm]
  lift --email <address>
  invite-head --household <id> --email <address of its suspended account>
  close --household <id> [--confirm]
Without --confirm, suspend and close only show what they would do.`;

/** What a command prints, and whether it did what was asked. */
interface Answer {
  ok: boolean;
  lines: string[];
}

const refused = (...lines: string[]): Answer => ({ ok: false, lines });

/** What the commands need: `origin` is the app's own address, for the links they make. */
interface OperatorContext {
  db: Database;
  clock: Clock;
  flags: Flags;
  origin: string;
}

/** Runs the command in `args`, as typed after the program's name. */
export async function operate(context: OperatorContext, args: string[]): Promise<Answer> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        email: { type: 'string' },
        reason: { type: 'string' },
        case: { type: 'string' },
        household: { type: 'string' },
        confirm: { type: 'boolean', default: false },
      },
    });
  } catch {
    return refused(usage);
  }
  const { positionals, values } = parsed;
  const [command, ...more] = positionals;
  if (more.length > 0) return refused(usage);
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
  return refused(usage);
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
      `Paused since ${result.since.toString({ smallestUnit: 'minute' })}`,
      confirm
        ? 'Closed. It is deleted in 14 days.'
        : 'Nothing has changed. Add --confirm to close it: it is deleted 14 days later.',
    ],
  };
}

async function suspend(
  context: OperatorContext,
  values: { email?: string; reason?: string; case?: string; confirm: boolean },
): Promise<Answer> {
  // Lifting has no flag: what is suspended can always be undone (CODE-20).
  if (!context.flags.isOn('account-suspension')) return refused('Refused: not released');
  const { email, reason, case: caseNumber, confirm } = values;
  const result = await suspendAccount(
    context,
    { email, reason, caseNumber },
    { preview: !confirm },
  );
  if (!result.ok) return refused(`Refused: ${result.error}`, usage);
  const { accountId, effects } = result;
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
      ...(confirm ? [] : ['Nothing has changed. Add --confirm to do it.']),
    ],
  };
}

/** The program: connects as the worker does, runs one command, prints its answer and says how it went. */
async function main(args: string[], env: Record<string, string | undefined>) {
  const url = env.DATABASE_URL;
  const origin = env.ORIGIN;
  if (!url || !origin) throw new Error('Set DATABASE_URL and ORIGIN (.env.example).');
  const flags = flagSource(env);
  // Flags from Flipt arrive a moment after it starts (ADR-0015 §4).
  for (let tries = 0; env.FLIPT_URL && tries < 50; tries++) {
    if (flags.isOn('account-suspension')) break;
    await setTimeout(100);
  }
  const { db, close } = await connect(url, () => undefined);
  try {
    const answer = await operate({ db, clock: systemClock, flags, origin }, args);
    process.stdout.write(`${answer.lines.join('\n')}\n`);
    return answer.ok;
  } finally {
    await close();
  }
}

// Exits by itself: the connection to Flipt would keep it running.
if (import.meta.main) process.exit((await main(process.argv.slice(2), process.env)) ? 0 : 1);
