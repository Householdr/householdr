import type { Page } from '@playwright/test';
import {
  expect,
  expectAccessible,
  forceFlags,
  openBarMenu,
  signIn,
  test,
  withAuthenticator,
} from './fixtures';
import { privacyUrl } from './global-setup';
import { create, fillIn, household, openSignUpLink, passRecoveryCodes } from './sign-up';

// How the app works, once a new account has its recovery codes, and later from the household's page
// (ADR-0007 §5), behind the walkthrough flag (CODE-20). Someone who joins through an invitation gets
// it too: see invitations.e2e.ts.

/** What opens or folds a section. */
const sectionOf = (page: Page, title: string) =>
  page.locator('summary').filter({ has: page.getByRole('heading', { name: title }) });

const flags = { 'sign-in': true, onboarding: true, passkeys: true, walkthrough: true };

// A browser in Brussels: its time zone is all the sign-up page uses to fill in the country.
test.use({ timezoneId: 'Europe/Brussels' });

test('isn’t there while its flag is off', async ({ page, context, baseURL, accounts, account }) => {
  await forceFlags(context, baseURL, { ...flags, walkthrough: false });
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  const bar = await openBarMenu(page);
  await expect(bar.getByRole('link', { name: 'Your account' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'How it works' })).toHaveCount(0);
  expect((await page.goto('/how-it-works'))?.status()).toBe(404);
});

test('a new head reads it once, then sets up their household', async ({
  page,
  context,
  baseURL,
}) => {
  await forceFlags(context, baseURL, flags);
  await withAuthenticator(page);
  await openSignUpLink(page);
  await fillIn(page);
  await create(page).click();
  await passRecoveryCodes(page);
  await expect(page).toHaveURL('/how-it-works');
  await expect(page).toHaveTitle('How it works · Householdr');
  await expect(page.getByRole('heading')).toHaveText([
    'How Householdr works',
    'The plan',
    'Points and balances',
    'What’s hard for you',
    'Your privacy',
    'On an iPhone or iPad',
  ]);
  await expect(
    page.getByRole('link', { name: 'Read the privacy policy (opens in a new tab)' }),
  ).toHaveAttribute('href', privacyUrl);
  await expectAccessible(page, 'how it works');

  // To pass at once, or after reading.
  await expect(page.getByRole('link', { name: 'To your household' })).toHaveCount(2);
  await page.getByRole('link', { name: 'To your household' }).last().click();
  await expect(page).toHaveURL(household);
  await page.goto('/');
  await expect(page).toHaveURL(household);
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a child finds it on their household’s page, in simpler words', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }, testInfo) => {
      await forceFlags(context, baseURL, flags);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      const sam = {
        email: `${testInfo.testId}-sam@example.org`,
        password: 'correct horse battery staple',
      };
      await accounts.add(sam);
      await accounts.addMember(sam.email, id, 'Sam', 'child');
      await signIn(page, sam, `/households/${id}`);
      await (await openBarMenu(page)).getByRole('link', { name: 'How it works' }).click();
      await expect(page).toHaveURL('/how-it-works');
      await expect(page.getByText('Every week there’s a plan')).toBeVisible();
      const points = page.getByText('Nobody gets punished: you catch up later.');
      await expect(points).toBeHidden();
      await sectionOf(page, 'Points and balances').click();
      await expect(points).toBeVisible();
      await expect(page.getByText('Missing a task is never punished')).toHaveCount(0);
      // They have one home, and run their account themselves.
      await expect(page.getByText('two homes')).toHaveCount(0);
      await expect(page.getByText('looks after your account')).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'for a child');
      await page.getByRole('link', { name: 'To your household' }).first().click();
      await expect(page).toHaveURL(`/households/${id}`);
    });

    test('its sections open by keyboard, from a link and on paper; only the first is open at first', async ({
      page,
      context,
      baseURL,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      await signIn(page, account, '/');
      await page.goto('/how-it-works');
      const plan = page.getByText('Every week, the app shares out the tasks fairly.');
      const points = page.getByText('Missing a task is never punished');
      const privacy = page.getByText('It has no ads and doesn’t track you.');
      await expect(plan).toBeVisible();
      await expect(points).toBeHidden();
      await expect(privacy).toBeHidden();
      // What the privacy policy says is never folded away (ADR-0012 §9).
      await expect(page.getByRole('link', { name: 'Read the privacy policy' })).toBeVisible();

      await sectionOf(page, 'Points and balances').focus();
      await page.keyboard.press('Enter');
      await expect(points).toBeVisible();
      await expect(plan).toBeVisible();

      await page.emulateMedia({ media: 'print' });
      await expect(privacy).toBeVisible();
      await page.emulateMedia({ media: 'screen' });
      await expect(privacy).toBeHidden();

      // From another page, and within this one.
      await page.goto('/security');
      await page.goto('/how-it-works#privacy');
      await expect(privacy).toBeInViewport();
      await expect(sectionOf(page, 'Your privacy')).toBeInViewport();
      await expect(points).toBeHidden();
      await page.goto('/how-it-works#comparisons');
      await expect(page.getByText('The app shows you two tasks')).toBeInViewport();
      if (javaScriptEnabled) await expectAccessible(page, 'every kind of section');
    });
  });
}
