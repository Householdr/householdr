import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  signIn,
  test,
  withAuthenticator,
} from './fixtures';

// A guardian signs in a child's own device, which makes the child's account the first time (ADR-0010
// §4, §7). The child's device is a browser of its own, from another network.

const flags = {
  ...{ 'sign-in': true, onboarding: true, passkeys: true },
  'children-accounts': true,
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a guardian sets up the child’s first device, with their consent', async ({
      page,
      context,
      baseURL,
      browser,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addChild(id, 'Mia', '2017-03-02', account.email);

      const tablet = await deviceOf(browser, 'tablet', flags, { javaScriptEnabled });
      const asking = await tablet.newPage();
      if (javaScriptEnabled) await withAuthenticator(asking);
      await asking.goto('/sign-in');
      await asking.getByRole('link', { name: 'Ask a parent' }).click();
      await expect(asking).toHaveTitle('Ask a parent · Householdr');
      if (javaScriptEnabled) await expectAccessible(asking, 'asking a parent');
      await asking.getByRole('button', { name: 'Show a code' }).click();
      await expect(asking.getByText('A parent scans the QR code')).toBeVisible();
      const code = (await asking.getByRole('code').textContent()) ?? '';

      await signIn(page, account, `/households/${id}`);
      await page.getByRole('link', { name: 'Correct Mia’s profile' }).click();
      await page.getByRole('link', { name: 'Set up a device for Mia' }).click();
      await expect(page.getByText('For a child’s own device')).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'asking for the code');
      await page.getByLabel('Code on the new device').fill(code);
      await page.getByRole('button', { name: 'Continue' }).click();

      // Nobody is chosen beforehand, and the consent shows only for a child without an account.
      const who = page.getByRole('group', { name: 'Who is this device for?' });
      await expect(who.getByRole('radio')).toHaveCount(2);
      await expect(who.getByRole('radio', { checked: true })).toHaveCount(0);
      const consent = page.getByRole('checkbox', { name: 'I have parental responsibility' });
      await expect(consent).toBeHidden();
      await who.getByRole('radio', { name: 'Mia' }).check();
      await expect(consent).not.toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'the child is chosen');
      await page.getByRole('button', { name: 'Approve this device' }).click();
      const summary = page.getByRole('region', { name: 'The device isn’t approved yet' });
      await expect(summary).toBeVisible();
      await expect(who.getByRole('radio', { name: 'Mia' })).toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'without the consent');
      await consent.check();
      await page.getByRole('button', { name: 'Approve this device' }).click();
      await expect(page.getByText('shows the child’s name')).toBeVisible();

      if (!javaScriptEnabled) await asking.getByRole('button', { name: 'continue' }).click();
      await expect(asking.getByText('the account of Mia')).toBeVisible({ timeout: 15_000 });
      if (javaScriptEnabled) {
        // Its first passkey, without a password or another passkey to confirm it with (§7).
        await asking.getByRole('link', { name: 'Add a passkey' }).click();
        const passkeys = asking.getByRole('region', { name: 'Passkeys' });
        await passkeys.getByRole('button', { name: 'Add a passkey' }).click();
        await passkeys.getByRole('button', { name: 'Add the passkey' }).click();
        await expect(passkeys.getByRole('status')).toHaveText('The passkey is added.');
        await expectAccessible(asking, 'the child’s security page');
      }
      await asking.goto(`/households/${id}`);
      await expect(asking.getByRole('list', { name: 'Members' })).toContainText('Mia (you)');
      await tablet.close();
    });
  });
}

test('nothing of it shows while it isn’t released (CODE-20)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'children-accounts': false });
  await page.goto('/sign-in');
  await expect(page.getByRole('link', { name: 'Ask a parent' })).toHaveCount(0);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addChild(id, 'Mia', '2017-03-02', account.email);
  await signIn(page, account, `/households/${id}`);
  await page.getByRole('link', { name: 'Correct Mia’s profile' }).click();
  await expect(page.getByRole('button', { name: 'Save' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Set up a device' })).toHaveCount(0);
});
