import {
  addOn,
  expect,
  expectAccessible,
  forceFlags,
  lowLinks,
  openBarMenu,
  signIn,
  stepUp,
  test,
} from './fixtures';
import { privacyUrl } from './global-setup';

// Where a signed-in account starts: its household, or the list of them (ADR-0005 §1), and a
// household's page, for its members only (ADR-0017 §2). Behind onboarding's flag (CODE-20).

/**
 * The date `years` years ago in Brussels, the test households' time zone: far enough from an 18th
 * birthday that the day the tests run on doesn't matter (TEST-2); the boundaries are unit-tested.
 */
const yearsAgo = (years: number) =>
  Temporal.Now.plainDateISO('Europe/Brussels').subtract({ years }).toString();

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true });
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('signs in to the account’s household, which shows its members', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await expect(page).toHaveTitle('Ash Lane · Householdr');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ash Lane');
      await expect(page.getByRole('list', { name: 'Members' }).getByRole('listitem')).toHaveText([
        /Robin \(you\)\s*Head/,
      ]);
      // Adding members waits for a second factor (ADR-0010 §3).
      await expect(page.getByRole('main').locator('summary')).toHaveCount(0);
      // So does setting it up, which has no menu (ADR-0011 §2, clarification).
      await expect(page.getByRole('navigation', { name: 'Main menu' })).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page);
      await (await openBarMenu(page)).getByRole('link', { name: 'Security' }).click();
      await expect(page).toHaveURL('/security');
    });

    test('a head adds an adult, and is asked to let them know', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      if (javaScriptEnabled) await expectAccessible(page);
      await addOn(page, 'An adult');
      const form = page.getByRole('main');
      await form.getByLabel('Name').fill('Sam');
      await form.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(form.getByRole('status')).toHaveText(
        'Sam is added. Let them know: once they join with an account of their own, they can see or download everything recorded about them.',
      );
      await expect(form.getByLabel('Name')).toHaveValue('');
      if (javaScriptEnabled) await expectAccessible(page, 'adult added');
      await stepUp(page, 'Household');
      await expect(page.getByRole('list', { name: 'Members' }).getByRole('listitem')).toHaveText([
        /Robin \(you\)\s*Head/,
        /Sam\s*Adult/,
      ]);
    });

    test('says when a name won’t do, and keeps it', async ({ page, accounts, account }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      // Spaces get past the browser's check, not the server's (CODE-12).
      await addOn(page, 'An adult');
      const form = page.getByRole('main');
      await form.getByLabel('Name').fill('   ');
      await form.getByRole('button', { name: 'Add', exact: true }).click();
      const summary = page.getByRole('region', { name: 'Adding didn’t work' });
      await expect(summary).toHaveText(/Enter their name, up to 100 characters\./);
      await expect(summary).toBeFocused();
      await expect(form.getByLabel('Name')).toHaveAttribute('aria-invalid', 'true');
      await expect(form.getByLabel('Name')).toHaveValue('   ');
      await stepUp(page, 'Household');
      await expect(page.getByRole('list', { name: 'Members' }).getByRole('listitem')).toHaveCount(
        1,
      );
      if (javaScriptEnabled) await expectAccessible(page, 'name refused');
    });

    test('a head adds a child, confirming their parental responsibility', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await addOn(page, 'A child');
      const form = page.getByRole('main');
      // Someone without parental responsibility is pointed to a parent (ADR-0007 §2).
      await expect(form).toContainText(
        'If you don’t have it, as a step-parent may not, invite one of the child’s parents to add them instead.',
      );
      const consent = form.getByRole('checkbox', {
        name: 'I have parental responsibility for this child, and I want to add a profile for them.',
      });
      // Never ticked for them (PRIN-14).
      await expect(consent).not.toBeChecked();
      await form.getByLabel('Name').fill('Kim');
      await form.getByLabel('Birth date').fill(yearsAgo(8));
      await consent.check();
      await form.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(form.getByRole('status')).toHaveText(
        'Kim is added. Let them know, in words they understand: once they have an account of their own, they can see or download everything recorded about them.',
      );
      await expect(form.getByLabel('Name')).toHaveValue('');
      await expect(form.getByLabel('Birth date')).toHaveValue('');
      await expect(consent).not.toBeChecked();
      if (javaScriptEnabled) {
        // The next Tab carries on from what was done, not from the top of the page (UI-7).
        await expect(form.getByRole('status')).toBeFocused();
        await expectAccessible(page, 'child added');
      }
      await stepUp(page, 'Household');
      await expect(page.getByRole('list', { name: 'Members' }).getByRole('listitem')).toHaveText([
        /Robin \(you\)\s*Head/,
        /Kim\s*Child/,
      ]);
    });

    test('says what a child’s profile needs, and keeps what was entered', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await addOn(page, 'A child');
      const form = page.getByRole('main');
      const consent = form.getByRole('checkbox');
      // Spaces and an adult's birth date get past the browser's checks, not the server's
      // (CODE-12, ADR-0010 §7).
      const born = yearsAgo(30);
      await form.getByLabel('Name').fill('   ');
      await form.getByLabel('Birth date').fill(born);
      await consent.check();
      await form.getByRole('button', { name: 'Add', exact: true }).click();
      const summary = page.getByRole('region', { name: 'Adding didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveText([
        'Enter their name, up to 100 characters.',
        'They’re 18 or older: add them as an adult instead.',
      ]);
      expect(await lowLinks(page)).toEqual([]);
      const birthDate = form.getByLabel('Birth date');
      await expect(form.getByLabel('Name')).toHaveAttribute('aria-invalid', 'true');
      await expect(birthDate).toHaveAttribute('aria-invalid', 'true');
      await expect(birthDate).toHaveAccessibleDescription(
        'They’re 18 or older: add them as an adult instead.',
      );
      await expect(form.getByLabel('Name')).toHaveValue('   ');
      await expect(birthDate).toHaveValue(born);
      await expect(consent).toBeChecked();
      await stepUp(page, 'Household');
      await expect(page.getByRole('list', { name: 'Members' }).getByRole('listitem')).toHaveCount(
        1,
      );
      if (javaScriptEnabled) await expectAccessible(page, 'child refused');
    });
  });
}

test('whoever goes on elsewhere while a form is on its way keeps the focus there (UI-7)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await addOn(page, 'An adult');
  const answer = Promise.withResolvers<undefined>();
  await page.route('**/members/new/adult', async (route) => {
    await answer.promise;
    await route.continue();
  });
  const adult = page.getByRole('main');
  await adult.getByLabel('Name').fill('Alex');
  await adult.getByRole('button', { name: 'Add', exact: true }).click();
  const next = page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link');
  await next.focus();
  answer.resolve(undefined);
  await expect(adult.getByRole('status')).toContainText('Alex');
  await expect(next).toBeFocused();
});

test('whoever opens the menu while something finishes keeps it open (UI-7)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await addOn(page, 'An adult');
  const answer = Promise.withResolvers<undefined>();
  await page.route('**/members/new/adult', async (route) => {
    await answer.promise;
    await route.continue();
  });
  const adult = page.getByRole('main');
  await adult.getByLabel('Name').fill('Alex');
  await adult.getByRole('button', { name: 'Add', exact: true }).click();
  const bar = await openBarMenu(page);
  answer.resolve(undefined);
  await expect(adult.getByRole('status')).toContainText('Alex');
  await expect(bar.locator('summary')).toBeFocused();
  await expect(bar.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
});

test('lists the households of an account in several', async ({ page, accounts, account }) => {
  const birch = await accounts.addHousehold(account.email, 'Birch Court');
  await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, '/');
  await expect(page).toHaveTitle('Your households · Householdr');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your households');
  await expect(page.getByRole('listitem')).toHaveText([/Ash Lane\s*Head/, /Birch Court\s*Head/]);
  await expectAccessible(page);
  await page.getByRole('link', { name: 'Birch Court' }).click();
  await expect(page).toHaveURL(`/households/${birch}`);
});

test('says when the account is in no household', async ({ page, account }) => {
  await signIn(page, account, '/');
  await expect(page.getByText('You’re not in a household.')).toBeVisible();
  await expectAccessible(page);
});

test('a household is not found for anyone outside it', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const other = { email: `${testInfo.testId}-other@example.org`, password: account.password };
  await accounts.add(other);
  const theirs = await accounts.addHousehold(other.email, 'Cedar Row');
  await signIn(page, account, '/');
  expect((await page.goto(`/households/${theirs}`))?.status()).toBe(404);
  expect((await page.goto(`/households/${crypto.randomUUID()}`))?.status()).toBe(404);
});

test('the links to a household’s other pages are all easy to tap (UI-8)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true, walkthrough: true });
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  const links = page
    .getByRole('navigation', { name: 'More about the household' })
    .getByRole('link');
  await expect(links.filter({ hasText: 'Activity' })).toBeVisible();
  const small = await links.evaluateAll((all) =>
    all
      .filter((link) => link.getBoundingClientRect().height < 44)
      .map((link) => link.textContent.trim()),
  );
  expect(small).toEqual([]);
});

test('after adding someone, a head can copy the privacy policy’s link to pass it on (ADR-0012 §9)', async ({
  page,
  context,
  accounts,
  account,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await addOn(page, 'An adult');
  const link = page.getByLabel('Link to the privacy policy');
  await expect(link).toHaveCount(0);

  const adult = page.getByRole('main');
  await adult.getByLabel('Name').fill('Sam');
  await adult.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(adult.getByText(/^Pass the privacy policy on to Sam today: /)).toBeVisible();
  await expect(link).toHaveValue(privacyUrl);
  await expectAccessible(page, 'policy to pass on');
  await adult.getByRole('button', { name: 'Copy the link' }).click();
  await expect(adult.getByText('The link is copied.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(privacyUrl);

  // For a child too.
  await stepUp(page, 'Household');
  await addOn(page, 'A child');
  const child = page.getByRole('main');
  await child.getByLabel('Name').fill('Kim');
  await child.getByLabel('Birth date').fill(yearsAgo(8));
  await child.getByRole('checkbox').check();
  await child.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(child.getByText(/^Pass the privacy policy on to Kim today: /)).toBeVisible();
  await expect(link).toHaveValue(privacyUrl);
});
