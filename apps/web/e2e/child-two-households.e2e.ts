import type { Page } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, lowLinks, signIn, test } from './fixtures';

// A child's account in the households of both parents (ADR-0010 §9, ADR-0018 §6): each parent and the
// child have a browser of their own.

const flags = {
  ...{ 'sign-in': true, onboarding: true, passkeys: true },
  'children-accounts': true,
};

/** The birth date of a child below every country's consent age, `days` later. */
const nineYearsAgo = (days = 0) =>
  Temporal.Now.plainDateISO().subtract({ years: 9 }).add({ days }).toString();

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

const status = (page: Page) => page.getByRole('status').filter({ hasText: /./ });

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('the other parent links the account, and the child opens both households', async ({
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
      const birthDate = nineYearsAgo();
      const ash = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addChildAccount(account.email, [], { household: ash, birthDate });
      const elm = await accounts.addHousehold(other.email, 'Elm Street');
      await accounts.addChild(elm, 'Mia', birthDate, other.email);
      await forceFlags(context, baseURL, flags);

      // The child's own device, which Ash Lane's parent approves.
      const tablet = await deviceOf(browser, 'tablet', flags, { javaScriptEnabled });
      const childs = await tablet.newPage();
      await childs.goto('/sign-in/device?child');
      await childs.getByRole('button', { name: 'Show a code' }).click();
      const code = (await childs.getByRole('code').textContent()) ?? '';
      await signIn(page, account, `/households/${ash}`);
      await page.goto('/approve-device');
      await page.getByLabel('Code on the new device').fill(code);
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('radio', { name: 'Mia' }).check();
      await page.getByRole('button', { name: 'Approve this device' }).click();
      await expect(page.getByText('shows the child’s name')).toBeVisible();
      if (!javaScriptEnabled) await childs.getByRole('button', { name: 'continue' }).click();
      await expect(childs.getByText('the account of Mia')).toBeVisible({ timeout: 15_000 });

      // Elm Street's parent has nothing to link until they look after the account too.
      const second = await deviceOf(browser, 'other', flags, { javaScriptEnabled });
      const theirs = await second.newPage();
      await theirs.setViewportSize({ width: 320, height: 800 });
      await signIn(theirs, other, `/households/${elm}`);
      await theirs.getByRole('link', { name: 'Correct Mia’s profile' }).click();
      await expect(theirs.getByRole('link', { name: 'Set up a device for Mia' })).toBeVisible();
      const toLink = theirs.getByRole('link', { name: 'Link an existing account to Mia' });
      await expect(toLink).toHaveCount(0);
      const profile = theirs.url();
      await page.goto('/children');
      await page.getByRole('link', { name: 'Invite a parent or guardian' }).click();
      await page.getByRole('button', { name: 'Make an invitation link' }).click();
      await theirs.goto(await page.getByLabel('Invitation link', { exact: true }).inputValue());
      await theirs.getByLabel('I have parental responsibility').check();
      await theirs.getByRole('button', { name: 'Accept' }).click();
      await expect(status(theirs)).toHaveText('You now look after the account too.');

      await theirs.goto(profile);
      await toLink.click();
      await expect(theirs).toHaveTitle('Link Mia’s account · Elm Street · Householdr');
      await expect(theirs.getByText('Ash Lane')).toHaveCount(0);
      await expect(theirs.getByRole('radio', { checked: true })).toHaveCount(0);
      await fits(theirs, 'linking');
      await theirs.getByRole('radio', { name: 'Mia' }).focus();
      await theirs.keyboard.press('Space');
      await theirs.getByRole('button', { name: 'Link this account' }).focus();
      await theirs.keyboard.press('Enter');
      await expect(status(theirs)).toHaveText('The account is linked.');
      // Back on the page, there is nothing left to link.
      await theirs.goto(`${profile}/link-account`);
      await expect(theirs).toHaveURL(`/households/${elm}`);

      // Each parent reads the name of their own household only.
      for (const [parent, own, others] of [
        [page, 'Ash Lane', 'Elm Street'],
        [theirs, 'Elm Street', 'Ash Lane'],
      ] as const) {
        await parent.goto('/children');
        await expect(parent.getByRole('heading', { name: 'Mia' })).toContainText(own);
        await expect(parent.getByText(others)).toHaveCount(0);
      }

      await childs.goto('/');
      const households = childs.getByRole('main').getByRole('listitem');
      await expect(households).toContainText(['Ash Lane', 'Elm Street']);
      await expect(childs.getByRole('link', { name: 'Start a household' })).toHaveCount(0);
      await childs.getByRole('link', { name: 'Elm Street' }).click();
      await expect(childs).toHaveURL(`/households/${elm}`);

      // Unlinking takes one household away, and leaves the other.
      await theirs.goto(`${profile}/account`);
      await theirs.getByRole('button', { name: 'Unlink this account' }).click();
      await expect(theirs).toHaveURL(`/households/${elm}?unlinked`);
      await childs.goto('/');
      await expect(childs).toHaveURL(`/households/${ash}`);
      await theirs.goto(profile);
      await expect(toLink).toBeVisible();
      await second.close();
      await tablet.close();
    });

    test('another birth date is in the way, and the page says where to correct it', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      await accounts.addChildAccount(account.email, [], { birthDate: nineYearsAgo() });
      const id = await accounts.addHousehold(account.email, 'Elm Street');
      await accounts.addChild(id, 'Mia', nineYearsAgo(1), account.email);
      await forceFlags(context, baseURL, flags);
      await page.setViewportSize({ width: 320, height: 800 });
      await signIn(page, account, `/households/${id}`);
      await page.getByRole('link', { name: 'Correct Mia’s profile' }).click();
      await page.getByRole('link', { name: 'Link an existing account to Mia' }).click();
      const mia = page.getByRole('radio', { name: 'Mia' });
      await mia.check();
      await page.getByRole('button', { name: 'Link this account' }).click();
      const summary = page.getByRole('region', { name: 'The account isn’t linked yet' });
      await expect(summary).toBeFocused();
      await expect(summary).toContainText('another birth date');
      await expect(mia).toBeChecked();
      if (javaScriptEnabled) await expectFits(page, 'refused');
      await summary.getByRole('link', { name: 'Mia’s birth date' }).click();
      await expect(page).toHaveTitle('Mia’s birth date · Householdr');
    });

    test('whoever else decides about the profile is invited first', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      const others = ['other', 'third'].map((who) => `${who}-${account.email}`);
      for (const email of others) await accounts.add({ ...account, email });
      await accounts.addSecondFactor(account.email);
      const birthDate = nineYearsAgo();
      await accounts.addChildAccount(account.email, [], { birthDate });
      const id = await accounts.addHousehold(account.email, 'Elm Street');
      await accounts.addChild(id, 'Mia', birthDate, ...others);
      await forceFlags(context, baseURL, flags);
      await page.setViewportSize({ width: 320, height: 800 });
      await signIn(page, account, `/households/${id}`);
      await page.getByRole('link', { name: 'Correct Mia’s profile' }).click();
      await page.getByRole('link', { name: 'Link an existing account to Mia' }).click();
      await page.getByRole('radio', { name: 'Mia' }).check();
      await page.getByRole('button', { name: 'Link this account' }).click();
      const summary = page.getByRole('region', { name: 'The account isn’t linked yet' });
      await expect(summary).toContainText('Invite first: another parent or guardian.');
      await expect(summary).toContainText('Don’t know who that is?');
      if (javaScriptEnabled) await expectFits(page, 'someone is missing');
      await summary.getByRole('link', { name: 'Invite a parent or guardian' }).click();
      await expect(page).toHaveTitle('Mia’s parents or guardians · Householdr');
    });
  });
}
