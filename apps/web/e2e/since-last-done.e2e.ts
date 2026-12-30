import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// A task counted from when it was last done, on the plan page: marking it done brings its next time
// into the plans already made, and taking that back takes it away again (ADR-0004 §8).

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true });
});

test('a chore that is done is due again in the plans already made', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, {
    name: 'Laundry',
    duration: 20,
    frequency: 'since-last-done',
    everyCount: 1,
    everyUnit: 'days',
  });
  await accounts.publishThisWeek(id);
  await accounts.draftNextWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  const thisWeek = page.getByRole('region', { name: /^This week: / });
  const nextWeek = page.getByRole('region', { name: /^Next week: / });
  const ticked = thisWeek.getByRole('checkbox', { checked: true });
  const toDo = thisWeek.getByRole('checkbox', { checked: false });
  await expect(toDo).toHaveCount(1);
  await expect(nextWeek.getByRole('listitem')).toHaveCount(1);

  await toDo.click();
  await expect(ticked).toHaveCount(1);
  // Due tomorrow, which on a Sunday is next week.
  const tomorrow = Temporal.Now.plainDateISO('Europe/Brussels').add({ days: 1 });
  const nextIsNextWeek = tomorrow.dayOfWeek === 1;
  await expect(toDo).toHaveCount(nextIsNextWeek ? 0 : 1);
  if (!nextIsNextWeek) {
    // Not under today, where it would ask to be done again, but it can be done ahead of its day.
    const today = thisWeek.getByRole('list', { name: 'Today' });
    await expect(today.getByRole('checkbox')).toHaveCount(1);
    const later = thisWeek.getByRole('list', { name: 'Later this week' });
    const from = `Due from ${tomorrow.toLocaleString('en-BE', { weekday: 'long' })}`;
    await expect(later.getByRole('listitem')).toContainText(from);
    await expect(later.getByRole('checkbox')).toBeEnabled();
    await expectAccessible(page, 'the next time, later this week');
  }
  // The draft shows the one that is done, as it had carried it over, and the next.
  await expect(nextWeek.getByRole('listitem')).toHaveCount(2);
  await expect(nextWeek.getByRole('listitem').filter({ hasText: 'Done today' })).toHaveCount(1);

  await ticked.click();
  await expect(ticked).toHaveCount(0);
  await expect(toDo).toHaveCount(1);
  await expect(nextWeek.getByRole('listitem')).toHaveCount(1);
});
