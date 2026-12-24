import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// A guardian's page of their children's devices (ADR-0010 §7, ADR-0018 §6).

const flags = {
  ...{ 'sign-in': true, onboarding: true, passkeys: true },
  'children-accounts': true,
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a guardian signs a child’s device out and removes its passkey', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      await accounts.addSecondFactor(account.email);
      await accounts.addChildAccount(account.email, ['Firefox', 'Chrome']);
      await signIn(page, account, '/');
      await page.goto('/security');
      await page.getByRole('link', { name: 'Your children’s devices' }).click();
      await expect(page).toHaveTitle('Your children’s devices · Householdr');
      const mia = page.getByRole('region', { name: 'Mia' });
      const devices = mia.getByRole('list', { name: 'Mia Signed-in devices' });
      await expect(devices.getByRole('listitem')).toHaveCount(2);
      if (javaScriptEnabled) await expectAccessible(page, 'the child’s devices');

      const status = page.getByRole('status').filter({ hasText: /./ });
      const firefox = devices.getByRole('listitem').filter({ hasText: 'Firefox' });
      await firefox.getByRole('button', { name: 'Sign out' }).click();
      await expect(status).toHaveText('That device is signed out.');
      await expect(devices.getByRole('listitem')).toHaveCount(1);
      const heading = mia.getByRole('heading', { name: 'Mia' });
      if (javaScriptEnabled) await expect(heading).toBeFocused();

      await mia.getByRole('button', { name: 'Remove' }).click();
      await expect(status).toHaveText('The passkey is removed.');
      await expect(mia.getByRole('heading', { name: 'Passkeys' })).toHaveCount(0);
      await expect(devices.getByRole('listitem')).toHaveCount(1);
      if (javaScriptEnabled) await expectAccessible(page, 'without the passkey');
    });
  });
}

test('someone whose children have no account sees none, and no link to it', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await signIn(page, account, '/');
  await page.goto('/security');
  await expect(page.getByRole('link', { name: 'Your children’s devices' })).toHaveCount(0);
  await page.goto('/children');
  await expect(page.getByText('None of your children has a device')).toBeVisible();
  await expectAccessible(page, 'without children');
});

test('works with the keyboard only, and fits 320 px, also with text at 200% (UI-7, UI-16)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await page.setViewportSize({ width: 320, height: 800 });
  await accounts.addSecondFactor(account.email);
  await accounts.addChildAccount(account.email, ['Firefox']);
  await signIn(page, account, '/');
  await page.goto('/children');
  const signOut = page.getByRole('button', { name: 'Sign out' });
  await expect(signOut).toBeVisible();
  for (const size of ['100%', '200%']) {
    const [content, width] = await page.evaluate((fontSize) => {
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      const widths = [root.scrollWidth, root.clientWidth] as const;
      root.style.fontSize = '';
      return widths;
    }, size);
    expect(content, `text at ${size}`).toBeLessThanOrEqual(width);
  }
  await signOut.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Not signed in on any device.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Mia' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Remove' })).toBeFocused();
});

test('signing a child’s device out is never held back, unlike removing its passkey', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'offline-completions': true });
  await accounts.addSecondFactor(account.email);
  await accounts.addChildAccount(account.email, ['Firefox']);
  await signIn(page, account, '/');
  // The browser says that there is no connection, while there is one.
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'onLine', { get: () => false });
  });
  await page.goto('/children');
  await page.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('There’s no connection, so this wasn’t sent.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('Not signed in on any device.')).toBeVisible();
});
