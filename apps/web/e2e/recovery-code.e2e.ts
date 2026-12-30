import {
  addPasskeyOnPage,
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  openRow,
  signInWithForm,
  test,
  withAuthenticator,
} from './fixtures';
import { forgetMail, mailTo, resetLink } from './mail';

// Getting back into an account with its e-mail address and a recovery code (ADR-0030 §1), behind
// the release flag of reset links (CODE-20).

const flags = { 'sign-in': true, 'password-reset': true };

test('the page isn’t there while its flag is off', async ({ page, context, baseURL }) => {
  await forceFlags(context, baseURL, { 'sign-in': true });
  expect((await page.goto('/recovery-code'))?.status()).toBe(404);
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a code gets someone back in, who chooses a new password', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      const code = await accounts.leaveOneRecoveryCode(account.email);
      await forgetMail(account.email);
      await page.goto('/forgot-password');
      await page.getByRole('link', { name: 'Can’t read your e-mail? Use a recovery code' }).click();
      await expect(page).toHaveTitle('Get back in with a recovery code · Householdr');
      if (javaScriptEnabled) await expectAccessible(page, 'recovery code');

      await page.getByLabel('E-mail address').fill(account.email);
      await page.getByLabel('Recovery code').fill('AAAA-AAAA-AAAA-AAAA');
      await page.getByRole('button', { name: 'Continue' }).click();
      const summary = page.getByRole('region', { name: 'Getting back in didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary).toContainText('The e-mail address or the recovery code is incorrect');
      await expect(page.getByLabel('E-mail address')).toHaveValue(account.email);
      if (javaScriptEnabled) await expectAccessible(page, 'wrong recovery code');

      await page.getByLabel('Recovery code').fill(code.toLowerCase());
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page).toHaveURL('/reset-password');
      const password = `a new password for ${test.info().project.name}`;
      await page.getByLabel('New password').fill(password);
      await page.getByRole('button', { name: 'Save the new password' }).click();
      // It was the last one, so ten new ones come first.
      const codes = page.getByRole('list', { name: 'Your recovery codes' });
      await expect(codes.getByRole('listitem')).toHaveCount(10);
      await page.getByRole('link', { name: 'Continue' }).click();
      await expect(page).toHaveURL('/sign-in?password=changed');
      await mailTo(
        account.email,
        'Someone got back into your Householdr account with a recovery code',
      );
      await signInWithForm(page, { ...account, password });
    });
  });
}

test('a code gets someone back in, who adds a new passkey', async ({
  page,
  browser,
  accounts,
  account,
}) => {
  const both = { ...flags, passkeys: true };
  const old = await deviceOf(browser, 'old', both);
  const there = await old.newPage();
  await withAuthenticator(there);
  await signInWithForm(there, account);
  await addPasskeyOnPage(there, account.password);
  const code = await accounts.leaveOneRecoveryCode(account.email);

  await forceFlags(page.context(), test.info().project.use.baseURL, both);
  await withAuthenticator(page);
  await page.goto('/recovery-code');
  await page.getByLabel('E-mail address').fill(account.email);
  await page.getByLabel('Recovery code').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Add a new passkey' }).click();
  await expect(page.getByRole('heading', { name: 'Your recovery codes' })).toBeFocused();
  await page.getByRole('link', { name: 'Continue' }).click();
  await expect(page).toHaveURL('/sign-in?passkey=added');
  await there.goto('/security');
  await expect(there).toHaveURL('/sign-in?next=/security');
  await old.close();
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page).toHaveURL('/security');
  // Both were added today, in the same browser: the new one is told from the lost device's.
  const passkeys = page.getByRole('list', { name: 'Passkeys' }).getByRole('listitem');
  await expect(passkeys).toHaveCount(2);
  await expect(passkeys.first()).toContainText('The newest of your passkeys');
  await expect(passkeys.last()).not.toContainText('newest');
  await expectAccessible(page, 'two passkeys');
});

test('what is risky waits 7 days, and a link from an e-mail undoes it (ADR-0030 §2)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, onboarding: true });
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const code = await accounts.leaveOneRecoveryCode(account.email);
  await page.goto('/recovery-code');
  await page.getByLabel('E-mail address').fill(account.email);
  await page.getByLabel('Recovery code').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  const password = `a new password for ${test.info().project.name}`;
  await page.getByLabel('New password').fill(password);
  await page.getByRole('button', { name: 'Save the new password' }).click();
  await page.getByRole('link', { name: 'Continue' }).click();
  await signInWithForm(page, { ...account, password }, `/households/${id}`);
  await page.goto('/security');

  const recovered = 'Your account was recovered with a recovery code. ';
  const waits = `${recovered}To be safe, this has to wait 7 more days.`;
  // Said before anyone tries.
  const changes = 'and making new recovery codes have to wait 7 more days.';
  await expect(page.getByText(changes)).toBeVisible();
  await page.getByRole('button', { name: 'Make new recovery codes' }).click();
  const summary = page.getByRole('region', { name: 'No new recovery codes were made' });
  await expect(summary).toBeFocused();
  await expect(summary).toContainText(waits);
  await expectAccessible(page, 'changes wait');
  const pages = [
    [
      `/households/${id}`,
      `${recovered}To be safe, what only heads can do has to wait 7 more days.`,
    ],
    [`/households/${id}/leave`, waits],
    ['/account', waits],
    ['/account/delete', waits],
  ] as const;
  for (const [path, text] of pages) {
    await page.goto(path);
    if (path === '/account') await openRow(page, 'Your data');
    await expect(page.getByText(text)).toBeVisible();
    await expectAccessible(page, path);
  }
  await expect(page.getByRole('button', { name: 'Delete your account' })).toHaveCount(0);

  await forgetMail(account.email);
  await page.goto('/forgot-password');
  await page.getByLabel('E-mail address').fill(account.email);
  await page.getByRole('button', { name: 'Send the link' }).click();
  await page.goto(await resetLink(account.email));
  // The page says what that does before it happens.
  await expect(
    page.getByText('Choosing a new password or adding a passkey here undoes that'),
  ).toBeVisible();
  await expectAccessible(page, 'a link that undoes a recovery');
  await page.getByLabel('New password').fill(`${password} again`);
  await page.getByRole('button', { name: 'Save the new password' }).click();
  // Those from before don't work any more, so ten new ones come first.
  const codes = page.getByRole('list', { name: 'Your recovery codes' });
  await expect(codes.getByRole('listitem')).toHaveCount(10);
  await page.getByRole('link', { name: 'Continue' }).click();
  await signInWithForm(page, { ...account, password: `${password} again` }, `/households/${id}`);
  await page.goto('/account');
  await openRow(page, 'Your data');
  await expect(page.getByRole('button', { name: 'Ask for a copy of your data' })).toBeVisible();
  await expect(page.getByText(recovered)).toHaveCount(0);
});
