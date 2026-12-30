import { expect, expectAccessible, forceFlags, openMember, signIn, test } from './fixtures';

// A head deletes the profile of a member without an account, after a recent sign-in (ADR-0012 §6,
// ADR-0010 §6).

const flags = {
  'sign-in': true,
  onboarding: true,
};

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

type Accounts = Parameters<Parameters<typeof test>[2]>[0]['accounts'];

/** Ash Lane, whose head is the account at `email`, with two factors, and Sam, without an account. */
const household = async (accounts: Accounts, email: string) => {
  await accounts.addSecondFactor(email);
  const id = await accounts.addHousehold(email, 'Ash Lane');
  await accounts.addProfile(id, 'Sam');
  return id;
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head deletes a profile, whose name is then nowhere in the household', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await household(accounts, account.email);
      // Started, with this week's plan, so it is logged and a nameless record stays.
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      await accounts.publishThisWeek(id);
      await signIn(page, account, `/households/${id}`);
      await openMember(page, 'Sam');
      await page.getByRole('link', { name: 'Delete Sam’s profile' }).click();
      await expect(page).toHaveURL(new RegExp(`/households/${id}/members/[^/]+/delete$`));
      await expect(page).toHaveTitle('Delete Sam’s profile · Ash Lane · Householdr');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Delete Sam’s profile');
      if (javaScriptEnabled) await expectAccessible(page);

      await page.getByRole('button', { name: 'Delete Sam’s profile' }).click();
      await expect(page).toHaveURL(`/households/${id}?removed`);
      const members = page.getByRole('list', { name: 'Members', exact: true });
      await expect(members.getByRole('listitem')).toHaveCount(1);
      await page.goto(`/households/${id}/activity`);
      await expect(page.getByText('You removed a former member from the household.')).toBeVisible();
      await expect(page.getByText('Sam')).toHaveCount(0);
    });

    for (const alone of [false, true]) {
      const left = alone ? ', and lives alone since (ADR-0036 §2)' : '';
      test(`a head deletes the profile of a former member who never had an account${left}`, async ({
        page,
        accounts,
        account,
      }) => {
        const id = await household(accounts, account.email);
        if (!alone) await accounts.addProfile(id, 'Kim');
        await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
        await accounts.publishThisWeek(id);
        await signIn(page, account, `/households/${id}`);
        await openMember(page, 'Sam');
        await page.getByRole('link', { name: 'Remove Sam' }).click();
        await page.getByRole('button', { name: 'Remove Sam' }).click();
        await expect(page).toHaveURL(`/households/${id}?removed`);

        // Alone, the balances' address leads to the household's page, which lists them then.
        const lists = `/households/${id}${alone ? '' : '/balances'}`;
        await page.goto(`/households/${id}/balances`);
        await expect(page).toHaveURL(lists);
        const former = page.getByRole('region', { name: 'Former members' });
        const title = 'Delete this former member’s profile';
        if (javaScriptEnabled) await expectAccessible(page, 'former members');
        // On the balances page it is in their row, which opens (ADR-0049 §5).
        if (!alone) await former.locator('summary').click();
        await former.getByRole('link', { name: title }).click();
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
        await expect(page.getByText('Sam')).toHaveCount(0);
        await expect(page.getByText('Everyone in the household')).toHaveCount(alone ? 0 : 1);
        if (javaScriptEnabled) await expectAccessible(page, 'a former member’s');
        // Cancelling leads to where the breadcrumb does: the list they were on.
        await page.getByRole('link', { name: 'Cancel' }).click();
        await expect(page).toHaveURL(lists);
        if (!alone) await former.locator('summary').click();
        await former.getByRole('link', { name: title }).click();
        await page.getByRole('button', { name: title }).click();

        await expect(page).toHaveURL(`${lists}?deleted`);
        await expect(page.getByRole('status')).toHaveText(
          'The former member’s profile is deleted.',
        );
        await expect(former).toContainText('Former member');
        await expect(former.getByRole('link')).toHaveCount(0);
        await page.goto(`/households/${id}/activity`);
        await expect(page.getByText('You deleted a former member’s profile.')).toBeVisible();
      });
    }
  });
}

test('after an old sign-in, the head confirms it’s them first', async ({
  page,
  accounts,
  account,
}) => {
  const id = await household(accounts, account.email);
  await signIn(page, account, `/households/${id}`);
  await accounts.signedInLongAgo(account.email);
  await openMember(page, 'Sam');
  await page.getByRole('link', { name: 'Delete Sam’s profile' }).click();
  await expect(page.getByRole('button', { name: 'Delete Sam’s profile' })).toHaveCount(0);
  await expectAccessible(page, 'to confirm');
  const deleting = new URL(page.url()).pathname;

  await page.getByRole('link', { name: 'Confirm it’s you' }).click();
  const confirm = page.getByRole('region', { name: 'Confirm it’s you' });
  await expect(confirm).toContainText(
    'Deleting a member’s profile asks for a sign-in in the last 10 minutes.',
  );
  await confirm.getByLabel('Password').fill(account.password);
  await confirm.getByLabel('Code from your authenticator app').fill(await accounts.appCode());
  await confirm.getByRole('button', { name: 'Confirm' }).click();
  await expect(page).toHaveURL(`/security?confirm=delete-profile&confirmed&next=${deleting}`);
  await expect(page.getByRole('status').filter({ hasText: 'Confirmed.' })).toHaveText(
    'Confirmed. For the next 10 minutes, you can delete the profile without confirming again. Go back to delete it.',
  );
  // Straight back to where it was asked (UI-7).
  await page.getByRole('link', { name: 'Go back to that page' }).click();
  await expect(page).toHaveURL(deleting);
  await expect(page.getByRole('button', { name: 'Delete Sam’s profile' })).toBeVisible();
});

test('a head neither corrects nor deletes a child’s profile while another guardian has a say (ADR-0029)', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const id = await household(accounts, account.email);
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.addChild(id, 'Kim', '2016-03-01', alex.email);
  await signIn(page, account, `/households/${id}`);
  await openMember(page, 'Kim');
  await expect(page).toHaveTitle('Kim · Ash Lane · Householdr');
  await page.getByRole('textbox', { name: 'Name' }).fill('Kimi');
  await page.getByRole('button', { name: 'Save' }).click();
  const say = 'Someone else with parental responsibility for Kim has a say in this';
  const summary = page.getByRole('region', { name: 'Saving didn’t work' });
  await expect(summary).toBeFocused();
  await expect(summary).toContainText(say);
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Kimi');
  await expectAccessible(page, 'a refused correction');

  await page.getByRole('link', { name: 'Delete Kim’s profile' }).click();
  await expect(page).toHaveTitle('Delete Kim’s profile · Ash Lane · Householdr');
  await expect(page.getByText(say)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete Kim’s profile' })).toHaveCount(0);
  await expectAccessible(page, 'a refused deletion');
});
