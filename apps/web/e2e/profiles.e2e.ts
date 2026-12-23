import type { Page } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// A member corrects their own name in a household, and a head the profile of a member without an
// account (ADR-0012 §6), saved from the version the form was loaded with (ADR-0019 §5).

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

const saved = (page: Page) => expect(page.getByRole('status')).toHaveText('The changes are saved.');

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a member corrects their own name in the household', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.getByRole('link', { name: 'Correct your name' }).click();
      await expect(page).toHaveTitle('Your name in Ash Lane · Householdr');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your name in Ash Lane');
      await expect(page.getByRole('radio')).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'your own name');

      await page.getByLabel('Your name').fill('Rob');
      await page.getByRole('button', { name: 'Save' }).click();
      await saved(page);
      await page.goto(`/households/${id}`);
      await expect(page.getByRole('list', { name: 'Members' })).toContainText('Rob (you)');
    });

    test('a head makes an adult’s profile a child’s, with a birth date and consent', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await household(accounts, account.email);
      // Started, so that it is logged.
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      await accounts.publishThisWeek(id);
      await signIn(page, account, `/households/${id}`);
      await page.getByRole('link', { name: 'Correct Sam’s profile' }).click();
      await expect(page).toHaveTitle('Correct Sam · Ash Lane · Householdr');
      await expect(page.getByRole('radio', { name: 'Adult' })).toBeChecked();
      // Only a child has these.
      const birthDate = page.getByLabel('Birth date');
      const consent = page.getByRole('checkbox', { name: 'I have parental responsibility' });
      await expect(birthDate).toBeHidden();
      await expect(consent).toBeHidden();
      if (javaScriptEnabled) await expectAccessible(page, 'an adult’s profile');

      await page.getByRole('radio', { name: 'Child' }).check();
      await expect(birthDate).toBeVisible();
      await expect(consent).not.toBeChecked();
      await page.getByRole('textbox', { name: 'Name' }).fill('Sammy');
      await page.getByRole('button', { name: 'Save' }).click();
      const summary = page.getByRole('region', { name: 'Saving didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveText([
        'Enter their birth date, no later than today.',
        'To make them a child, confirm that you have parental responsibility for them and agree to them using Householdr.',
      ]);
      // What was entered stays (UI-10).
      await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Sammy');
      await expect(page.getByRole('radio', { name: 'Child' })).toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'a refused correction');

      await birthDate.fill('2016-03-01');
      await consent.check();
      await page.getByRole('button', { name: 'Save' }).click();
      await saved(page);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Correct Sammy’s profile');
      await expect(page.getByRole('radio', { name: 'Child' })).toBeChecked();
      await expect(birthDate).toHaveValue('2016-03-01');
      await expect(birthDate).toHaveAccessibleDescription(
        'If the birth date says 18 or older, the profile becomes an adult’s.',
      );
      // They consented: a child's own form doesn't ask again.
      await expect(consent).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'a child’s profile');

      // Under 18 by that date, so they stay a child (ADR-0012 §6, clarification).
      await page.getByRole('radio', { name: 'Adult' }).check();
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveText([
        'By the birth date kept here, 1 March 2016, they’re under 18, so they can’t be made an adult yet.',
      ]);
      if (javaScriptEnabled) await expectAccessible(page, 'a child who can’t be made an adult');

      // A birth date corrected to 18 or older makes them an adult (ADR-0029).
      await page.getByRole('radio', { name: 'Child' }).check();
      await birthDate.fill('1990-03-01');
      await page.getByRole('button', { name: 'Save' }).click();
      await saved(page);
      await expect(page.getByRole('radio', { name: 'Adult' })).toBeChecked();

      await page.goto(`/households/${id}/activity`);
      // As a child, then as an adult.
      await expect(page.getByText('You corrected Sammy’s profile.')).toHaveCount(2);
    });
  });
}

test('a profile corrected on another device since is never overwritten (ADR-0019 §5, TEST-10)', async ({
  page,
  browser,
  accounts,
  account,
}) => {
  const id = await household(accounts, account.email);
  await signIn(page, account, `/households/${id}`);
  await page.getByRole('link', { name: 'Correct Sam’s profile' }).click();

  const device = await deviceOf(browser, 'other', flags);
  try {
    const other = await device.newPage();
    await signIn(other, account, `/households/${id}`);
    await other.getByRole('link', { name: 'Correct Sam’s profile' }).click();
    // The household's page has names to fill in too.
    await expect(other).toHaveTitle('Correct Sam · Ash Lane · Householdr');
    await other.getByRole('textbox', { name: 'Name' }).fill('Samuel');
    await other.getByRole('button', { name: 'Save' }).click();
    await saved(other);
  } finally {
    await device.close();
  }

  await page.getByRole('textbox', { name: 'Name' }).fill('Sammy');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('region', { name: 'Saving didn’t work' })).toBeFocused();
  await expect(page.getByRole('region', { name: 'The profile now' })).toContainText('Samuel');
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Sammy');
  await expectAccessible(page, 'a conflict');
  await page.getByRole('button', { name: 'Save' }).click();
  await saved(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Correct Sammy’s profile');
});

test('a child’s form can still be saved after another device made them an adult', async ({
  page,
  browser,
  accounts,
  account,
}) => {
  const id = await household(accounts, account.email);
  await signIn(page, account, `/households/${id}`);
  await page.getByRole('link', { name: 'Correct Sam’s profile' }).click();
  const consent = page.getByRole('checkbox', { name: 'I have parental responsibility' });
  await page.getByRole('radio', { name: 'Child' }).check();
  await expect(page.getByText('their invitation link stops working')).toBeVisible();
  await page.getByLabel('Birth date').fill('2016-03-01');
  await consent.check();
  await page.getByRole('button', { name: 'Save' }).click();
  await saved(page);
  await expect(consent).toHaveCount(0);
  await accounts.turnEighteen(id, 'Sam');

  const device = await deviceOf(browser, 'other', flags);
  try {
    const other = await device.newPage();
    await signIn(other, account, `/households/${id}`);
    await other.getByRole('link', { name: 'Correct Sam’s profile' }).click();
    await other.getByRole('radio', { name: 'Adult' }).check();
    await other.getByRole('button', { name: 'Save' }).click();
    await saved(other);
  } finally {
    await device.close();
  }

  await page.getByRole('textbox', { name: 'Name' }).fill('Sammy');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('region', { name: 'The profile now' })).toContainText('Adult');
  // What was entered stays (UI-10), and the consent it now needs is asked, also once refused.
  const entered = async () => {
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Sammy');
    await expect(page.getByRole('radio', { name: 'Child' })).toBeChecked();
    await expect(page.getByLabel('Birth date')).toHaveValue('2016-03-01');
    await expect(consent).not.toBeChecked();
  };
  await entered();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(
    page.getByRole('region', { name: 'Saving didn’t work' }).getByRole('link'),
  ).toHaveText([
    'To make them a child, confirm that you have parental responsibility for them and agree to them using Householdr.',
  ]);
  await entered();
  await consent.check();
  await page.getByRole('button', { name: 'Save' }).click();
  await saved(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Correct Sammy’s profile');
});

test('a profile corrected before the start is listed when the household starts (ADR-0018 §5)', async ({
  page,
  accounts,
  account,
}) => {
  const id = await household(accounts, account.email);
  await signIn(page, account, `/households/${id}`);
  await page.getByRole('link', { name: 'Correct Sam’s profile' }).click();
  await expect(page).toHaveTitle('Correct Sam · Ash Lane · Householdr');
  await page.getByRole('textbox', { name: 'Name' }).fill('Sammy');
  await page.getByRole('button', { name: 'Save' }).click();
  await saved(page);
  await page.goto(`/households/${id}/start`);
  await page.getByRole('radio', { name: /^Start on / }).check();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByText('Your household has started.')).toBeVisible();
  await page.goto(`/households/${id}/activity`);
  await expect(page.getByRole('listitem')).toContainText([
    'Before the start, profiles were corrected for Sammy.',
  ]);
});

test('a member who isn’t a head corrects only their own name', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const id = await household(accounts, account.email);
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await signIn(page, alex, `/households/${id}`);
  await expect(page.getByRole('link', { name: /^Correct / })).toHaveText(['Correct your name']);
});

test('a child who turned 18 is an adult, which the heads and guardians are told (ADR-0010 §7)', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const id = await household(accounts, account.email);
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.addChild(id, 'Kim', '2016-03-01', alex.email);
  await accounts.turnEighteen(id, 'Kim');
  await accounts.makeGrownAdults(id);

  // Alex, a guardian who isn't a head.
  await signIn(page, alex, `/households/${id}`);
  const members = page.getByRole('list', { name: 'Members' }).getByRole('listitem');
  await expect(members.filter({ hasText: 'Kim' })).toContainText('Adult');
  await page.goto(`/households/${id}/notifications`);
  const notice = page.getByRole('link', {
    name: 'Kim turned 18, so their profile is an adult’s now. Nobody has parental responsibility for them here any more.',
  });
  await expect(notice).toBeVisible();
  await expectAccessible(page, 'notifications');
  await notice.click();
  await expect(page).toHaveURL(`/households/${id}`);

  // By nobody, and without saying that it was a birthday (ADR-0018 §5, clarification).
  await page.goto(`/households/${id}/activity`);
  await expect(page.getByText('Kim is an adult in the household now.')).toBeVisible();
  await expectAccessible(page, 'activity');

  await page.goto('/notification-settings');
  await expect(page.getByText('A child turned 18')).toBeVisible();
  await expectAccessible(page, 'notification settings');
});
