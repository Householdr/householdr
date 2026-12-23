import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { announceChange, changesChannel, listenForChanges, type Change } from './changes';
import { inHousehold } from './connection';
import { breakConnections, testDatabase } from './testing';

// The connection every web instance listens on for changes (ADR-0019 §2), on a real database.

let test: Awaited<ReturnType<typeof testDatabase>>;
beforeAll(async () => {
  test = await testDatabase();
});
afterAll(() => test.close());

/** A listener of its own, with what it heard and lost, and waiting for either. */
function listening() {
  const name = randomUUID();
  const heard: Change[] = [];
  const lost: Error[] = [];
  let woken = Promise.withResolvers<undefined>();
  const wake = () => {
    woken.resolve(undefined);
    woken = Promise.withResolvers();
  };
  const listener = listenForChanges(`${test.url}&application_name=${name}`, {
    onChange: (change) => {
      heard.push(change);
      wake();
    },
    onLost: (error) => {
      lost.push(error);
      wake();
    },
  });
  const until = async (done: () => boolean) => {
    while (!done()) await woken.promise;
  };
  return { ...listener, heard, lost, until, breakIt: () => breakConnections(name) };
}

const announce = (household: string, by?: string) =>
  inHousehold(test.db, household, (tx) => announceChange(tx, 'plan', by));

describe('listening for changes (ADR-0019 §2)', () => {
  it('hears which household changed, how, and by whom, once it is committed', async () => {
    const { ready, close, heard, until } = listening();
    try {
      await ready();
      const [household, by] = [randomUUID(), randomUUID()];
      await announce(household, by);
      await announce(household);
      await until(() => heard.length === 2);
      expect(heard).toEqual([
        { household, type: 'plan', by },
        { household, type: 'plan', by: null },
      ]);
    } finally {
      await close();
    }
  });

  it('ignores whatever isn’t a change it knows', async () => {
    const { ready, close, heard, until } = listening();
    try {
      await ready();
      const household = randomUUID();
      for (const payload of [
        '',
        'null',
        '{',
        JSON.stringify({ household, type: 'balance', by: null }),
        JSON.stringify({ household: 'Ash Lane', type: 'plan', by: null }),
        JSON.stringify({ household, type: 'plan', by: 'Robin' }),
      ]) {
        await test.db.execute(sql`select pg_notify(${changesChannel}, ${payload})`);
      }
      await announce(household);
      await until(() => heard.length > 0);
      expect(heard).toEqual([{ household, type: 'plan', by: null }]);
    } finally {
      await close();
    }
  });

  it('says once that its connection broke, then listens again by itself', async () => {
    const { ready, close, heard, lost, until, breakIt } = listening();
    try {
      await ready();
      await breakIt();
      await until(() => lost.length > 0);
      await ready();
      const household = randomUUID();
      await announce(household);
      await until(() => heard.length > 0);
      expect(heard).toEqual([{ household, type: 'plan', by: null }]);
      expect(lost).toHaveLength(1);
    } finally {
      await close();
    }
  });
});
