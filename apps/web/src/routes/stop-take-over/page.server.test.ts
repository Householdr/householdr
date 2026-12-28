import { managedTestAccount } from '@householdr/application/testing';
import { prepareAccountEmail } from '@householdr/auth';
import { testSignInContext } from '@householdr/auth/testing';
import { isActionFailure } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page where whoever reads the new address stops taking a child's account over (ADR-0043 §2),
// signed in or not, against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/** The page's cookies, holding `token` if given. */
const cookiesWith = (token?: string) => ({ get: () => token, delete: vi.fn() });

const opened = (token?: string) =>
  load({ cookies: cookiesWith(token) } as unknown as Parameters<typeof load>[0]);

const pressed = async (token?: string) => {
  const cookies = cookiesWith(token);
  const event = { cookies } as unknown as Parameters<typeof actions.default>[0];
  return { result: await actions.default(event), cookies };
};

/** A child who takes the account over, and the token of the link that the new address got. */
const taking = async () => {
  const { db } = test.context;
  const child = await managedTestAccount(db);
  await db.$client.query(
    `insert into auth.take_overs (account_id, email, started_at)
     values ($1, 'mia@example.org', '2026-10-08T07:00:00Z')`,
    [child],
  );
  const { rows } = await db.$client.query<{ id: string }>(
    `insert into auth.account_emails (kind, account_id, email)
     values ('take-over-started', $1, 'mia@example.org') returning id`,
    [child],
  );
  const prepared = await prepareAccountEmail(test.context, rows[0]?.id ?? '');
  if (prepared?.kind !== 'take-over-started') throw new Error('No link');
  const open = async () => {
    const found = 'select from auth.take_overs where account_id = $1';
    return (await db.$client.query(found, [child])).rowCount === 1;
  };
  return { token: prepared.link.split('/').at(-1), open };
};

describe('the page to stop taking an account over', () => {
  it('changes nothing as it opens, and stops it once', async () => {
    const { token, open } = await taking();
    expect(await opened(token)).toEqual({ works: true, contact: null });
    expect(await open()).toBe(true);
    const { result, cookies } = await pressed(token);
    expect(result).toEqual({ done: true });
    expect(cookies.delete).toHaveBeenCalledOnce();
    expect(await open()).toBe(false);
    expect(await opened(token)).toMatchObject({ works: false });
    const again = (await pressed(token)).result;
    expect(isActionFailure(again) && again).toMatchObject({ status: 410, data: { gone: true } });
  });

  it('says a link that isn’t one no longer works', async () => {
    for (const token of [undefined, 'made-up']) {
      expect(await opened(token)).toMatchObject({ works: false });
      const { result, cookies } = await pressed(token);
      expect(isActionFailure(result) && result.status).toBe(410);
      expect(cookies.delete).toHaveBeenCalledOnce();
    }
  });
});
