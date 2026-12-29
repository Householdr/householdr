import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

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
      await page.getByRole('link', { name: 'Your children' }).click();
      await expect(page).toHaveTitle('Your children · Householdr');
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
  await expect(page.getByRole('link', { name: 'Your children' })).toHaveCount(0);
  await page.goto('/children');
  await expect(page.getByText('You don’t manage a child’s account here now')).toBeVisible();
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
  const signOut = page.getByRole('main').getByRole('button', { name: 'Sign out' });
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
  await page.getByRole('main').getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('Not signed in on any device.')).toBeVisible();
});

test('two children of one name are told apart by their household, also as a device is approved', async ({
  page,
  context,
  baseURL,
  browser,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await page.setViewportSize({ width: 320, height: 800 });
  await accounts.addSecondFactor(account.email);
  const [ash, oak] = [
    await accounts.addHousehold(account.email, 'Ash Lane'),
    await accounts.addHousehold(account.email, 'Oak Road'),
  ];
  await accounts.addChildAccount(account.email, ['Firefox'], { household: ash });
  await accounts.addChildAccount(account.email, ['Chrome'], { household: oak });
  await signIn(page, account, '/');
  await page.goto('/children');
  const inAsh = page.getByRole('region', { name: 'Mia Ash Lane' });
  await expect(inAsh).toContainText('Firefox on Android');
  const inOak = page.getByRole('region', { name: 'Mia Oak Road' });
  await expect(inOak).toContainText('Chrome on Android');
  const signOut = inOak.getByRole('button', { name: 'Sign out' });
  await expect(signOut).toHaveAccessibleDescription(/^Mia Oak Road Chrome on Android/);
  await expectAccessible(page, 'two children of one name');

  const phone = await deviceOf(browser, 'phone', flags);
  const theirs = await phone.newPage();
  await theirs.goto('/sign-in/device?child');
  await theirs.getByRole('button', { name: 'Show a code' }).click();
  const code = (await theirs.getByRole('code').textContent()) ?? '';
  await page.goto('/approve-device');
  await page.getByLabel('Code on the new device').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('radio', { name: 'Mia Ash Lane' })).toBeVisible();
  await expectAccessible(page, 'choosing between them');
  await page.getByRole('radio', { name: 'Mia Oak Road' }).check();
  await page.getByRole('button', { name: 'Approve this device' }).click();
  await expect(page.getByText('shows the child’s name')).toBeVisible();
  await expect(theirs.getByText('the account of Mia')).toBeVisible({ timeout: 15_000 });
  await page.goto('/children');
  await expect(inOak.getByRole('button', { name: 'Sign out' })).toHaveCount(2);
  await expect(inAsh.getByRole('button', { name: 'Sign out' })).toHaveCount(1);
  await phone.close();
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(`deleting, ${javaScriptEnabled ? 'with' : 'without'} JavaScript`, () => {
    test.use({ javaScriptEnabled });

    test('a guardian deletes a child’s account, and the profile stays (ADR-0033)', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      await page.setViewportSize({ width: 320, height: 800 });
      await accounts.addSecondFactor(account.email);
      const ash = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addChildAccount(account.email, ['Firefox'], { household: ash });
      await signIn(page, account, `/households/${ash}`);
      await page.goto('/children');
      await page.getByRole('link', { name: 'Delete the account' }).click();
      await expect(page).toHaveTitle('Delete Mia’s account · Householdr');
      await expect(page.getByText('Mia’s profile stays in Ash Lane')).toBeVisible();
      if (javaScriptEnabled) {
        await expectAccessible(page, 'before deleting');
        const [content, width] = await page.evaluate(() => {
          const root = document.documentElement;
          root.style.fontSize = '200%';
          const widths = [root.scrollWidth, root.clientWidth] as const;
          root.style.fontSize = '';
          return widths;
        });
        expect(content).toBeLessThanOrEqual(width);
      }
      await page.getByRole('button', { name: 'Delete Mia’s account' }).focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL('/children?changed=account-deleted');
      const status = page.getByRole('status').filter({ hasText: /./ });
      await expect(status).toHaveText('The account is deleted.');
      await expect(page.getByText('You don’t manage a child’s account here now')).toBeVisible();
      await page.goto(`/households/${ash}`);
      await expect(page.getByText('Mia').first()).toBeVisible();
    });
  });
}

test('deleting a child’s account asks to confirm it’s them after an old sign-in', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await accounts.addSecondFactor(account.email);
  await accounts.addChildAccount(account.email, []);
  await signIn(page, account, '/');
  await accounts.signedInLongAgo(account.email);
  await page.goto('/children');
  await page.getByRole('link', { name: 'Delete the account' }).click();
  await expect(page.getByRole('button', { name: 'Delete Mia’s account' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Confirm it’s you' }).click();
  const confirm = page.getByRole('region', { name: 'Confirm it’s you' });
  await expect(confirm).toContainText('Deleting a child’s account asks for a sign-in');
  await expectAccessible(page, 'to confirm');
});

test('a form that asks to confirm it’s them first leaves the focus at the heading (UI-7)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await accounts.addSecondFactor(account.email);
  await accounts.addChildAccount(account.email, []);
  await signIn(page, account, '/');
  // Open before the sign-in is an old one.
  const deleting = await context.newPage();
  for (const [shown, link] of [
    [page, 'Change the birth date'],
    [deleting, 'Delete the account'],
  ] as const) {
    await shown.goto('/children');
    await shown.getByRole('link', { name: link }).click();
    await expect(shown.getByRole('heading', { level: 1 })).toContainText('Mia');
  }
  await page.getByLabel('Birth date').fill('2013-03-02');
  await accounts.signedInLongAgo(account.email);
  for (const [shown, button] of [
    [page, 'Save'],
    [deleting, 'Delete Mia’s account'],
  ] as const) {
    await shown.getByRole('button', { name: button }).press('Enter');
    await expect(shown.getByRole('link', { name: 'Confirm it’s you' })).toBeVisible();
    await expect(shown.getByRole('heading', { level: 1 })).toBeFocused();
  }
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(`deciding together, ${javaScriptEnabled ? 'with' : 'without'} JavaScript`, () => {
    test.use({ javaScriptEnabled });

    test('two guardians change a child’s birth date, and delete the account (ADR-0033)', async ({
      page,
      context,
      baseURL,
      browser,
      accounts,
      account,
    }) => {
      const other = { ...account, email: `other-${account.email}` };
      await accounts.add(other);
      for (const { email } of [account, other]) await accounts.addSecondFactor(email);
      await accounts.addChildAccount(account.email, [], { others: [other.email] });
      await forceFlags(context, baseURL, flags);
      await page.setViewportSize({ width: 320, height: 800 });
      await signIn(page, account, '/');
      await page.goto('/children');
      const second = await browser.newContext({ baseURL, javaScriptEnabled });
      await forceFlags(second, baseURL, flags);
      const theirs = await second.newPage();
      await signIn(theirs, other, '/');
      await theirs.goto('/children');
      const status = page.getByRole('status').filter({ hasText: /./ });
      const theirStatus = theirs.getByRole('status').filter({ hasText: /./ });

      await page.getByRole('link', { name: 'Change the birth date' }).click();
      await expect(page).toHaveTitle('Mia’s birth date · Householdr');
      const date = page.getByLabel('Birth date');
      await expect(date).toHaveValue('2014-03-02');
      await date.fill('2001-03-02');
      const ask = page.getByRole('button', { name: 'Ask the others to agree' });
      await ask.click();
      await expect(
        page.getByRole('link', { name: 'no later than today, and under 18' }),
      ).toBeVisible();
      await expect(date).toHaveValue('2001-03-02');
      if (javaScriptEnabled) await expectAccessible(page, 'a birth date that is refused');
      await date.fill('2013-03-02');
      await ask.focus();
      await page.keyboard.press('Enter');
      await expect(status).toHaveText('The others get an e-mail asking if they agree.');
      await expect(
        page.getByText('You asked to change Mia’s birth date to 2 March 2013.'),
      ).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'a request of one’s own');
      await page.getByRole('link', { name: 'Delete the account' }).click();
      await expect(page.getByText('already waiting for an answer')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Your children' })).toBeVisible();
      await expect(ask).toHaveCount(0);

      await theirs.reload();
      const agree = theirs.getByRole('button', { name: 'I agree' });
      await expect(agree).toHaveAccessibleDescription(/change Mia’s birth date to 2 March 2013/);
      if (javaScriptEnabled) await expectAccessible(theirs, 'a request to answer');
      await expect(
        theirs.getByText('As soon as the last one does, it happens at once.'),
      ).toBeVisible();
      await expect(theirs.getByText('counts in every household Mia is in')).toBeVisible();
      await agree.click();
      await expect(theirStatus).toHaveText('The birth date is changed.');
      if (javaScriptEnabled) {
        const heading = theirs.getByRole('heading', { name: 'Your children' });
        await expect(heading).toBeFocused();
      }

      // Withdrawn once, and then asked again.
      for (const withdrawn of [true, false]) {
        await page.goto('/children');
        await page.getByRole('link', { name: 'Delete the account' }).click();
        await expect(page.getByText('When everyone agrees, Mia is signed out')).toBeVisible();
        if (javaScriptEnabled) await expectAccessible(page, 'asking to delete the account');
        await ask.click();
        await expect(page.getByText('You asked to delete Mia’s account.')).toBeVisible();
        if (!withdrawn) break;
        await page.getByRole('button', { name: 'Withdraw' }).click();
        await expect(status).toHaveText('Withdrawn. Nothing changes.');
      }
      await theirs.reload();
      await agree.click();
      await expect(theirStatus).toHaveText('The account is deleted.');
      await page.goto('/children');
      await expect(page.getByText('You don’t manage a child’s account here now')).toBeVisible();
      await second.close();
    });

    test('a head corrects and deletes a child’s profile once its guardian agrees (ADR-0029)', async ({
      page,
      context,
      baseURL,
      browser,
      accounts,
      account,
    }) => {
      // Kim's guardian isn't in the household.
      const other = { ...account, email: `other-${account.email}` };
      await accounts.add(other);
      for (const { email } of [account, other]) await accounts.addSecondFactor(email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addChild(id, 'Kim', '2016-03-01', other.email);
      await forceFlags(context, baseURL, flags);
      await page.setViewportSize({ width: 320, height: 800 });
      await signIn(page, account, `/households/${id}`);
      const ask = page.getByRole('button', { name: 'Ask the others to agree' });
      const status = page.getByRole('status').filter({ hasText: /./ });

      await page.getByRole('link', { name: 'Correct Kim’s profile' }).click();
      await expect(
        page.getByText('Every parent or guardian who decides about this has to agree.'),
      ).toBeVisible();
      await page.getByLabel('Name').fill('Kimi');
      if (javaScriptEnabled) await expectAccessible(page, 'asking to correct a profile');
      await ask.focus();
      await page.keyboard.press('Enter');
      await expect(status).toHaveText('The others get an e-mail asking if they agree.');
      await expect(page.getByText('You asked to correct Kim’s profile.')).toBeVisible();
      await expect(page.getByText('In Ash Lane')).toBeVisible();
      await expect(page.getByText('New name: Kimi')).toBeVisible();
      await expect(page.getByText('Birth date:')).toHaveCount(0);

      const second = await browser.newContext({ baseURL, javaScriptEnabled });
      await forceFlags(second, baseURL, flags);
      const theirs = await second.newPage();
      await theirs.setViewportSize({ width: 320, height: 800 });
      await signIn(theirs, other, '/');
      await theirs.goto('/security');
      await theirs.getByRole('link', { name: 'Your children' }).click();
      const agree = theirs.getByRole('button', { name: 'I agree' });
      await expect(agree).toHaveAccessibleDescription(
        /correct Kim’s profile\. In a household you’re not in New name: Kimi/,
      );
      await expect(theirs.getByText('Ash Lane')).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(theirs, 'a profile to decide about');
      await agree.click();
      const theirStatus = theirs.getByRole('status').filter({ hasText: /./ });
      await expect(theirStatus).toHaveText('The profile is corrected.');

      await page.goto(`/households/${id}`);
      await page.getByRole('link', { name: 'Correct Kimi’s profile' }).click();
      await page.getByRole('link', { name: 'Delete Kimi’s profile' }).click();
      await expect(page.getByText('When everyone agrees, Kimi leaves the household')).toBeVisible();
      await expect(page.getByText('leaves Ash Lane at once')).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'asking to delete a profile');
      await ask.click();
      await expect(page.getByText('You asked to delete Kimi’s profile.')).toBeVisible();
      await page.goto(`/households/${id}`);
      await page.getByRole('link', { name: 'Correct Kimi’s profile' }).click();
      await expect(page.getByText('already waiting for an answer')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Your children' })).toBeVisible();
      await expect(ask).toHaveCount(0);
      await theirs.reload();
      await agree.click();
      await expect(theirStatus).toHaveText('The profile is deleted.');
      await page.goto(`/households/${id}`);
      await expect(page.getByText('Kimi')).toHaveCount(0);
      await second.close();
    });
  });
}

test('agreeing asks to confirm it’s them after an old sign-in', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  const other = { ...account, email: `other-${account.email}` };
  await accounts.add(other);
  for (const { email } of [account, other]) await accounts.addSecondFactor(email);
  await accounts.addChildAccount(account.email, [], { others: [other.email] });
  await forceFlags(context, baseURL, flags);
  await signIn(page, account, '/');
  await page.goto('/children');
  await page.getByRole('link', { name: 'Delete the account' }).click();
  await page.getByRole('button', { name: 'Ask the others to agree' }).click();
  await expect(page.getByText('You asked to delete Mia’s account.')).toBeVisible();
  await context.clearCookies();
  await forceFlags(context, baseURL, flags);
  await signIn(page, other, '/');
  await page.goto('/children');
  await accounts.signedInLongAgo(other.email);
  await page.getByRole('button', { name: 'I agree' }).click();
  const confirm = page.getByRole('region', { name: 'Confirm it’s you' });
  await expect(confirm).toContainText('Deciding about a child asks for a sign-in');
  await expectAccessible(page, 'to confirm');
});
