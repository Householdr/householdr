import { totpCode } from '@householdr/auth/testing';
import type { Page } from '@playwright/test';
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
import { forgetMail, mailTo, resetLink } from './mail';

// Two-factor codes from an authenticator app: turning them on and off on the security page, signing
// in with them or a recovery code, confirming a change with one, and choosing a new password with
// one (ADR-0010 §2, §3, §8, ADR-0028 §3), behind their release flag (CODE-20). The tests compute
// the app's codes from the key the page shows, as an app would. Axe needs JavaScript in the page,
// so it checks the pages with it.

const flags = { 'sign-in': true, 'two-factor': true };

/** The section of the security page about recovery codes. */
const codesSection = (page: Page) =>
  page.getByRole('region', { name: 'Recovery codes', exact: true });

/** The section of the security page about two-factor. */
const section = (page: Page) => page.getByRole('region', { name: 'Two-factor authentication' });

/** A code that is wrong now for the app set up with `key`. */
const wrongCode = (key: string) => String((Number(totpCode(key)) + 1) % 1_000_000).padStart(6, '0');

/**
 * The code the app set up with `key` shows next, which works already: the one it showed as two-factor
 * was turned on works once (ADR-0010 §2).
 */
const nextCode = (key: string) => totpCode(key, Temporal.Now.instant().add({ seconds: 30 }));

/**
 * Turns two-factor on from the security page `page` shows, with the account's `password` (ADR-0028
 * §3) and, if it has a passkey, a `recoveryCode` (ADR-0037 §1): scans nothing, but reads the key the
 * page shows for typing in. Returns the key.
 */
async function turnOn(page: Page, password: string, recoveryCode?: string) {
  await section(page).getByRole('button', { name: 'Turn on two-factor authentication' }).click();
  await expect(
    section(page).getByRole('heading', { name: 'Set up your authenticator app' }),
  ).toBeVisible();
  const key = ((await section(page).getByRole('code').textContent()) ?? '').replaceAll(' ', '');
  await section(page).getByLabel('Code from the app').fill(totpCode(key));
  await section(page).getByLabel('Your current password').fill(password);
  if (recoveryCode) {
    await section(page).getByLabel('One of your recovery codes').fill(recoveryCode);
  }
  await section(page).getByRole('button', { name: 'Turn on', exact: true }).click();
  await expect(section(page).getByRole('status')).toHaveText('Two-factor authentication is on.');
  return { key };
}

/** Signs this device out from the security page, back to the sign-in page. */
async function signOut(page: Page) {
  await page.getByRole('contentinfo').getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/sign-in');
}

/** The sign-in page's password step, which goes on to the code step for two-factor. */
async function password(page: Page, { email, password }: { email: string; password: string }) {
  await page.goto('/sign-in');
  await page.getByLabel('E-mail address').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL('/sign-in/two-factor');
}

test('the security page shows nothing of two-factor while its flag is off', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true });
  await signInWithForm(page, account);
  await expect(page.getByRole('heading', { name: 'Two-factor authentication' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /two-factor/ })).toHaveCount(0);
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });
    test.beforeEach(async ({ context, baseURL }) => {
      await forceFlags(context, baseURL, flags);
    });

    test('turns two-factor on with the app’s first code, and e-mails the member', async ({
      page,
      browser,
      account,
    }) => {
      await forgetMail(account.email);
      const other = await deviceOf(browser, 'other', flags, { javaScriptEnabled });
      const elsewhere = await other.newPage();
      await signIn(elsewhere, account);
      await signInWithForm(page, account);
      await expect(section(page).getByRole('status')).toHaveText(
        'Two-factor authentication is off.',
      );
      await expect(section(page)).toContainText('Turning it on signs out your other devices.');
      if (javaScriptEnabled) await expectAccessible(page, 'two-factor off');

      await section(page)
        .getByRole('button', { name: 'Turn on two-factor authentication' })
        .click();
      const setup = section(page).getByRole('heading', { name: 'Set up your authenticator app' });
      await expect(setup).toBeVisible();
      if (javaScriptEnabled) await expect(setup).toBeFocused();
      await expect(
        section(page).getByRole('img', { name: 'QR code to set up your authenticator app' }),
      ).toBeVisible();
      const key = ((await section(page).getByRole('code').textContent()) ?? '').replaceAll(' ', '');
      expect(key).toMatch(/^[A-Z2-7]{52}$/);
      const field = section(page).getByLabel('Code from the app');
      // What password managers and phones fill in, with a keypad of digits (ADR-0011 §6, UI-14).
      await expect(field).toHaveAttribute('autocomplete', 'one-time-code');
      await expect(field).toHaveAttribute('inputmode', 'numeric');
      // Turning it on asks for one of the account's factors too (ADR-0028 §3).
      await expect(section(page).getByRole('group', { name: 'Your password' })).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'setting up the app');

      await field.fill(totpCode(key));
      await section(page).getByLabel('Your current password').fill('not the password');
      await section(page).getByRole('button', { name: 'Turn on', exact: true }).click();
      const refused = page.getByRole('region', { name: 'Two-factor authentication didn’t change' });
      await expect(refused).toContainText('The password is incorrect.');
      await expect(refused).toBeFocused();
      await expect(refused.getByRole('link')).toHaveAttribute('href', '#finish-factor-password');

      await section(page).getByLabel('Code from the app').fill(wrongCode(key));
      await section(page).getByLabel('Your current password').fill(account.password);
      await section(page).getByRole('button', { name: 'Turn on', exact: true }).click();
      const summary = page.getByRole('region', { name: 'Two-factor authentication didn’t change' });
      await expect(summary).toContainText('The code is incorrect.');
      await expect(summary).toBeFocused();
      // The setup is still there. A code comes back empty after a reload, as without JavaScript,
      // and stays in its field otherwise (ADR-0011 §6, clarification).
      await expect(section(page).getByRole('code')).toHaveText(
        key.match(/.{1,4}/g)?.join(' ') ?? '',
      );
      if (!javaScriptEnabled) {
        await expect(section(page).getByLabel('Code from the app')).toHaveValue('');
      }
      if (javaScriptEnabled) await expectAccessible(page, 'wrong first code');

      await section(page).getByLabel('Code from the app').fill(totpCode(key));
      await section(page).getByLabel('Your current password').fill(account.password);
      await section(page).getByRole('button', { name: 'Turn on', exact: true }).click();
      await expect(section(page).getByRole('status')).toHaveText(
        'Two-factor authentication is on.',
      );
      if (javaScriptEnabled) {
        await expect(
          section(page).getByRole('heading', { name: 'Two-factor authentication' }),
        ).toBeFocused();
      }
      await mailTo(
        account.email,
        'Two-factor authentication was turned on for your Householdr account',
      );
      await expect(section(page)).not.toContainText('signs out your other devices');
      // As it said first, the other device is signed out (ADR-0037 §1).
      await elsewhere.goto('/security');
      await expect(elsewhere).toHaveURL('/sign-in?next=/security');
      await other.close();

      await expect(
        section(page).getByRole('button', { name: 'Turn off two-factor authentication' }),
      ).toBeVisible();
    });

    test('doesn’t finish a setup started again elsewhere, nor show that one (ADR-0028 §3)', async ({
      page,
      context,
      account,
    }) => {
      await signInWithForm(page, account);
      const start = { name: 'Turn on two-factor authentication' };
      await section(page).getByRole('button', start).click();
      const key = ((await section(page).getByRole('code').textContent()) ?? '').replaceAll(' ', '');
      const other = await context.newPage();
      await other.goto('/security');
      await section(other).getByRole('button', start).click();
      await expect(section(other).getByRole('code')).toBeVisible();

      await section(page).getByLabel('Code from the app').fill(totpCode(key));
      await section(page).getByLabel('Your current password').fill(account.password);
      await section(page).getByRole('button', { name: 'Turn on', exact: true }).click();
      const refused = page.getByRole('region', { name: 'Two-factor authentication didn’t change' });
      await expect(refused).toContainText('This setup can’t be finished here');
      await expect(refused).toBeFocused();
      await expect(section(page).getByRole('code')).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'setup started again elsewhere');
      // Starting again here gives a setup of its own, which turns it on.
      await turnOn(page, account.password);
    });

    test('asks for a code after the password, and refuses a wrong one', async ({
      page,
      account,
    }) => {
      await signInWithForm(page, account);
      const { key } = await turnOn(page, account.password);
      await signOut(page);

      await password(page, account);
      await expect(page.getByRole('heading', { name: 'Two-factor authentication' })).toBeVisible();
      const field = page.getByLabel('Code from your authenticator app');
      await expect(field).toHaveAttribute('autocomplete', 'one-time-code');
      await expect(field).toHaveAttribute('inputmode', 'numeric');
      if (javaScriptEnabled) await expectAccessible(page, 'code step');
      // No session yet: the security page still sends to the sign-in page.
      await page.goto('/security');
      await expect(page).toHaveURL('/sign-in?next=/security');

      await password(page, account);
      await page.getByLabel('Code from your authenticator app').fill(wrongCode(key));
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      const summary = page.getByRole('region', { name: 'Signing in didn’t work' });
      // Once, as the link to the field (UI-10).
      await expect(summary.getByText('The code is incorrect.')).toHaveCount(1);
      await expect(summary).toBeFocused();
      if (!javaScriptEnabled) {
        await expect(page.getByLabel('Code from your authenticator app')).toHaveValue('');
      }
      if (javaScriptEnabled) await expectAccessible(page, 'wrong code');

      await page.getByLabel('Code from your authenticator app').fill(nextCode(key));
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page).toHaveURL('/security');
      await expect(section(page).getByRole('status')).toHaveText(
        'Two-factor authentication is on.',
      );
    });

    test('signs in with a recovery code, which works once', async ({ page, accounts, account }) => {
      await signInWithForm(page, account);
      await turnOn(page, account.password);
      const [code = ''] = await accounts.giveRecoveryCodes(account.email);
      await signOut(page);

      for (const attempt of ['first', 'again']) {
        await password(page, account);
        await page.getByText('Use a recovery code instead').click();
        const field = page.getByLabel('Recovery code');
        await expect(field).toHaveAttribute('autocomplete', 'one-time-code');
        await field.fill(code.toUpperCase());
        await page.getByRole('button', { name: 'Sign in with the recovery code' }).click();
        if (attempt === 'first') {
          await expect(page).toHaveURL('/security');
          await signOut(page);
        }
      }
      const summary = page.getByRole('region', { name: 'Signing in didn’t work' });
      await expect(summary).toContainText(
        'The recovery code is incorrect, or it was used already.',
      );
      await expect(summary).toBeFocused();
      await expect(page.getByLabel('Recovery code')).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'recovery code used');
    });

    test('leads back to where signing in started, with either code (ADR-0010 §4, §5)', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const code = page.getByLabel('Code from your authenticator app');
      const signInButton = page.getByRole('button', { name: 'Sign in', exact: true });
      const summary = page.getByRole('region', { name: 'Signing in didn’t work' });
      /** Opens a new device's link, which asks to sign in, and enters the password there. */
      const fromLink = async () => {
        await page.goto('/approve-device/ABCD-EFGH');
        await expect(page).toHaveURL('/sign-in?next=approve-device');
        await page.getByLabel('E-mail address').fill(account.email);
        await page.getByLabel('Password').fill(account.password);
        await signInButton.click();
        await expect(page).toHaveURL('/sign-in/two-factor?next=approve-device');
      };

      await fromLink();
      await page.getByRole('link', { name: 'Start again' }).click();
      await expect(page).toHaveURL('/sign-in?next=approve-device');

      // The step is over, as after its 10 minutes.
      await fromLink();
      await page.context().clearCookies({ name: /two_factor/ });
      await code.fill(await accounts.appCode());
      await signInButton.click();
      if (javaScriptEnabled) {
        await expect(summary).toContainText('Start again with your password.');
        await page.getByRole('link', { name: 'Start again' }).click();
      }
      await expect(page).toHaveURL('/sign-in?next=approve-device');

      // A wrong code first, then one from the app.
      await fromLink();
      await code.fill('AAAAAA');
      await signInButton.click();
      await expect(summary).toContainText('The code is incorrect.');
      await code.fill(await accounts.appCode());
      await signInButton.click();
      await expect(page).toHaveURL('/approve-device');
      await page.goto('/security');
      await signOut(page);

      // The other kind of code, the last one, which shows ten new ones first (ADR-0030 §1).
      const recoveryCode = await accounts.leaveOneRecoveryCode(account.email);
      await fromLink();
      await code.fill('AAAAAA');
      await signInButton.click();
      await expect(summary).toBeVisible();
      await page.getByText('Use a recovery code instead').click();
      await page.getByLabel('Recovery code').fill(recoveryCode);
      await page.getByRole('button', { name: 'Sign in with the recovery code' }).click();
      const codes = page.getByRole('list', { name: 'Your recovery codes' });
      await expect(codes.getByRole('listitem')).toHaveCount(10);
      await page.getByRole('link', { name: 'Continue' }).click();
      await expect(page).toHaveURL('/approve-device');
    });

    test('asks for a code with a new password from a reset link (ADR-0010 §8)', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, { ...flags, 'password-reset': true });
      await signInWithForm(page, account);
      const { key } = await turnOn(page, account.password);
      const [recoveryCode = ''] = await accounts.giveRecoveryCodes(account.email);
      await signOut(page);
      await forgetMail(account.email);
      await page.goto('/forgot-password');
      await page.getByLabel('E-mail address').fill(account.email);
      await page.getByRole('button', { name: 'Send the link' }).click();
      await expect(page.getByRole('status')).toContainText(account.email);
      await page.goto(await resetLink(account.email));
      await expect(page).toHaveURL('/reset-password');

      const code = page.getByLabel('Code from your authenticator app, or a recovery code');
      await expect(code).toHaveAttribute('autocomplete', 'one-time-code');
      await expect(code).toHaveAccessibleDescription(
        'Enter the code your authenticator app shows for Householdr. Without the app, enter one of your recovery codes, such as K3X9-APM7-QRT2-WZ4H. Each works once.',
      );
      if (javaScriptEnabled) await expectAccessible(page, 'new password with a code');

      // A wrong code changes nothing, and the link keeps working.
      const newPassword = `a new password for ${test.info().project.name}`;
      await page.getByLabel('New password').fill(newPassword);
      await code.fill(wrongCode(key));
      await page.getByRole('button', { name: 'Save the new password' }).click();
      const summary = page.getByRole('region', { name: 'Saving the password didn’t work' });
      await expect(summary).toContainText('The code is incorrect, or it was used already.');
      await expect(summary).toBeFocused();
      await expect(code).toHaveAttribute('aria-invalid', 'true');
      // Neither the password nor the code comes back from the server (ADR-0011 §6, clarification).
      if (!javaScriptEnabled) {
        await expect(page.getByLabel('New password')).toHaveValue('');
        await expect(code).toHaveValue('');
      }
      if (javaScriptEnabled) await expectAccessible(page, 'wrong code with a new password');

      await page.getByLabel('New password').fill(newPassword);
      await code.fill(recoveryCode);
      await page.getByRole('button', { name: 'Save the new password' }).click();
      await expect(page).toHaveURL('/sign-in?password=changed');
      await mailTo(account.email, 'Your Householdr password was changed');

      // The new password, and still the app's code after it.
      await password(page, { ...account, password: newPassword });
      await page.getByLabel('Code from your authenticator app').fill(nextCode(key));
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page).toHaveURL('/security');
    });

    test('asks for the password and a code to turn it off, however old the sign-in (ADR-0028 §3)', async ({
      page,
      accounts,
      account,
    }) => {
      await signInWithForm(page, account);
      const { key } = await turnOn(page, account.password);
      await accounts.signedInLongAgo(account.email);
      await page.goto('/security');
      // No step comes first any more.
      await expect(page.getByRole('region', { name: 'Confirm it’s you' })).toHaveCount(0);
      await section(page)
        .getByRole('button', { name: 'Turn off two-factor authentication' })
        .click();
      const form = section(page).getByRole('form', { name: 'Turn off two-factor authentication' });
      if (javaScriptEnabled) await expect(form.getByRole('heading')).toBeFocused();
      await form.getByLabel('Your current password').fill(account.password);
      const code = form.getByLabel('Code from your authenticator app, or a recovery code');
      await expect(code).toHaveAttribute('autocomplete', 'one-time-code');
      await code.fill(wrongCode(key));
      await form.getByRole('button', { name: 'Turn off two-factor authentication' }).click();
      const summary = page.getByRole('region', { name: 'Two-factor authentication didn’t change' });
      await expect(summary).toContainText('The code is incorrect.');
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveAttribute('href', '#turn-off-factor-code');
      await expect(code).toHaveAttribute('aria-invalid', 'true');
      if (javaScriptEnabled) await expectAccessible(page, 'turning off with a wrong code');

      await forgetMail(account.email);
      await form.getByLabel('Your current password').fill(account.password);
      await form
        .getByLabel('Code from your authenticator app, or a recovery code')
        .fill(nextCode(key));
      await form.getByRole('button', { name: 'Turn off two-factor authentication' }).click();
      await expect(section(page).getByRole('status')).toHaveText(
        'Two-factor authentication is off.',
      );
      await mailTo(
        account.email,
        'Two-factor authentication was turned off for your Householdr account',
      );
      // The password signs in on its own again.
      await signOut(page);
      await signInWithForm(page, account);
    });
  });
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(`recovery codes ${javaScriptEnabled ? 'with' : 'without'} JavaScript`, () => {
    test.use({ javaScriptEnabled });

    test('are made anew, shown once, and the old ones stop working (ADR-0030 §1)', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      const [old = '', other = ''] = await accounts.giveRecoveryCodes(account.email);
      await signInWithForm(page, account);
      await turnOn(page, account.password);
      await forgetMail(account.email);
      const status = codesSection(page).getByRole('status').first();
      await expect(status).toHaveText('You have 10 recovery codes left.');
      await codesSection(page).getByRole('button', { name: 'Make new recovery codes' }).click();
      // With the password and one of the codes (ADR-0028 §3).
      const form = codesSection(page).getByRole('form', { name: 'Make new recovery codes' });
      if (javaScriptEnabled) await expect(form.getByRole('heading')).toBeFocused();
      await form.getByLabel('Your current password').fill(account.password);
      await form.getByLabel('Code from your authenticator app, or a recovery code').fill(other);
      // Pressed twice, the codes that are shown stay.
      await form
        .getByRole('button', { name: 'Make new recovery codes' })
        .click({ clickCount: javaScriptEnabled ? 2 : 1 });
      await expect(status).toHaveText('New recovery codes are made. The old ones no longer work.');
      const list = codesSection(page).getByRole('list', { name: 'Your recovery codes' });
      await expect(list.getByRole('listitem')).toHaveCount(10);
      if (javaScriptEnabled) {
        await expect(
          codesSection(page).getByRole('heading', { name: 'Your recovery codes' }),
        ).toBeFocused();
        await expectAccessible(page, 'new recovery codes');
      }
      await mailTo(account.email, 'New recovery codes were made for your Householdr account');
      await codesSection(page).getByRole('link', { name: 'Done' }).click();
      await expect(list).toHaveCount(0);
      await signOut(page);
      await password(page, account);
      await page.getByText('Use a recovery code instead').click();
      await page.getByLabel('Recovery code').fill(old);
      await page.getByRole('button', { name: 'Sign in with the recovery code' }).click();
      await expect(page.getByRole('region', { name: 'Signing in didn’t work' })).toBeVisible();
    });

    test('are ten new ones after signing in with the last (ADR-0030 §1)', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      await signInWithForm(page, account);
      await turnOn(page, account.password);
      const last = await accounts.leaveOneRecoveryCode(account.email);
      await signOut(page);
      await password(page, account);
      await page.getByText('Use a recovery code instead').click();
      await page.getByLabel('Recovery code').fill(last);
      await page
        .getByRole('button', { name: 'Sign in with the recovery code' })
        .click({ clickCount: javaScriptEnabled ? 2 : 1 });
      const codes = page.getByRole('list', { name: 'Your recovery codes' });
      await expect(codes.getByRole('listitem')).toHaveCount(10);
      if (javaScriptEnabled) await expectAccessible(page, 'ten new recovery codes');
      await page.getByRole('link', { name: 'Continue' }).click();
      await expect(page).toHaveURL('/security');
    });
  });
}

test('keeps it on for a head without a passkey, and says why (ADR-0010 §3)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await signInWithForm(page, account);
  const { key } = await turnOn(page, account.password);
  await accounts.addHousehold(account.email, 'Ash Lane');
  await section(page).getByRole('button', { name: 'Turn off two-factor authentication' }).click();
  const form = section(page).getByRole('form', { name: 'Turn off two-factor authentication' });
  await form.getByLabel('Your current password').fill(account.password);
  await form.getByLabel('Code from your authenticator app, or a recovery code').fill(nextCode(key));
  await form.getByRole('button', { name: 'Turn off two-factor authentication' }).click();
  const summary = page.getByRole('region', { name: 'Two-factor authentication didn’t change' });
  await expect(summary).toContainText(
    'As a head of a household or a child’s guardian, you need two factors to sign in.',
  );
  await expect(summary).toBeFocused();
  await expect(section(page).getByRole('status')).toHaveText('Two-factor authentication is on.');
  await expectAccessible(page, 'head keeps two-factor');
});

test('never asks a passkey for a code, since it is two factors already', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, passkeys: true });
  await withAuthenticator(page);
  await signInWithForm(page, account);
  await addPasskeyOnPage(page, account.password);
  const [recoveryCode] = await accounts.giveRecoveryCodes(account.email);
  await turnOn(page, account.password, recoveryCode);
  await signOut(page);
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page).toHaveURL('/security');
});
