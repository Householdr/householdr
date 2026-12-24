import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import {
  canForOwnAccount,
  recoveryWait,
  type Clock,
  type RecoveryWaits,
} from '@householdr/application';
import {
  countAllowed,
  deviceRequests,
  sessions,
  type Database,
  type JobQueue,
} from '@householdr/db';
import { and, desc, eq, exists, gt, isNull, lte, or } from 'drizzle-orm';
import * as v from 'valibot';
import { librarySettings, queueAccountEmail } from './account-emails';
import { createAuth } from './auth';
import { cookiesFrom, type Cookie } from './cookies';
import { addressPrefix } from './counter-keys';
import { deviceOf, type DeviceNames } from './device';
import { AccountGone, holdAccount, whileSignedIn } from './holds';
import { rememberBrowser } from './known-browsers';
import { signedInRecently } from './passkeys';
import { recordDeviceApproval, recordSignIn } from './security-records';
import type { Session } from './sessions';
import type { Client, SignInContext } from './sign-in';

// Signing in a new device by approving it from one that is signed in (ADR-0010 §4), in the style of
// the OAuth device authorisation flow (RFC 8628). The new device asks and shows a code; a signed-in
// one finds the request by it and approves it; then the new one, and only that one, collects its
// session. The code only says which request is meant: it signs nobody in.

/** What device sign-in needs from the app. */
export type DeviceSignInContext = Pick<SignInContext, 'auth' | 'db' | 'clock' | 'counterKey'>;

/** How long a request, with its code, works (ADR-0010 §4). */
const requestLifetime = Temporal.Duration.from({ minutes: 10 });

/** How long a request is kept after it expired or was used (ADR-0012 §5). */
const requestKept = Temporal.Duration.from({ hours: 7 * 24 });

const hour = Temporal.Duration.from({ hours: 1 });

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);
const asInstant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());

/** The cookie that ties a request to the browser that made it (ADR-0012 §2, clarification). */
export const deviceCookie = '__Host-householdr.device';

/** The characters of a code: capitals and digits without 0, O, 1, I and L, which look alike. */
const codeAlphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const codeLength = 8;

/**
 * The code of the request `id`, from the asking browser's own secret: so its page can show the code
 * again, while the database holds only a keyed hash of it.
 */
function codeOf(secret: string, id: string) {
  let left = BigInt(`0x${createHmac('sha256', secret).update(id).digest('hex')}`);
  const base = BigInt(codeAlphabet.length);
  let code = '';
  while (code.length < codeLength) {
    code += codeAlphabet.charAt(Number(left % base));
    left /= base;
  }
  return code;
}

/** A code as people read and compare it: `ABCD-EFGH`. */
const shown = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

/** A code however it is typed: in small letters, or without its hyphen (UI-14). */
const typedCode = v.pipe(
  v.string(),
  v.maxLength(30),
  v.transform((code) => code.replace(/[\s-]/g, '').toUpperCase()),
  v.regex(new RegExp(`^[${codeAlphabet}]{${String(codeLength)}}$`)),
);

export type AskResult =
  /** Asked: the cookie that ties the request to this browser, for the response to set. */
  | { ok: true; cookie: Cookie }
  /** This browser, or its network, asked too often (ADR-0017 §5, clarification). */
  | { ok: false; error: 'limit' };

/**
 * Asks to be signed in from another device (ADR-0010 §4), from `client`, whose browser may have the
 * `secret` of an earlier request in its cookie. A new request replaces the one it hadn't finished.
 */
export async function askToSignIn(
  context: Pick<DeviceSignInContext, 'db' | 'clock' | 'counterKey'>,
  secret: string | undefined,
  client: Client,
): Promise<AskResult> {
  const { clock, counterKey } = context;
  const own = usable(secret) ?? randomBytes(32).toString('base64url');
  const now = clock.now();
  const deviceHash = counterKey('device-sign-in:device', own);
  const asked = await context.db.transaction(async (tx) => {
    const allowances = [
      { key: deviceHash, max: 5, window: hour },
      {
        key: counterKey('device-sign-in:address', addressPrefix(client.address)),
        max: 10,
        window: hour,
      },
    ];
    if (!(await countAllowed(tx, allowances, now))) return false;
    await tx
      .delete(deviceRequests)
      .where(and(eq(deviceRequests.deviceHash, deviceHash), isNull(deviceRequests.usedAt)));
    const id = randomUUID();
    await tx.insert(deviceRequests).values({
      id,
      deviceHash,
      codeHash: counterKey('device-sign-in:code', codeOf(own, id)),
      ...deviceOf(client.userAgent),
      createdAt: asDate(now),
      expiresAt: asDate(now.add(requestLifetime)),
    });
    return true;
  });
  if (!asked) return { ok: false, error: 'limit' };
  const cookie = {
    name: deviceCookie,
    value: own,
    options: { path: '/', maxAge: 3600, secure: true, httpOnly: true, sameSite: 'lax' },
  } as const;
  return { ok: true, cookie };
}

/** What 32 random bytes look like in base64url. */
const madeHere = /^[\w-]{43}$/;

/** A browser's secret, if it could be one. */
const usable = (secret: string | undefined) =>
  secret && madeHere.test(secret) ? secret : undefined;

/** The request of the browser with `secret` that still waits to be approved or collected, if any. */
async function openRequest(
  { db, clock, counterKey }: Pick<DeviceSignInContext, 'db' | 'clock' | 'counterKey'>,
  secret: string,
) {
  const [request] = await db
    .select()
    .from(deviceRequests)
    .where(
      and(
        eq(deviceRequests.deviceHash, counterKey('device-sign-in:device', secret)),
        isNull(deviceRequests.usedAt),
        gt(deviceRequests.expiresAt, asDate(clock.now())),
      ),
    )
    .orderBy(desc(deviceRequests.createdAt))
    .limit(1);
  return request;
}

/** What the new device shows while it waits: its code, and until when it works; null for none. */
export async function askedToSignIn(
  context: Pick<DeviceSignInContext, 'db' | 'clock' | 'counterKey'>,
  secret: string | undefined,
): Promise<{ code: string; until: Temporal.Instant } | null> {
  const own = usable(secret);
  const request = own && (await openRequest(context, own));
  if (!own || !request) return null;
  return { code: shown(codeOf(own, request.id)), until: asInstant(request.expiresAt) };
}

/** What the approver sees of the device that asks (ADR-0010 §4, clarification). */
export interface AskingDevice extends DeviceNames {
  id: string;
  /** The code the new device shows, to compare. */
  code: string;
  askedAt: Temporal.Instant;
}

export type FindDeviceResult =
  | { ok: true; device: AskingDevice }
  /** No device waits with this code: a typing mistake, or it expired or was approved already. */
  | { ok: false; error: 'not-found' }
  /** The account typed too many codes (ADR-0017 §5, clarification). */
  | { ok: false; error: 'limit' };

/** Finds the device that waits with the code `input`, for the holder of `session` to look at. */
export async function findAskingDevice(
  context: Pick<DeviceSignInContext, 'db' | 'clock' | 'counterKey'>,
  session: Session,
  input: unknown,
): Promise<FindDeviceResult> {
  const { db, clock, counterKey } = context;
  const code = v.safeParse(typedCode, input);
  // Nothing was looked up, so there is nothing to count.
  if (!code.success) return { ok: false, error: 'not-found' };
  const now = clock.now();
  const allowance = {
    key: counterKey('device-sign-in:codes', session.accountId),
    max: 20,
    window: hour,
  };
  if (!(await db.transaction((tx) => countAllowed(tx, [allowance], now)))) {
    return { ok: false, error: 'limit' };
  }
  const [request] = await db
    .select()
    .from(deviceRequests)
    .where(
      and(
        eq(deviceRequests.codeHash, counterKey('device-sign-in:code', code.output)),
        isNull(deviceRequests.accountId),
        gt(deviceRequests.expiresAt, asDate(now)),
      ),
    );
  if (!request) return { ok: false, error: 'not-found' };
  return {
    ok: true,
    device: {
      id: request.id,
      code: shown(code.output),
      browser: request.browser,
      system: request.system,
      askedAt: asInstant(request.createdAt),
    },
  };
}

/** What the approver's form sends: which request (CODE-12). */
const approval = v.object({ device: v.pipe(v.string(), v.uuid()) });

export type ApproveDeviceResult =
  | { ok: true }
  /** A managed account, whose guardians approve its devices (ADR-0010 §7). */
  | { ok: false; error: 'not-allowed' }
  /** The sign-in isn't recent: the person confirms it's them first (ADR-0010 §6). */
  | { ok: false; error: 'confirm' }
  | RecoveryWaits
  /** It expired, was replaced, or was approved already. */
  | { ok: false; error: 'not-found' };

/**
 * Whether the holder of `session` may approve devices for their own account: not a managed one's,
 * whose guardians do (ADR-0010 §4, §7).
 */
export const mayApproveDevices = (
  { db }: Pick<DeviceSignInContext, 'db'>,
  { accountId }: Session,
): Promise<boolean> => canForOwnAccount(db, accountId, 'device.approve');

/** The request can't be approved any more, thrown so that the transaction keeps nothing. */
class NotWaiting extends Error {}

/**
 * Approves signing the device that asks in to the session's own account (ADR-0010 §4). It needs a
 * recent sign-in (§6), is recorded as from `client` (ADR-0012 §2), and e-mails the holder. It goes
 * with the session that gave it: if that ends before the new device has collected its own, as every
 * recovery makes it (§8), nobody is signed in. It waits after a recovery with a code (ADR-0030 §2).
 */
export async function approveDevice(
  context: DeviceSignInContext & { queue: JobQueue },
  session: Session,
  input: unknown,
  client: Pick<Client, 'address'>,
): Promise<ApproveDeviceResult> {
  if (!(await mayApproveDevices(context, session))) return { ok: false, error: 'not-allowed' };
  const parsed = v.safeParse(approval, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const { accountId } = session;
  if (await recoveryWait(context, accountId)) return { ok: false, error: 'recovery-wait' };
  if (!(await signedInRecently(context, session))) return { ok: false, error: 'confirm' };
  try {
    const result = await whileSignedIn(context, session, async (tx, hold) => {
      await queueAccountEmail(tx, context.queue, accountId, 'device-approved');
      await hold();
      const [device] = await tx
        .update(deviceRequests)
        .set({ accountId, approvedBySession: session.id })
        .where(
          and(
            eq(deviceRequests.id, parsed.output.device),
            isNull(deviceRequests.accountId),
            gt(deviceRequests.expiresAt, asDate(context.clock.now())),
          ),
        )
        .returning({ browser: deviceRequests.browser, system: deviceRequests.system });
      if (!device) throw new NotWaiting();
      await recordDeviceApproval({ ...context, db: tx }, accountId, client.address, device);
      return { ok: true } as const;
    });
    // The session ended meanwhile, so there is nobody who confirmed it.
    return result.ok ? result : { ok: false, error: 'confirm' };
  } catch (error) {
    if (error instanceof NotWaiting) return { ok: false, error: 'not-found' };
    throw error;
  }
}

export type CollectResult =
  /** Signed in: the new session's cookie, for the response to set. */
  | { ok: true; cookies: Cookie[] }
  /** Nobody approved it yet. */
  | { ok: false; error: 'waiting' }
  /** It expired or was used, its approval lapsed, or this browser never asked. */
  | { ok: false; error: 'expired' };

/**
 * Signs in the browser with `secret`, once, if its request was approved (ADR-0010 §4). The session
 * doesn't count as a recent sign-in (§4, clarification), and is recorded as from `client`
 * (ADR-0012 §2). The account is held first, so a recovery that ends every session either comes
 * before it, and the approval is gone, or after it, and ends this session too (§8).
 */
export async function collectSession(
  context: DeviceSignInContext,
  secret: string | undefined,
  client: Client,
): Promise<CollectResult> {
  const own = usable(secret);
  const request = own && (await openRequest(context, own));
  if (!request) return { ok: false, error: 'expired' };
  const { id, accountId } = request;
  if (!accountId) return { ok: false, error: 'waiting' };
  try {
    return await context.db.transaction(async (tx): Promise<CollectResult> => {
      await holdAccount(tx, accountId);
      const now = asDate(context.clock.now());
      const approver = tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.id, deviceRequests.approvedBySession), gt(sessions.expiresAt, now)));
      const used = await tx
        .update(deviceRequests)
        .set({ usedAt: now })
        .where(
          and(
            eq(deviceRequests.id, id),
            isNull(deviceRequests.usedAt),
            gt(deviceRequests.expiresAt, now),
            exists(approver),
          ),
        )
        .returning({ id: deviceRequests.id });
      if (used.length === 0) return { ok: false, error: 'expired' };
      const auth = createAuth({ db: tx, ...librarySettings(context.auth), clearExpired: false });
      const { headers } = await auth.api.startApprovedSession({
        body: { accountId },
        headers: new Headers(client.userAgent ? { 'user-agent': client.userAgent } : {}),
        returnHeaders: true,
      });
      await recordSignIn({ ...context, db: tx }, accountId, client);
      // The approval's e-mail told the account's holder already.
      await rememberBrowser({ ...context, db: tx }, accountId, client);
      return { ok: true, cookies: cookiesFrom(headers) };
    });
  } catch (error) {
    if (error instanceof AccountGone) return { ok: false, error: 'expired' };
    throw error;
  }
}

/** Deletes the requests that expired or were used 7 days ago (ADR-0012 §5). Runs twice harmlessly. */
export async function deleteOldDeviceRequests({ db, clock }: { db: Database; clock: Clock }) {
  const before = asDate(clock.now().subtract(requestKept));
  await db
    .delete(deviceRequests)
    .where(or(lte(deviceRequests.expiresAt, before), lte(deviceRequests.usedAt, before)));
}
