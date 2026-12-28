import { queueDuePlanSteps } from '@householdr/application';
import { recordingLogger, settableClock } from '@householdr/application/testing';
import { connect } from '@householdr/db';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { serverDatabase, startTestQueue, testAccounts } from './testing';

// What the end-to-end tests set up, beside a worker that ticks every minute (ADR-0008 §10).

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

it('drafting next week leaves the scheduler nothing to add to this week meanwhile', async () => {
  const email = 'robin@example.org';
  await accounts.add({ email, password: 'correct horse battery staple' });
  const id = await accounts.addHousehold(email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  const nextWeek = Temporal.PlainDate.from(await accounts.draftNextWeek(id));
  // Noon on this week's Monday, before the scheduler does anything about next week.
  const noon = nextWeek.subtract({ weeks: 1 }).toZonedDateTime({
    timeZone: 'Europe/Brussels',
    plainTime: '12:00',
  });
  const queue = await startTestQueue(connection.db);
  try {
    const clock = settableClock(noon.toInstant());
    const context = { db: connection.db, clock, queue, logger: recordingLogger() };
    expect(await queueDuePlanSteps(context)).toBe(0);
  } finally {
    await queue.stop({ graceful: false });
  }
});
