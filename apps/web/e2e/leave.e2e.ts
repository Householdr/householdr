import type { TestInfo } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// Leaving a household at once, from its leave page, which asks only how its history shows the
// member, and names its country's support service in one plain line (ADR-0005 §4, ADR-0018 §2,
// §8).

const flags = { 'sign-in': true, 'two-factor': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** Ash Lane in Belgium, whose head is the test's account, with Alex, an adult with an account. */
const household = async (
  accounts: Parameters<Parameters<typeof test>[2]>[0]['accounts'],
  account: { email: string; password: string },
  testInfo: TestInfo,
) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  return { id, alex };
};

/** Who gets to know, as a member leaves a head behind (ADR-0014 §2, ADR-0018 §8). */
const told =
  'Nobody gets an e-mail or push about it. The household only sees that you’re no longer in it, and heads also get a notice in the app.';

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a member leaves at once, and the household no longer lists them', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      const { id, alex } = await household(accounts, account, testInfo);
      await signIn(page, alex, `/households/${id}`);
      await page.getByRole('link', { name: 'Leave the household' }).click();
      await expect(page).toHaveURL(`/households/${id}/leave`);
      await expect(page).toHaveTitle('Leave Ash Lane · Householdr');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Leave Ash Lane');
      // "Former member" to begin with; nothing else is asked, no reason (ADR-0018 §2).
      const shownAs = page.getByRole('group', {
        name: 'How should the household’s history show you?',
      });
      await expect(shownAs.getByRole('radio', { name: 'As “Former member”' })).toBeChecked();
      await expect(shownAs.getByRole('radio', { name: 'Under your name, Alex' })).not.toBeChecked();
      await expect(shownAs).toHaveAccessibleDescription(
        'In a small household, people may still work out who “Former member” is.',
      );
      await expect(page.getByRole('textbox')).toHaveCount(0);
      await expect(page.getByText(told)).toBeVisible();
      await expect(
        page.getByText('What you still had to do goes to others who can do it'),
      ).toBeVisible();
      await expect(page.getByText('To come back, you need a new invitation')).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page);

      await page.getByRole('button', { name: 'Leave the household' }).click();
      await expect(page).toHaveURL('/?left');
      await expect(page.getByRole('status')).toHaveText('You’ve left the household.');
      await expect(page.getByText('You’re not in a household.')).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'left');
      // Nothing of the household is theirs any more.
      await page.goto(`/households/${id}`);
      await expect(page.getByRole('heading', { name: 'Ash Lane' })).toHaveCount(0);

      await signIn(page, account, `/households/${id}`);
      await expect(page.getByRole('list').getByText('Alex')).toHaveCount(0);
    });

    test('the last head names who becomes head, who is head once they have left', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      const { id } = await household(accounts, account, testInfo);
      const sam = { email: `${testInfo.testId}-sam@example.org`, password: account.password };
      await accounts.add(sam);
      await accounts.addMember(sam.email, id, 'Sam');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/leave`);
      await expect(page.getByText('You’re the household’s last head')).toBeVisible();
      const successor = page.getByRole('group', { name: 'Who becomes head?' });
      // No one in particular to begin with, which gives it to whoever has been there longest.
      await expect(
        successor.getByRole('radio', {
          name: 'No one in particular: Alex, who has been in the household longest',
        }),
      ).toBeChecked();
      await expect(successor.getByRole('radio')).toHaveCount(3);
      // Someone they name is told by push or e-mail, so nothing here says that nobody is.
      await expect(page.getByText(told)).toHaveCount(0);
      await expect(
        page.getByText('The one exception is someone you choose as head: they’re told that'),
      ).toBeVisible();
      await expect(successor).toContainText(
        'Someone you choose is told that they’re head now and that you left, by push or e-mail unless they turned that off, and can still say no.',
      );
      if (javaScriptEnabled) await expectAccessible(page, 'last head');
      await successor.getByRole('radio', { name: 'Sam', exact: true }).check();
      await page.getByRole('button', { name: 'Leave the household' }).click();
      await expect(page).toHaveURL('/?left');

      await signIn(page, sam, `/households/${id}`);
      const members = page.getByRole('list', { name: 'Members', exact: true });
      await expect(members.getByRole('listitem')).toHaveCount(2);
      await expect(members.getByRole('listitem').filter({ hasText: 'Sam (you)' })).toContainText(
        'Head',
      );
      // Sam is asked whether they take it on, and to set up two factors (ADR-0010 §3).
      const named = page.getByRole('region', { name: 'You’re head now' });
      await expect(named).toContainText('named you head when they left. Do you take it on?');
      const secure = page.getByRole('region', { name: 'Secure your account' });
      await expect(secure.getByRole('link', { name: 'Go to the security page' })).toHaveAttribute(
        'href',
        '/security',
      );
      if (javaScriptEnabled) await expectAccessible(page, 'named head');
      // Declining passes it to Alex, who has been in the household longest.
      await named.getByRole('button', { name: 'Decline' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'declined' })).toHaveText(
        'You declined. Someone else is head now.',
      );
      await expect(named).toHaveCount(0);
      await expect(secure).toHaveCount(0);
      await expect(members.getByRole('listitem').filter({ hasText: 'Alex' })).toContainText('Head');
      await expect(members.getByRole('listitem').filter({ hasText: 'Sam (you)' })).toContainText(
        'Adult',
      );
    });

    test('is shown the page again when leaving closes the household by now', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const { id, alex } = await household(accounts, account, testInfo);
      await signIn(page, alex, `/households/${id}`);
      await page.goto(`/households/${id}/leave`);
      const warning = page.getByText('You’re the only adult with an account in the household');
      await expect(warning).toHaveCount(0);
      const device = await deviceOf(browser, 'head', flags, { javaScriptEnabled });
      try {
        // The last head leaves, and Alex is now the only adult with an account.
        const head = await device.newPage();
        await signIn(head, account, `/households/${id}`);
        await head.goto(`/households/${id}/leave`);
        await head.getByRole('button', { name: 'Leave the household' }).click();
        await expect(head).toHaveURL('/?left');
      } finally {
        await device.close();
      }

      await page.getByRole('radio', { name: 'Under your name, Alex' }).check();
      await page.getByRole('button', { name: 'Leave the household' }).click();
      const refused = page.getByRole('region', { name: 'You’re still in the household' });
      await expect(refused).toBeFocused();
      await expect(refused).toContainText('The household changed since you opened this page');
      await expect(warning).toHaveCount(1);
      // Nobody will see its history, so it asks no longer how that shows them.
      await expect(page.getByRole('radio')).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'warned that it closes');
      // Sam joins before Alex sends it again, so it closes no longer, and Sam becomes head.
      const sam = { email: `${testInfo.testId}-sam@example.org`, password: account.password };
      await accounts.add(sam);
      await accounts.addMember(sam.email, id, 'Sam');
      await page.getByRole('button', { name: 'Leave and close the household' }).click();
      await expect(refused).toBeFocused();
      await expect(warning).toHaveCount(0);
      await expect(page.getByRole('radio', { name: 'No one in particular: Sam' })).toBeChecked();
      await expect(page.getByRole('radio', { name: 'As “Former member”' })).toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'no longer closes');
      await page.getByRole('button', { name: 'Leave the household' }).click();
      await expect(page).toHaveURL('/?left');
    });

    test('a member named head takes it on, and isn’t asked again', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      const { id, alex } = await household(accounts, account, testInfo);
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/leave`);
      const successor = page.getByRole('group', { name: 'Who becomes head?' });
      // The only one who can become head can't decline it, so nothing says they can.
      await expect(successor).toContainText(
        'If you pick Alex by name, they’re told that they’re head now and that you left, by push or e-mail unless they turned that off. With the first choice, they only see it in the app.',
      );
      await expect(successor).not.toContainText('can still say no');
      await successor.getByRole('radio', { name: 'Alex', exact: true }).check();
      await page.getByRole('button', { name: 'Leave the household' }).click();
      await expect(page).toHaveURL('/?left');

      await signIn(page, alex, `/households/${id}`);
      const named = page.getByRole('region', { name: 'You’re head now' });
      // The only adult with an account can't decline it.
      await expect(named).toContainText('you stay head');
      await expect(named.getByRole('button', { name: 'Decline' })).toHaveCount(0);
      await named.getByRole('button', { name: 'Take it on' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'head' })).toHaveText(
        'You’re the household’s head.',
      );
      await expect(named).toHaveCount(0);
      await page.reload();
      await expect(named).toHaveCount(0);
    });
  });
}

test('names the support service of the household’s country in one plain line', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id, alex } = await household(accounts, account, testInfo);
  await signIn(page, alex, `/households/${id}`);
  await page.goto(`/households/${id}/leave`);
  const line = page.getByText('If you don’t feel safe at home, 1712 can help:');
  await expect(line).toHaveText(
    'If you don’t feel safe at home, 1712 can help: call 1712 or go to www.1712.be.',
  );
  await expect(line.getByRole('link', { name: 'www.1712.be' })).toHaveAttribute(
    'href',
    'https://www.1712.be',
  );
  // No heading of its own, nothing that stands out on a shared screen (ADR-0018 §8).
  await expect(page.getByRole('heading')).toHaveCount(1);
});

test('a head beside another head is told what any member is, and isn’t asked who becomes head', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex', 'head');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/leave`);
  await expect(page.getByText(told)).toBeVisible();
  await expect(page.getByRole('group', { name: 'Who becomes head?' })).toHaveCount(0);
});

test('the last adult with an account is told that leaving closes the household', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/leave`);
  await expect(
    page.getByText('You’re the only adult with an account in the household'),
  ).toBeVisible();
  await expect(
    page.getByText('an e-mail saying that the household has closed, but not who closed it or why.'),
  ).toBeVisible();
  await expect(page.getByText('You can’t undo this.')).toBeVisible();
  await expect(page.getByText('notice in the app')).toHaveCount(0);
  // No one is left to take work over, or to invite them again.
  await expect(page.getByText('goes to others')).toHaveCount(0);
  await expect(page.getByText('you need a new invitation')).toHaveCount(0);
  await expect(page.getByText('people may still work out who')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Leave the household' })).toHaveCount(0);
  // Nor to see how its history shows them (ADR-0018 §2, clarification).
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expectAccessible(page, 'last adult');
  await page.getByRole('button', { name: 'Leave and close the household' }).click();
  await expect(page).toHaveURL('/?left');
});
