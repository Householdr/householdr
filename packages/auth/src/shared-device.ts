import { accounts, sessions, type Database, type Transaction } from '@householdr/db';
import { and, eq, inArray } from 'drizzle-orm';
import * as v from 'valibot';
import type { Cookie } from './cookies';
import { forgetAddingConfirmation } from './passkeys';
import { replaceSession, sessionCookie, type Session, type SessionsContext } from './sessions';
import type { SignInContext } from './sign-in';

// Several children on one device (ADR-0010 §7, clarification). A guardian's approval puts a child on
// it, and a tap changes which of them is using it. Each has a session of their own: the one in use
// is in the session's cookie, and the others rest in a cookie of their own.

/** The cookie the resting sessions are in (ADR-0012 §1). */
export const restingCookie = '__Host-householdr.resting';

/** The most children on one device, the one using it included: what fits in a cookie with room. */
export const mostOnDevice = 10;

/** As long as a session that nobody uses lasts for a managed account (ADR-0010 §6). */
const restingFor = Temporal.Duration.from({ hours: 90 * 24 });

/** Between two sessions in the cookie. No signed session has one. */
const between = '~';

const options = { path: '/', secure: true, httpOnly: true, sameSite: 'lax' } as const;

type SharedDeviceContext = Pick<SignInContext, 'auth' | 'db' | 'clock'>;

/** What a browser sent: who is signed in there, and its two cookies. */
export interface Browser {
  session: Session | null;
  /** The value of the session's cookie. */
  using: string | undefined;
  /** The value of the resting sessions' cookie. */
  resting: string | undefined;
}

/** A child on the device, by the session they have there. */
export interface ChildOnDevice {
  id: string;
  accountId: string;
  name: string;
}

interface Resting extends ChildOnDevice {
  /** Its value in a cookie, as the library signed it. */
  value: string;
  expiresAt: Date;
}

/**
 * Which of `ids` are sessions of children on a device: a managed account's, that a guardian
 * approved. Whoever signed in there another way isn't on it, so nobody opens their account.
 */
export async function onDevice({ db }: { db: Database | Transaction }, ids: string[]) {
  if (ids.length === 0) return [];
  return db
    .select({
      ...{ id: sessions.id, accountId: sessions.userId, name: accounts.name },
      expiresAt: sessions.expiresAt,
    })
    .from(sessions)
    .innerJoin(accounts, eq(accounts.id, sessions.userId))
    .where(and(inArray(sessions.id, ids), sessions.approved, accounts.managed));
}

/** The id of the session a cookie's `value` stands for, if the library signed it and it still works. */
async function sessionOf({ auth }: SharedDeviceContext, value: string) {
  const headers = new Headers({ cookie: `${sessionCookie}=${encodeURIComponent(value)}` });
  // Looking doesn't extend it: nobody uses it.
  const found = await auth.api.getSession({ headers, query: { disableRefresh: true } });
  return found?.session.id;
}

/**
 * The children resting in a cookie's `value`, the last one to use the device first. One whose
 * session ended elsewhere, and whatever else someone put in it, is left out.
 */
async function restingIn(
  context: SharedDeviceContext,
  value: string | undefined,
): Promise<Resting[]> {
  if (!value) return [];
  const values = value.split(between, mostOnDevice);
  const ids = await Promise.all(values.map((one) => sessionOf(context, one)));
  const children = await onDevice(
    context,
    ids.filter((id) => id !== undefined),
  );
  const resting = values.flatMap((one, index) => {
    const child = children.find(({ id }) => id === ids[index]);
    return child && ids.indexOf(child.id) === index ? [{ ...child, value: one }] : [];
  });
  return resting;
}

/** The child using the device, or null for nobody, or someone who isn't on it. */
export async function childUsing(
  context: Pick<SessionsContext, 'db'>,
  session: Session | null,
): Promise<ChildOnDevice | null> {
  if (!session) return null;
  const [child] = await onDevice(context, [session.id]);
  return child ? { id: child.id, accountId: child.accountId, name: child.name } : null;
}

/** The children resting on this device, whom a tap lets use it (ADR-0010 §7, clarification). */
export const restingOnDevice = async (
  context: SharedDeviceContext,
  { resting }: Pick<Browser, 'resting'>,
): Promise<ChildOnDevice[]> =>
  (await restingIn(context, resting)).map(({ id, accountId, name }) => ({ id, accountId, name }));

/** The cookie the `resting` sessions stay in, or one that clears it when there are none. */
const cookieOf = (resting: Resting[]): Cookie => ({
  name: restingCookie,
  value: resting.map(({ value }) => value).join(between),
  options: { ...options, maxAge: resting.length > 0 ? restingFor.total('seconds') : 0 },
});

/** The browser's children once the one using it rests too, the last to use it first. */
async function allResting(context: SharedDeviceContext, { session, using, resting }: Browser) {
  const others = await restingIn(context, resting);
  const [child] = session && using ? await onDevice(context, [session.id]) : [];
  if (!child || !using) return { child: null, resting: others };
  const rest = others.filter(({ id }) => id !== child.id);
  return { child, resting: [{ ...child, value: using }, ...rest] };
}

/**
 * Makes way in the browser for a session that just `started` there. A child on the device rests, and
 * the others go on resting; any other session it had ends (ADR-0010 §6, §7, clarifications). A child
 * is on it once: the new session takes the place of the older one of a child who is put on it again.
 * When it is full, the session of whoever rested longest ends. Returns the cookie to set, if any.
 */
export async function makeWay(
  context: SharedDeviceContext,
  browser: Browser,
  started: Cookie[],
): Promise<Cookie | null> {
  const { db } = context;
  const { child, resting } = await allResting(context, browser);
  if (browser.session && !child) await replaceSession(context, browser.session, started);
  // None left, so a cookie that still holds some says so no longer.
  if (resting.length === 0) return browser.resting ? cookieOf([]) : null;
  const value = started.find(({ name }) => name === sessionCookie)?.value;
  const id = value === undefined ? undefined : await sessionOf(context, value);
  const [put] = id === undefined ? [] : await onDevice(context, [id]);
  const others = resting.filter(({ accountId }) => accountId !== put?.accountId);
  const kept = others.slice(0, mostOnDevice - 1);
  const again = resting.find(({ accountId }) => accountId === put?.accountId);
  if (again) await replaceSession(context, again, started);
  const ended = others.filter((one) => !kept.includes(one)).map(({ id }) => id);
  if (ended.length > 0) await db.delete(sessions).where(inArray(sessions.id, ended));
  return cookieOf(kept);
}

export type ChangeChildResult =
  /** Changed: the cookies to set. */
  | { ok: true; cookies: Cookie[] }
  /** No such child rests on this device any more. */
  | { ok: false; error: 'not-found' }
  /** Whoever is signed in isn't on the device, so they sign out first. */
  | { ok: false; error: 'not-allowed' };

/**
 * Lets the child with session `input.child` use the device, and the one using it rest (ADR-0010 §7,
 * clarification). A tap proves nothing about who taps, which is kept with the session: a guardian's
 * approval no longer stands in for one of the account's passkeys there. What was confirmed in it
 * before ends too.
 */
export async function changeChild(
  context: SharedDeviceContext,
  browser: Browser,
  input: { child: unknown },
): Promise<ChangeChildResult> {
  const { child, resting } = await allResting(context, browser);
  if (browser.session && !child) return { ok: false, error: 'not-allowed' };
  const chosen = v.safeParse(v.pipe(v.string(), v.uuid()), input.child);
  const next = resting.find(({ id }) => chosen.success && id === chosen.output);
  if (!next || next.id === child?.id) return { ok: false, error: 'not-found' };
  const opened = await context.db
    .update(sessions)
    .set({ tapped: true })
    .where(eq(sessions.id, next.id))
    .returning({ id: sessions.id });
  // Signed out elsewhere just now.
  if (opened.length === 0) return { ok: false, error: 'not-found' };
  await forgetAddingConfirmation(context, next);
  const left = next.expiresAt.getTime() - context.clock.now().epochMilliseconds;
  const using = {
    name: sessionCookie,
    value: next.value,
    options: { ...options, maxAge: Math.floor(left / 1000) },
  };
  return { ok: true, cookies: [using, cookieOf(resting.filter((one) => one !== next))] };
}
