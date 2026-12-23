import {
  accountEmails,
  accounts,
  countAllowed,
  dataExportBuildTime,
  dataExports,
  queueJob,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { canForAccount } from '@householdr/domain';
import {
  TransactionRollbackError,
  and,
  eq,
  gt,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import type { AccountContext } from '../notifications/preferences';
import type { Clock } from '../ports';
import { recoveryWait, type RecoveryWaits } from './recovery-wait';
import { accountExport, type ExportContext } from './export-account';

// Download my data (ADR-0012 §6, clarification): the account asks for it, the worker builds it, and
// the account downloads it while signed in, for 24 hours (§5).

/** What an account's own export needs. */
interface OwnExportContext extends AccountContext {
  clock: Clock;
}

/** What asking for one or downloading it needs besides (ADR-0010 §6, clarification). */
interface RecentContext extends OwnExportContext {
  /** Whether the account signed in, or confirmed it is them, in the last 10 minutes. */
  recentSignIn: boolean;
}

/** What asking for one needs besides: the queue, and the keys the counts are kept under. */
interface AskingContext extends RecentContext {
  queue: JobQueue;
  counterKey: (kind: 'data-exports:hour' | 'data-exports:day', account: string) => string;
}

/** How long an export is kept (ADR-0012 §5). */
const kept = Temporal.Duration.from({ hours: 24 });

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);

/**
 * Whether the signed-in account may download the data: its own, and only its own (ADR-0018 §2). No
 * use case here takes another account, so a guardian gets nothing of a child's (ADR-0012 §3). Once
 * managed accounts exist, this reads whether the account is one, and the file must leave out its
 * generated address, which is never shown (ADR-0010 §7, clarification).
 */
const mayExport = ({ account }: AccountContext) =>
  canForAccount({ account, twoFactor: false }, 'account.export', {
    id: account,
    managed: false,
    guardians: [],
  });

/** The account's export that hasn't expired, if it has one. */
const current = ({ account, clock }: OwnExportContext) =>
  and(eq(dataExports.accountId, account), gt(dataExports.expiresAt, asDate(clock.now())));

/** Where the account's export stands: a new one can be asked for with none, or once downloaded. */
type DataExportState = 'none' | 'preparing' | 'ready' | 'downloaded';

async function stateOf(context: OwnExportContext): Promise<DataExportState> {
  const [row] = await context.db
    .select({
      building: sql<boolean>`${dataExports.file} is null`,
      downloaded: dataExports.downloaded,
    })
    .from(dataExports)
    .where(current(context));
  if (!row) return 'none';
  if (row.building) return 'preparing';
  return row.downloaded ? 'downloaded' : 'ready';
}

type DataExportResult =
  /** With whether to confirm it is them before asking for one or downloading it (ADR-0010 §6). */
  { ok: true; state: DataExportState; confirm: boolean } | { ok: false; error: 'not-allowed' };

/** Where the account's own export stands, for its page (ADR-0012 §6). */
export async function dataExportOf(context: RecentContext): Promise<DataExportResult> {
  if (!mayExport(context)) return { ok: false, error: 'not-allowed' };
  return { ok: true, state: await stateOf(context), confirm: !context.recentSignIn };
}

type AskDataExportResult =
  | { ok: true }
  | { ok: false; error: 'not-allowed' }
  /** The sign-in isn't recent: they confirm it is them first (ADR-0010 §6, clarification). */
  | { ok: false; error: 'not-recent' }
  | RecoveryWaits
  /** There is one already, being built or not downloaded yet. */
  | { ok: false; error: 'waiting' }
  /** The account asked too often: try again later (ADR-0017 §5). */
  | { ok: false; error: 'later' };

/**
 * Asks for the account's export, which the worker builds (ADR-0012 §6, clarification). There is one
 * at a time: a new one replaces the last once that was downloaded or has expired, and of two asked
 * for at once only one goes through. Each sends an e-mail, so an account asks at most 3 times an
 * hour and 12 a day, apart from the e-mails anyone can send to its address (SEC-9, ADR-0017 §5). It
 * needs a recent sign-in (ADR-0010 §6, clarification).
 */
export async function askDataExport(context: AskingContext): Promise<AskDataExportResult> {
  if (!mayExport(context)) return { ok: false, error: 'not-allowed' };
  const until = await recoveryWait(context, context.account);
  if (until) return { ok: false, error: 'recovery-wait', until };
  if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
  const { db, account, queue, counterKey } = context;
  const state = await stateOf(context);
  // Before counting, so asking for one that is there already uses nothing up.
  if (state === 'preparing' || state === 'ready') return { ok: false, error: 'waiting' };
  const now = context.clock.now();
  const asking = db.transaction(async (tx) => {
    const allowances = [
      { key: counterKey('data-exports:hour', account), max: 3, window: { hours: 1 } },
      { key: counterKey('data-exports:day', account), max: 12, window: { hours: 24 } },
    ].map((limit) => ({ ...limit, window: Temporal.Duration.from(limit.window) }));
    const fresh = {
      id: crypto.randomUUID(),
      file: null,
      downloaded: false,
      // So it can be asked for again, should the worker stop without giving it up.
      expiresAt: asDate(now.add(dataExportBuildTime)),
    };
    const [asked] = await tx
      .insert(dataExports)
      .values({ accountId: account, ...fresh })
      .onConflictDoUpdate({
        target: dataExports.accountId,
        set: fresh,
        setWhere: or(dataExports.downloaded, lte(dataExports.expiresAt, asDate(now))),
      })
      .returning({ id: dataExports.id });
    if (!asked) return { ok: false, error: 'waiting' } as const;
    // Counted only once it goes through; past the limit, the last one stays as it was.
    if (!(await countAllowed(tx, allowances, now))) tx.rollback();
    await queueJob(queue, tx, 'data-export', { id: asked.id });
    return { ok: true } as const;
  });
  return asking.catch((error: unknown) => {
    if (error instanceof TransactionRollbackError) return { ok: false, error: 'later' };
    throw error;
  });
}

type DownloadDataExportResult =
  | { ok: true; file: string }
  | { ok: false; error: 'not-allowed' }
  /** The sign-in isn't recent: they confirm it is them first (ADR-0010 §6, clarification). */
  | { ok: false; error: 'not-recent' }
  | RecoveryWaits
  /** None that is built and hasn't expired. */
  | { ok: false; error: 'not-found' };

/**
 * The account's own export, which counts as downloaded from now on (ADR-0012 §6, clarification). It
 * needs a recent sign-in (ADR-0010 §6, clarification).
 */
export async function downloadDataExport(
  context: RecentContext,
): Promise<DownloadDataExportResult> {
  if (!mayExport(context)) return { ok: false, error: 'not-allowed' };
  const until = await recoveryWait(context, context.account);
  if (until) return { ok: false, error: 'recovery-wait', until };
  if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
  const [row] = await context.db
    .update(dataExports)
    .set({ downloaded: true })
    .where(and(current(context), isNotNull(dataExports.file)))
    .returning({ file: dataExports.file });
  if (!row?.file) return { ok: false, error: 'not-found' };
  return { ok: true, file: row.file };
}

/**
 * Builds the export of the row `id` and tells its account that it is ready, by an e-mail that holds
 * nothing of it (ADR-0012 §6, clarification, ADR-0014 §2). Nothing happens for one that is gone,
 * replaced or built already, so a job may run twice (CODE-19). If its `last` try fails, the row
 * goes, so the account can ask again. The error it throws says nothing of what failed but a code:
 * it is logged, and the database's own would quote the file.
 */
export async function buildDataExport(
  context: ExportContext & { queue: JobQueue },
  id: string,
  { last = false } = {},
) {
  const { db } = context;
  try {
    const [row] = await db
      .select({ account: dataExports.accountId })
      .from(dataExports)
      .where(and(eq(dataExports.id, id), isNull(dataExports.file)));
    if (!row) return;
    const made = await accountExport(context, row.account);
    if (!made) return;
    const file = JSON.stringify(made, null, 2);
    await db.transaction((tx) => finish(tx, context, { id, account: row.account, file }));
  } catch (error) {
    // Not one that is built after all, such as when only the answer to that was lost.
    if (last) {
      await db.delete(dataExports).where(and(eq(dataExports.id, id), isNull(dataExports.file)));
    }
    const { code } = Object((error as { cause?: unknown }).cause) as { code?: unknown };
    throw Object.assign(new Error('The data export could not be built.'), {
      ...(typeof code === 'string' && { code }),
    });
  }
}

/** Keeps the built `file` for 24 hours from now, and queues the e-mail that it is ready. */
async function finish(
  tx: Transaction,
  { clock, queue }: { clock: Clock; queue: JobQueue },
  { id, account, file }: { id: string; account: string; file: string },
) {
  // The account before its export, the order deleting the account takes them in.
  await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.id, account))
    .for('key share');
  const [built] = await tx
    .update(dataExports)
    .set({ file, expiresAt: asDate(clock.now().add(kept)) })
    .where(and(eq(dataExports.id, id), isNull(dataExports.file)))
    .returning({ id: dataExports.id });
  if (!built) return;
  const [email] = await tx
    .insert(accountEmails)
    .values({ kind: 'data-export-ready', accountId: account })
    .returning({ id: accountEmails.id });
  if (!email) throw new Error('No account e-mail was written.');
  await queueJob(queue, tx, 'account-email', { id: email.id });
}

/** Deletes the exports whose 24 hours are over (ADR-0012 §5). Runs twice harmlessly. */
export async function deleteExpiredExports({ db, clock }: Pick<ExportContext, 'db' | 'clock'>) {
  await db.delete(dataExports).where(lte(dataExports.expiresAt, asDate(clock.now())));
}
