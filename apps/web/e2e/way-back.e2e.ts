import {
  addPasskeyOnPage,
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  signIn,
  signInWithForm,
  test,
  withAuthenticator,
} from './fixtures';

// The page someone wanted is where signing in leads, whichever way they sign in (ADR-0010 §2,
// clarification).

const flags = {
  'sign-in': true,
  onboarding: true,
  passkeys: true,
  'two-factor': true,
  'password-reset': true,
};

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a password and a second factor lead back to the plan', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      const plan = `/households/${id}/plan`;
      await page.goto(plan);
      await expect(page).toHaveURL(`/sign-in?next=${plan}`);
      if (javaScriptEnabled) await expectAccessible(page, 'signing in on the way to a page');

      // With the keyboard, after a mistake that keeps the way back.
      await page.getByLabel('E-mail address').fill(account.email);
      await page.getByLabel('Password').fill('not the password');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('region', { name: 'Signing in didn’t work' })).toBeFocused();
      await page.getByLabel('Password').fill(account.password);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(`/sign-in/two-factor?next=${plan}`);
      await page.getByRole('link', { name: 'Start again' }).click();
      await expect(page).toHaveURL(`/sign-in?next=${plan}`);
      await page.getByLabel('E-mail address').fill(account.email);
      await page.getByLabel('Password').fill(account.password);
      await page.keyboard.press('Enter');
      await page.getByText('Use a recovery code instead').click();
      await page
        .getByLabel('Recovery code')
        .fill(await accounts.oneMoreRecoveryCode(account.email));
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(plan);
    });

    test('a recovery code and a new password lead back to the page', async ({
      page,
      accounts,
      account,
    }) => {
      const code = await accounts.leaveOneRecoveryCode(account.email);
      await page.goto('/notification-settings');
      await page.getByRole('link', { name: 'Forgot your password?' }).click();
      await page.getByRole('link', { name: 'Can’t read your e-mail? Use a recovery code' }).click();
      // The page before it asks for an e-mail address too.
      await expect(page).toHaveURL('/recovery-code?next=/notification-settings');
      await page.getByLabel('E-mail address').fill(account.email);
      await page.getByLabel('Recovery code').fill(code);
      await page.getByRole('button', { name: 'Continue' }).click();
      const password = `a new password for ${test.info().project.name}`;
      await page.getByLabel('New password').fill(password);
      await page.getByRole('button', { name: 'Save the new password' }).click();
      // It was the last one, so ten new ones come first.
      await page.getByRole('link', { name: 'Continue' }).click();
      await expect(page.getByRole('status')).toContainText('password');
      await page.getByLabel('E-mail address').fill(account.email);
      await page.getByLabel('Password').fill(password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page).toHaveURL('/notification-settings');
    });
  });
}

test('a passkey leads back to the page', async ({ page, account }) => {
  await withAuthenticator(page);
  await signInWithForm(page, account, '/');
  await page.goto('/security');
  await addPasskeyOnPage(page, account.password);
  await page.getByRole('contentinfo').getByRole('button', { name: 'Sign out' }).click();
  // Signing out itself leads nowhere.
  await expect(page).toHaveURL('/sign-in');
  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page).toHaveURL('/account');
});

test('a passkey leads back to where setting up a household resumes, which has no page itself', async ({
  page,
  accounts,
  account,
}) => {
  await withAuthenticator(page);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signInWithForm(page, account, `/households/${id}`);
  await page.goto('/security');
  await addPasskeyOnPage(page, account.password);
  await page.getByRole('contentinfo').getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/sign-in');
  // Where “Continue setting up” leads: it only sends on, to the step it is at.
  await page.goto(`/households/${id}/setup`);
  await expect(page).toHaveURL(`/sign-in?next=/households/${id}/setup`);
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page).toHaveURL(`/households/${id}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ash Lane');
});

test('a device approved on another one goes on to the page', async ({ page, browser, account }) => {
  await signIn(page, account, '/');
  const laptop = await deviceOf(browser, 'laptop', flags);
  try {
    const asking = await laptop.newPage();
    await asking.goto('/account');
    await asking.getByRole('link', { name: 'Sign in with another device' }).click();
    await asking.getByRole('button', { name: 'Show a code' }).click();
    const code = (await asking.getByRole('code').textContent()) ?? '';
    await page.goto('/approve-device');
    await page.getByLabel('Code on the new device').fill(code);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Approve this device' }).click();
    await expect(asking.getByRole('heading', { name: 'You’re signed in' })).toBeVisible({
      timeout: 15_000,
    });
    await asking.getByRole('link', { name: 'Continue' }).click();
    await expect(asking).toHaveURL('/account');
  } finally {
    await laptop.close();
  }
});

test('the page still decides who may see it, and no address leads elsewhere', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addSecondFactor(alex.email);
  const plan = `/households/${await accounts.addHousehold(alex.email, 'Elm Lane')}/plan`;
  await page.goto(plan);
  await page.getByLabel('E-mail address').fill(account.email);
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('You can’t open this page');

  await page.context().clearCookies({ name: /session/ });
  await page.goto(`/sign-in?next=${encodeURIComponent('//example.com')}`);
  await page.getByLabel('E-mail address').fill(account.email);
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL('/');
});
