import { queueDuePlanSteps } from '@householdr/application';
import { recordingLogger, settableClock } from '@householdr/application/testing';
import { connect } from '@householdr/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { daytimeZone, serverDatabase, startTestQueue, testAccounts } from './testing';

// What the end-to-end tests set up, beside a worker of their own (TEST-11).

let database: Awaited<ReturnType<typeof serverDatabase>>;
let accounts: Awaited<ReturnType<typeof testAccounts>>;
let connection: Awaited<ReturnType<typeof connect>>;
beforeAll(async () => {
  database = await serverDatabase();
  accounts = await testAccounts(database.url);
  connection = await connect(database.url, (error) => {
    throw error;
  });
});
afterAll(async () => {
  await connection.close();
  await accounts.close();
  await database.close();
});

it('no tick changes the plans of a test, also when it would, as on a Sunday afternoon', async () => {
  const { db } = connection;
  const email = 'robin@example.org';
  await accounts.add({ email, password: 'correct horse battery staple' });
  const id = await accounts.addHousehold(email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  const nextWeek = Temporal.PlainDate.from(await accounts.draftNextWeek(id));
  const sunday = nextWeek.subtract({ days: 1 }).toZonedDateTime({
    timeZone: 'Europe/Brussels',
    plainTime: '13:00',
  });
  const queue = await startTestQueue(db);
  try {
    const clock = settableClock(sunday.toInstant());
    // It would draft this week, and publish next week's draft (ADR-0006 §2).
    expect(await queueDuePlanSteps({ db, clock, queue, logger: recordingLogger() })).toBe(2);
  } finally {
    await queue.stop({ graceful: false });
  }
  const { rows } = await db.execute<{ name: string }>(sql`select name from pgboss.schedule`);
  const scheduled = rows.map(({ name }) => name);
  expect(scheduled).toContain('push-tick');
  expect(scheduled).not.toContain('plan-tick');
});

it('there is a time zone in which it is daytime at any hour of the year', () => {
  const start = Temporal.Instant.from('2026-12-28T00:00:00Z');
  const hours = Array.from({ length: 366 * 24 }, (_, i) => {
    const now = start.add({ hours: i });
    return now.toZonedDateTimeISO(daytimeZone(now)).hour;
  });
  expect(Math.min(...hours)).toBe(6);
  expect(Math.max(...hours)).toBe(19);
});
