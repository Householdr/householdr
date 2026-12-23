import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';
import { household } from './sign-up';

// Someone with an account and no household starts one, such as after leaving another (ADR-0018 §4),
// with the fields of the first step of onboarding (ADR-0007 §2).

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true });
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('starts a household of their own from the start page', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      await signIn(page, account, '/');
      if (javaScriptEnabled) await expectAccessible(page, 'no household');
      await page.getByRole('link', { name: 'Start a household' }).click();
      await expect(page).toHaveURL('/households/new');
      await expect(page).toHaveTitle('Start a household · Householdr');
      await expect(page.getByLabel('Your name')).not.toHaveValue('');
      if (javaScriptEnabled) await expectAccessible(page, 'form');

      // Spaces get past the browser's check, not the server's (CODE-12).
      await page.getByLabel('Household name').fill('   ');
      await page.getByLabel('Country').selectOption({ label: 'Belgium' });
      await page.getByLabel('Your name').fill('Alex');
      await page.getByRole('checkbox', { name: 'I accept the terms' }).check();
      const adult = page.getByRole('checkbox', { name: 'I am 18 or older' });
      await adult.check();
      const create = page.getByRole('button', { name: 'Create the household' });
      await create.click();
      // Without JavaScript, the country's time zones come with this answer too.
      const summary = page.getByRole('region', { name: 'Creating the household didn’t work' });
      await expect(summary).toContainText('Enter the household’s name, up to 100 characters.');
      await expect(page.getByLabel('Your name')).toHaveValue('Alex');
      await expect(adult).toBeChecked();
      await expect(page.getByLabel('Time zone')).toHaveValue('Europe/Brussels');
      if (javaScriptEnabled) {
        await expect(summary).toBeFocused();
        await expectAccessible(page, 'refused');
      }

      await page.getByLabel('Household name').fill('Birch Court');
      await create.click();
      await expect(page).toHaveURL(household);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Birch Court');
      await expect(page.getByRole('list', { name: 'Members' }).getByRole('listitem')).toHaveText([
        /Alex \(you\)\s*Head/,
      ]);
      // Only someone without a household starts one here.
      await page.goto('/households/new');
      await expect(page).toHaveURL(household);
    });

    test('says that it needs two factors first (ADR-0010 §3)', async ({ page, account }) => {
      await signIn(page, account, '/');
      await page.getByRole('link', { name: 'Start a household' }).click();
      await expect(page.getByText('heads sign in with two factors')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create the household' })).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page);
      await page.getByRole('link', { name: 'Go to the security page' }).click();
      await expect(page).toHaveURL('/security');
    });
  });
}
