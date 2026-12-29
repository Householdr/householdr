import type { Page } from '@playwright/test';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  signIn,
  signInWithForm,
  test,
  withAuthenticator,
} from './fixtures';
import { emailChangeLink, forgetMail, mailTo, takenOverLink } from './mail';

// A child's whole path in the households of two parents (ADR-0010 §1, §4, §7, §9; ADR-0006 §4;
// ADR-0033), from their first device to an account of their own. Each step has tests of its own: this
// one checks that they join up. Each parent and the child have a browser of their own.

const flags = {
  ...{ 'sign-in': true, onboarding: true, passkeys: true, 'password-reset': true },
  ...{ 'children-accounts': true, 'child-approval': true, walkthrough: true },
};

const yearsAgo = (years: number) =>
  Temporal.Now.plainDateISO().subtract({ years, days: 1 }).toString();

const status = (page: Page) => page.getByRole('status').filter({ hasText: /./ });

/** Adds Mia, born nine years ago, to the household `page` shows, with the parent's consent. */
async function addMia(page: Page) {
  const form = page.getByRole('region', { name: 'Add a child' });
  await form.getByLabel('Name').fill('Mia');
  await form.getByLabel('Birth date').fill(yearsAgo(9));
  await form.getByRole('checkbox', { name: 'I have parental responsibility' }).check();
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(form.getByRole('status')).toContainText('Mia is added.');
}

/** Mia's first open task in the plan of household `id`, which she says she did. */
async function doesTask(page: Page, id: string) {
  await page.goto(`/households/${id}/plan`);
  const task = page.getByRole('region', { name: 'Mia (you)' }).getByRole('listitem').first();
  await task.getByRole('checkbox', { name: /^Done: / }).click();
  return task;
}

test('a child of two parents, from the first device to an account of their own', async ({
  page,
  context,
  baseURL,
  browser,
  accounts,
  account,
}) => {
  test.slow();
  const other = { ...account, email: `other-${account.email}` };
  const own = `mia-${test.info().testId}@example.org`;
  for (const email of [own, account.email, other.email]) await forgetMail(email);
  await accounts.add(other);
  for (const { email } of [account, other]) await accounts.addSecondFactor(email);
  const ash = await accounts.addHousehold(account.email, 'Ash Lane');
  const elm = await accounts.addHousehold(other.email, 'Elm Street');
  await forceFlags(context, baseURL, flags);
  const second = await deviceOf(browser, 'other', flags);
  const theirs = await second.newPage();
  const tablet = await deviceOf(browser, 'tablet', flags);
  const mia = await tablet.newPage();
  await withAuthenticator(mia);

  // Each parent adds the child to their own household, where everything is the child's to do.
  await signIn(page, account, `/households/${ash}`);
  await addMia(page);
  await signIn(theirs, other, `/households/${elm}`);
  await addMia(theirs);
  for (const [id, { email }] of [
    [ash, account],
    [elm, other],
  ] as const) {
    await accounts.setShare(id, email, 0);
    await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
    await accounts.publishThisWeek(id);
  }

  // The first device makes the account, and gets a passkey.
  await mia.goto('/sign-in/device?child');
  await mia.getByRole('button', { name: 'Show a code' }).click();
  const code = (await mia.getByRole('code').textContent()) ?? '';
  await page.getByRole('link', { name: 'Correct Mia’s profile' }).click();
  await page.getByRole('link', { name: 'Set up a device for Mia' }).click();
  await page.getByLabel('Code on the new device').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('radio', { name: 'Mia' }).check();
  await page.getByRole('checkbox', { name: 'I have parental responsibility' }).check();
  await page.getByRole('button', { name: 'Approve this device' }).click();
  await mia.getByRole('link', { name: 'Add a passkey' }).click({ timeout: 15_000 });
  const passkeys = mia.getByRole('region', { name: 'Passkeys' });
  await passkeys.getByRole('button', { name: 'Add a passkey' }).click();
  await passkeys.getByRole('button', { name: 'Add the passkey' }).click();
  await expect(passkeys.getByRole('status')).toHaveText('The passkey is added.');

  // What the child does in the first household waits for the parent there.
  await page.goto(`/households/${ash}/approvals`);
  await page.getByRole('button', { name: 'Turn on approval for Mia' }).click();
  await expect(page.getByRole('status')).toHaveText('Approval is on for Mia.');
  await expect(await doesTask(mia, ash)).toContainText('This counts once a head approves it.');
  await page.reload();
  await page.getByRole('button', { name: /^Approve: Dishes, / }).click();
  await expect(page.getByRole('status')).toHaveText('Approved. It counts now.');

  // The other parent looks after the account too, and links it in their own household.
  await page.goto('/children');
  await page.getByRole('link', { name: 'Invite a parent or guardian' }).click();
  await page.getByRole('button', { name: 'Make an invitation link' }).click();
  await theirs.goto(await page.getByLabel('Invitation link', { exact: true }).inputValue());
  await theirs.getByLabel('I have parental responsibility').check();
  await theirs.getByRole('button', { name: 'Accept' }).click();
  await expect(status(theirs)).toHaveText('You now look after the account too.');
  await theirs.goto(`/households/${elm}`);
  await theirs.getByRole('link', { name: 'Correct Mia’s profile' }).click();
  await expect(theirs).toHaveTitle('Correct Mia · Elm Street · Householdr');
  const profile = theirs.url();
  await theirs.getByRole('link', { name: 'Link an existing account to Mia' }).click();
  await theirs.getByRole('radio', { name: 'Mia' }).check();
  await theirs.getByRole('button', { name: 'Link this account' }).click();
  await expect(status(theirs)).toHaveText('The account is linked.');

  // The child finds both households, and approval is only the first one's.
  await mia.goto('/');
  await expect(mia.getByRole('main').getByRole('listitem')).toContainText([
    'Ash Lane',
    'Elm Street',
  ]);
  await expectAccessible(mia, 'the households of a child');
  await mia.goto('/how-it-works#privacy');
  await expect(mia.getByText('Do you have two homes in the app?')).toBeVisible();
  await expect(mia.getByText('Your parent or guardian looks after your account.')).toBeVisible();
  await expectAccessible(mia, 'how it works, for a child with two homes');
  const done = await doesTask(mia, elm);
  await expect(done.getByRole('checkbox', { name: /^Done: / })).toBeChecked();
  await expect(done).not.toContainText('This counts once a head approves it.');

  // Both parents agree that the birth date was wrong, which changes it in both households.
  const corrected = yearsAgo(16);
  await page.goto('/children');
  await page.getByRole('link', { name: 'Change the birth date' }).click();
  await page.getByLabel('Birth date').fill(corrected);
  await page.getByRole('button', { name: 'Ask the others to agree' }).click();
  await expect(status(page)).toHaveText('The others get an e-mail asking if they agree.');
  await theirs.goto('/children');
  await theirs.getByRole('button', { name: 'I agree' }).click();
  await expect(status(theirs)).toHaveText('The birth date is changed.');

  // Unlinking takes the second household away, and leaves the first.
  await theirs.goto(`${profile}/account`);
  await theirs.getByRole('button', { name: 'Unlink this account' }).click();
  await expect(theirs).toHaveURL(`/households/${elm}?unlinked`);
  await expect(theirs.getByRole('list', { name: 'Members' })).toContainText('Mia');
  await theirs.goto(profile);
  await expect(theirs.getByLabel('Birth date')).toHaveValue(corrected);
  await mia.goto('/');
  await expect(mia).toHaveURL(`/households/${ash}`);

  // Old enough now, the child makes the account their own, and both parents are told.
  await mia.goto('/security');
  const section = mia.getByRole('region', { name: 'Make this account your own' });
  await section.getByLabel('Your own e-mail address').fill(own);
  await mia.keyboard.press('Enter');
  await expect(section.getByRole('status')).toContainText(`If ${own} can be used`);
  await mia.goto(await emailChangeLink(own));
  await mia.getByLabel('I accept the terms').check();
  await mia.getByRole('button', { name: 'Make it my own' }).click();
  await expect(mia.getByRole('status')).toContainText('It has started.');
  await accounts.endTakeOverWait(own);
  await mia.goto(await takenOverLink(own));
  // A password, as the device would offer the passkey from before too, which is gone now.
  const password = 'a password of my own';
  await mia.getByLabel('New password').fill(password);
  await mia.getByRole('button', { name: 'Save the new password' }).click();
  await expect(mia.getByRole('listitem')).toHaveCount(10);
  await mia.getByRole('link', { name: 'Continue' }).click();
  await signInWithForm(mia, { email: own, password }, `/households/${ash}`);
  for (const parent of [account, other]) {
    await mailTo(parent.email, 'Your child now runs their own Householdr account');
  }
  for (const parent of [page, theirs]) {
    await parent.goto('/children');
    await expect(parent.getByText('You don’t manage a child’s account here now')).toBeVisible();
  }
  await second.close();
  await tablet.close();
});
