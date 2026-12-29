import { totpCode } from '@householdr/auth/testing';
import { expect, expectAccessible, forceFlags, openBarMenu, signIn, test } from './fixtures';
import { household } from './sign-up';

// Someone with an account starts a household, such as after leaving another (ADR-0018 §4) or next to
// one they are in (ADR-0005 §1), with the fields of the first step of onboarding (ADR-0007 §2).

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, { 'sign-in': true, 'two-factor': true, onboarding: true });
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
    });

    test('an adult in one household starts another, and gets from one to the other', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      const robin = `${testInfo.testId}-robin@example.org`;
      await accounts.add({ email: robin, password: account.password });
      const parents = await accounts.addHousehold(robin, 'Ash Lane');
      await accounts.addMember(account.email, parents, 'Alex');
      await accounts.addSecondFactor(account.email);
      await signIn(page, account, `/households/${parents}`);

      // The start page goes straight to an only household, so the way there is the account's page.
      await (await openBarMenu(page)).getByRole('link', { name: 'Your account' }).click();
      const start = page.getByRole('link', { name: 'Start a household' });
      await expect(start).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'account');
      await start.click();
      await page.getByLabel('Household name').fill('Birch Court');
      await page.getByLabel('Country').selectOption({ label: 'Belgium' });
      await page.getByLabel('Your name').fill('Alex');
      await page.getByRole('checkbox', { name: 'I accept the terms' }).check();
      await page.getByRole('checkbox', { name: 'I am 18 or older' }).check();
      const create = page.getByRole('button', { name: 'Create the household' });
      if (!javaScriptEnabled) {
        // Without JavaScript, the country's time zones come with the server's answer.
        await create.click();
        await expect(page.getByLabel('Time zone')).toHaveValue('Europe/Brussels');
      }
      // A double tap is one household (ADR-0019 §6).
      await create.dblclick();

      // Its own setup, from the members on (ADR-0007 §2).
      await expect(page).toHaveURL(household);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Birch Court');
      const own = new URL(page.url()).pathname;
      const goOn = page.getByRole('button', { name: 'Continue', exact: true });
      await goOn.click();
      await page.getByRole('link', { name: 'Skip these questions' }).click();
      await page.getByRole('button', { name: 'Add the tasks' }).click();
      await expect(page).toHaveURL(/\/tasks\/calendar\?added=\d+$/);
      await goOn.click();
      // Alone there, so who does what is passed over (ADR-0036 §2).
      await expect(page).toHaveURL(`${own}/start`);
      await page.getByRole('radio', { name: /^Start on / }).check();
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await expect(page).toHaveURL(`${own}?started`);

      // From one to the other, through the list of both.
      await (await openBarMenu(page)).getByRole('link', { name: 'Your account' }).click();
      await page.getByRole('link', { name: 'Back to your households' }).click();
      await expect(page).toHaveURL('/');
      const both = page.getByRole('listitem');
      await expect(both).toHaveCount(2);
      await expect(both.filter({ hasText: 'Ash Lane' })).toContainText('Adult');
      await expect(both.filter({ hasText: 'Birch Court' })).toContainText('Head');
      await expect(start).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'both households');
      await page.getByRole('link', { name: 'Ash Lane' }).click();
      await expect(page).toHaveURL(`/households/${parents}`);
      const members = page.getByRole('list', { name: 'Members' }).getByRole('listitem');
      await expect(members).toHaveText([/Robin\s*Head/, /Alex \(you\)\s*Adult/]);
    });

    test('says that it needs two factors first (ADR-0010 §3)', async ({ page, account }) => {
      await signIn(page, account, '/');
      await page.getByRole('link', { name: 'Start a household' }).click();
      await expect(
        page.getByText('a head with a password also has two-factor authentication on'),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create the household' })).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page);
      await page.getByRole('link', { name: 'Go to the security page' }).click();
      await expect(page).toHaveURL('/security');

      // Once it is on, the way back leads to the household's form.
      const twoFactor = page.getByRole('region', { name: 'Two-factor authentication' });
      await twoFactor.getByRole('button', { name: 'Turn on two-factor authentication' }).click();
      const key = ((await twoFactor.getByRole('code').textContent()) ?? '').replaceAll(' ', '');
      await twoFactor.getByLabel('Code from the app').fill(totpCode(key));
      await twoFactor.getByLabel('Your current password').fill(account.password);
      await twoFactor.getByRole('button', { name: 'Turn on', exact: true }).click();
      await expect(twoFactor.getByRole('status')).toHaveText('Two-factor authentication is on.');
      await page.getByRole('link', { name: 'Back to your households' }).click();
      await expect(page).toHaveURL('/');
      await page.getByRole('link', { name: 'Start a household' }).click();
      await expect(page.getByRole('button', { name: 'Create the household' })).toBeVisible();
    });
  });
}
