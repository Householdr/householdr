import { readFile } from 'node:fs/promises';
import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';
import { forgetMail, mailTo } from './mail';

// Download my data on the account's own page (ADR-0012 §6, clarification): asked for, built by the
// worker, announced by e-mail (ADR-0014 §2) and downloaded while signed in. Behind its release flag
// (CODE-20).

const flags = { 'sign-in': true, onboarding: true, 'account-page': true, 'data-export': true };

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a member downloads everything kept about them', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      await forgetMail(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto('/account');
      const section = page.getByRole('region', { name: 'Your data' });
      if (javaScriptEnabled) await expectAccessible(page, 'the account page with an export');
      await section.getByRole('button', { name: 'Ask for a copy of your data' }).click();
      await expect(section.getByRole('status')).toHaveText(
        'Your copy is being made. You get an e-mail when it’s ready.',
      );
      await expect(section.getByRole('button')).toHaveCount(0);
      // The button leaves, so the focus goes to the section's heading (UI-7).
      if (javaScriptEnabled) {
        await expect(section.getByRole('heading', { name: 'Your data' })).toBeFocused();
      }

      const mail = await mailTo(account.email, 'Your Householdr data is ready to download');
      const link = /https?:\/\/\S+/.exec(mail)?.[0] ?? '';
      expect(new URL(link).pathname).toBe('/account');
      await page.goto('/account');
      if (javaScriptEnabled) await expectAccessible(page, 'an export that is ready');
      const downloading = page.waitForEvent('download');
      await section.getByRole('link', { name: 'Download your data' }).click();
      const download = await downloading;
      expect(download.suggestedFilename()).toBe('householdr-data.json');
      expect(JSON.parse(await readFile(await download.path(), 'utf8'))).toMatchObject({
        account: { email: account.email },
        households: [{ name: 'Ash Lane', memberships: [{ name: 'Robin' }] }],
      });

      // Once downloaded, a new one can be asked for.
      await page.goto('/account');
      await section.getByRole('button', { name: 'Ask for a new copy' }).click();
      await expect(section.getByRole('status')).toHaveText(
        'Your copy is being made. You get an e-mail when it’s ready.',
      );
    });
  });
}

test('it isn’t there while its flag is off (CODE-20)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'data-export': false });
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto('/account');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Your data' })).toHaveCount(0);
  expect((await page.goto('/account/export'))?.status()).toBe(404);
});
