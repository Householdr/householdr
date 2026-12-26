import type { Page } from '@playwright/test';
import { expect, expectAccessible, forceFlags, lowLinks, signIn, test } from './fixtures';

// Inviting a co-guardian, who accepts, and stepping down (ADR-0010 §9, ADR-0018 §6).

const flags = {
  ...{ 'sign-in': true, onboarding: true, passkeys: true, 'two-factor': true },
  'children-accounts': true,
};

/**
 * The page fits 320 px, also with text at 200% (UI-16), its links are easy to tap (UI-8), and it has
 * no accessibility problems.
 */
async function expectFits(page: Page, state: string) {
  await expectAccessible(page, state);
  for (const size of ['200%', '100%']) {
    const { scrollWidth, clientWidth } = await page.evaluate((fontSize) => {
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
    }, size);
    expect(scrollWidth, `${state}, text at ${size}`).toBe(clientWidth);
  }
  expect(await lowLinks(page), `${state}, links`).toEqual([]);
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a guardian invites another, who accepts, and steps down', async ({
      page,
      context,
      baseURL,
      browser,
      accounts,
      account,
    }) => {
      const fits = (which: Page, state: string) =>
        javaScriptEnabled ? expectFits(which, state) : Promise.resolve();
      const other = { ...account, email: `other-${account.email}` };
      await accounts.add(other);
      for (const { email } of [account, other]) await accounts.addSecondFactor(email);
      const household = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addChildAccount(account.email, ['Firefox'], { household });
      await forceFlags(context, baseURL, flags);
      await page.setViewportSize({ width: 320, height: 800 });
      await signIn(page, account, `/households/${household}`);
      await page.goto('/children');
      await expect(page).toHaveTitle('Your children · Householdr');
      await expect(page.getByText(/^Parents or guardians: .+ \(you\)$/)).toBeVisible();
      await expect(page.getByRole('link', { name: 'Stop looking after' })).toHaveCount(0);

      await page.getByRole('link', { name: 'Invite a parent or guardian' }).click();
      await expect(page).toHaveTitle('Mia’s parents or guardians · Householdr');
      const make = page.getByRole('button', { name: 'Make an invitation link' });
      await make.focus();
      await page.keyboard.press('Enter');
      const field = page.getByLabel('Invitation link', { exact: true });
      await expect(field).toBeFocused();
      const link = await field.inputValue();
      await expect(page.getByRole('img', { name: 'QR code' })).toBeVisible();
      await fits(page, 'the link');

      const second = await browser.newContext({ baseURL, javaScriptEnabled });
      await forceFlags(second, baseURL, flags);
      const theirs = await second.newPage();
      await theirs.setViewportSize({ width: 320, height: 800 });
      await theirs.goto(link);
      await expect(theirs).toHaveURL('/guardian-invitation');
      await expect(theirs.getByText('Mia')).toHaveCount(0);
      await fits(theirs, 'invited, signed out');
      await theirs.getByRole('link', { name: 'Sign in' }).click();
      await theirs.getByLabel('E-mail address').fill(other.email);
      await theirs.getByLabel('Password').fill(other.password);
      await theirs.getByRole('button', { name: 'Sign in', exact: true }).click();
      await theirs.getByLabel('Code from your authenticator app').fill(await accounts.appCode());
      await theirs.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(theirs).toHaveURL('/');
      await theirs.goto(link);
      await expect(theirs.getByRole('heading', { name: 'Look after Mia’s account' })).toBeVisible();
      await expect(theirs.getByText('Ash Lane')).toHaveCount(0);
      const accept = theirs.getByRole('button', { name: 'Accept' });
      await accept.click();
      await expect(theirs.getByRole('link', { name: 'Tick the box to agree.' })).toBeVisible();
      await fits(theirs, 'not agreed yet');
      await theirs.getByLabel('I have parental responsibility').check();
      await accept.click();
      // Every test account is called Robin.
      const both = /Robin and Robin \(you\)|Robin \(you\) and Robin/;
      const theirStatus = theirs.getByRole('status').filter({ hasText: /./ });
      await expect(theirStatus).toHaveText('You now look after the account too.');
      await expect(theirs.getByText(/^Parents or guardians: /)).toContainText(both);
      await expect(theirs.getByText('Ash Lane')).toHaveCount(0);
      await fits(theirs, 'their child');

      await page.goto('/children');
      await expect(page.getByText(/^Parents or guardians: /)).toContainText(both);
      await page.getByRole('link', { name: 'Stop looking after the account' }).click();
      await expect(page).toHaveTitle('Stop looking after Mia’s account · Householdr');
      await fits(page, 'stepping down');
      await page.getByRole('button', { name: 'Stop looking after the account' }).click();
      const status = page.getByRole('status').filter({ hasText: /./ });
      await expect(status).toHaveText('You no longer look after the account.');
      await expect(page.getByRole('region', { name: 'Mia' })).toHaveCount(0);

      // The last one can't, and the used link is worth nothing.
      await theirs.reload();
      await expect(theirs.getByRole('link', { name: 'Stop looking after' })).toHaveCount(0);
      await page.goto(link);
      await expect(page.getByText('expired or was used already')).toBeVisible();
      await second.close();
    });
  });
}

test('a guardian without two factors finds the way to step down', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  const other = { ...account, email: `other-${account.email}` };
  await accounts.add(other);
  await accounts.addChildAccount(account.email, ['Firefox'], { others: [other.email] });
  await forceFlags(context, baseURL, flags);
  await page.setViewportSize({ width: 320, height: 800 });
  await signIn(page, account, '/');
  await page.goto('/children');
  await expect(page.getByRole('heading', { name: 'Mia' })).toHaveCount(0);
  await expect(page.getByText('once you turn on two-factor authentication')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Security', exact: true })).toBeVisible();
  await expectFits(page, 'without two factors');
  await page.getByRole('link', { name: 'Stop looking after Mia’s account' }).click();
  await page.getByRole('button', { name: 'Stop looking after the account' }).click();
  const status = page.getByRole('status').filter({ hasText: /./ });
  await expect(status).toHaveText('You no longer look after the account.');
});

test('revoking the link, or being asked to confirm it’s you, leaves the focus there (UI-7)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  await accounts.addChildAccount(account.email, []);
  await forceFlags(context, baseURL, flags);
  await signIn(page, account, '/');
  await page.goto('/children');
  await page.getByRole('link', { name: 'Invite a parent or guardian' }).click();
  const heading = page.getByRole('heading', { name: 'Invite a parent or guardian' });
  const make = page.getByRole('button', { name: 'Make an invitation link' });
  await make.click();
  await page.getByRole('button', { name: 'Revoke the link' }).press('Enter');
  await expect(page.getByRole('status').filter({ hasText: /./ })).toBeVisible();
  await expect(heading).toBeFocused();
  await accounts.signedInLongAgo(account.email);
  await make.press('Enter');
  await expect(page.getByRole('link', { name: 'Confirm it’s you' })).toBeVisible();
  await expect(heading).toBeFocused();
});
