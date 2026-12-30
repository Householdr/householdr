import { createHousehold, membership } from '@householdr/application';
import { whileThey } from '@householdr/application/testing';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { taskList } from '@householdr/domain';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load as listPage } from '../+page.server';
import { actions, load } from './+page.server';

// The page to bring in a list maps who may open it to a status, and its forms to their results (TEST-4),
// against a real database (TEST-11).

const flags = { 'task-list-import': true };

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/**
 * A household in Brussels and its founding head, as the guard leaves them in the request (ADR-0017
 * §2): with two factors, as after signing in with a passkey.
 */
const founded = async () => {
  const accountId = await createTestAccount(test.context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  const result = await createHousehold(
    {
      db: test.context.db,
      actor: { account: accountId, twoFactor: true },
      account: { id: accountId, managed: false, guardians: [] },
    },
    {
      name: 'Ash Lane',
      headName: 'Robin',
      country: 'BE',
      timeZone: 'Europe/Brussels',
      language: 'en',
      weekStartDay: 1,
      adult: true,
    },
  );
  if (!result.ok) throw new Error(`No household: ${result.error}`);
  const member = await membership(test.context, accountId, result.householdId);
  if (!member) throw new Error('Not a member');
  return { householdId: result.householdId, member: { ...member, twoFactor: true } };
};

type Membership = Awaited<ReturnType<typeof founded>>;
/** Opens the page, or gives the status it answers with. */
const opened = async (locals: object) => {
  try {
    return await load({ locals: { flags, ...locals } } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** The names of the household's tasks, as its list has them. */
const listed = async (membership: Membership) => {
  const url = new URL('https://householdr.example.org/');
  const locals = { membership, flags };
  const event = { locals, url } as unknown as Parameters<typeof listPage>[0];
  return (await listPage(event)).tasks.map(({ name }) => name);
};

type Fields = Record<string, string | string[] | File>;
/** Sends the form of `action` with `fields`, and gives what it answers, or the status. */
const send = async (action: keyof typeof actions, locals: object, fields: Fields | string) => {
  let body: FormData | string;
  if (typeof fields === 'string') body = fields;
  else {
    body = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      for (const each of [value].flat()) body.append(name, each);
    }
  }
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  const event = { locals: { flags, ...locals }, request };
  try {
    const result: unknown = await actions[action](
      event as unknown as Parameters<typeof actions.add>[0],
    );
    if (!isActionFailure(result)) return result;
    return { status: result.status, ...(result.data as unknown as object) };
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

const list = 'Task;How often;Minutes;Area\nMop;weekly;20;Hall\nOven;every 10 weeks;45;Kitchen';
/** The form with the rows of `list`, as the page shows them. */
const rows = {
  list,
  pick: ['0', '1'],
  'repeat-0': 'weekly',
  'minutes-0': '20',
  'repeat-1': '10 weeks',
  'minutes-1': '45',
};
interface Added {
  added: { taskIds: string[]; areaIds: string[] };
}

describe('the page to bring in a list (ADR-0051 §1)', () => {
  it('is for a head, once it is released (ADR-0001 §2, CODE-20)', async () => {
    const membership = await founded();
    expect(await opened({ membership })).toEqual({ household: 'Ash Lane' });
    expect(await opened({})).toBe(404);
    const off = { membership, flags: { 'task-list-import': false } };
    expect(await opened(off)).toBe(404);
    for (const [action, fields] of [
      ['read', { list }],
      ['add', rows],
      ['undo', { task: crypto.randomUUID() }],
    ] as const) {
      expect(await send(action, off, fields)).toBe(404);
      await whileThey({ ...test.context, ...membership }, { role: 'adult' }, async (context) => {
        const { householdId, member } = context;
        expect(await opened({ membership: { householdId, member } })).toBe(403);
        expect(await send(action, { membership: { householdId, member } }, fields)).toBe(403);
      });
    }
    expect(await listed(membership)).toEqual([]);
  });

  it('shows what is in a pasted list, and adds nothing', async () => {
    const membership = await founded();
    expect(await send('read', { membership }, { list })).toMatchObject({
      shown: {
        list,
        rows: [
          { name: 'Mop', area: 'Hall', repeat: 'weekly', minutes: '20', picked: true },
          { name: 'Oven', repeat: '10 weeks', minutes: '45', picked: true },
        ],
        leftOut: { headings: [], others: 0 },
      },
    });
    expect(await listed(membership)).toEqual([]);
  });

  it('takes a file rather than what was pasted, and gives its text (§1, §6)', async () => {
    const membership = await founded();
    const file = new File([new Uint8Array([0x43, 0x61, 0x66, 0xe9])], 'list.csv');
    expect(await send('read', { membership }, { list, file })).toMatchObject({
      shown: { list: 'Café', rows: [{ name: 'Café', repeat: 'weekly', minutes: '15' }] },
    });
    // Without one, the browser sends an empty file.
    expect(await send('read', { membership }, { list, file: new File([], '') })).toMatchObject({
      shown: { list },
    });
  });

  it('says why a list can’t be read, and keeps what was pasted (UI-10)', async () => {
    const membership = await founded();
    const long = Array.from({ length: 101 }, (_, i) => `Task ${String(i)}`).join('\n');
    const file = (content: string) => ({ list: 'Mop', file: new File([content], 'list') });
    const read = (fields: Fields | string) => send('read', { membership }, fields);
    expect(await read({ list: ' ' })).toEqual({ status: 400, refused: 'empty', list: ' ' });
    expect(await read({ list: long })).toEqual({ status: 400, refused: 'too-many', list: long });
    expect(await read(file('a'.repeat(taskList.bytes + 1)))).toEqual({
      status: 400,
      refused: 'too-large',
      list: 'Mop',
    });
    expect(await read(file('PK\u0003\u0004\0\0'))).toEqual({
      status: 400,
      refused: 'unreadable',
      list: 'Mop',
    });
    // A form that broke off, as one over the server's limit does.
    expect(await read('list=')).toEqual({ status: 400, refused: 'too-large', list: undefined });
  });

  it('adds what is ticked, and takes it back (§4, §5)', async () => {
    const membership = await founded();
    const result = (await send('add', { membership }, rows)) as Added;
    expect(result.added.taskIds).toHaveLength(2);
    expect(result.added.areaIds).toHaveLength(2);
    expect(await listed(membership)).toEqual(['Mop', 'Oven']);
    const { taskIds: task, areaIds: area } = result.added;
    expect(result.added).toMatchObject({ list });
    expect(await send('undo', { membership }, { task, area, list })).toEqual({
      undone: { removed: 2, kept: 0 },
      list,
    });
    expect(await listed(membership)).toEqual([]);
  });

  it('adds a list that is as large as one can be, whatever its line breaks are sent as (§6)', async () => {
    const membership = await founded();
    const large = `Mop${'\n'.repeat(taskList.bytes - 3)}`;
    expect(await send('read', { membership }, { list: large })).toMatchObject({
      shown: { list: large },
    });
    const fields = { list: large, pick: '0', 'repeat-0': 'weekly', 'minutes-0': '15' };
    expect(await send('add', { membership }, fields)).toMatchObject({ added: {} });
  });

  it('shows the rows again as they were filled in when some won’t do, and adds none (UI-10)', async () => {
    const membership = await founded();
    const sent = { ...rows, 'repeat-0': '', 'minutes-1': '0' };
    expect(await send('add', { membership }, sent)).toMatchObject({
      status: 400,
      problem: 'fields',
      lines: [
        { line: 0, fields: ['repeat'] },
        { line: 1, fields: ['minutes'] },
      ],
      shown: {
        list,
        rows: [
          { repeat: '', minutes: '20', picked: true },
          { repeat: '10 weeks', minutes: '0', picked: true },
        ],
      },
    });
    expect(await send('add', { membership }, { ...rows, pick: [] })).toMatchObject({
      status: 400,
      problem: 'none',
      shown: { rows: [{ picked: false }, { picked: false }] },
    });
    expect(await listed(membership)).toEqual([]);
  });

  it('adds a form that is sent twice once, and says which are there now (§3)', async () => {
    const membership = await founded();
    await send('add', { membership }, { ...rows, pick: '0' });
    expect(await send('add', { membership }, rows)).toMatchObject({
      status: 409,
      problem: 'known',
      shown: {
        rows: [
          { name: 'Mop', known: 'household', picked: false },
          { name: 'Oven', picked: true },
        ],
      },
    });
    // Ticked again by someone who was told.
    await send('add', { membership }, { ...rows, seen: '0' });
    expect(await listed(membership)).toEqual(['Mop', 'Mop', 'Oven']);
  });

  it('adds the same from a form with other fields, by the first of each name', async () => {
    const membership = await founded();
    const others = Object.fromEntries(
      Array.from({ length: 20_000 }, (_, i) => [`other-${String(i)}`, '']),
    );
    const sent = { ...others, ...rows, 'repeat-0': ['weekly', 'nonsense'] };
    expect(await send('add', { membership }, sent)).toMatchObject({ added: {} });
    expect(await listed(membership)).toEqual(['Mop', 'Oven']);
  });

  it('refuses what no form sends', async () => {
    const membership = await founded();
    expect(await send('add', { membership }, { ...rows, pick: '7' })).toBe(400);
    expect(await send('add', { membership }, { ...rows, list: '' })).toBe(400);
    expect(await send('add', { membership }, 'pick=0')).toBe(400);
    expect(await send('undo', { membership }, { task: 'x' })).toBe(400);
    expect(await send('undo', { membership }, 'task=')).toBe(400);
  });
});
