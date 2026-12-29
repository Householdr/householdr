import type { Page } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';
import { forgetMail, mailTo } from './mail';

// The private address of someone's own calendar (ADR-0041): made on the account page, shown once,
// fetched by a calendar app, and ended.

const flags = { 'sign-in': true, onboarding: true, 'two-factor': true, 'calendar-address': true };

/** What making an address agrees to, above the button. */
const agreement =
  'Google, Apple and Microsoft are American companies, so your tasks can go to the United States. ' +
  'Your data may be less well protected there than in Europe. We have no contract with your ' +
  'calendar service about your data. If you press the button, you agree to this. You can end the ' +
  'address here at any time.';

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** What a calendar app gets at `address`. */
const fetched = async (page: Page, address: string) => {
  const response = await page.request.get(address);
  return { status: response.status(), headers: response.headers(), text: await response.text() };
};

/** Checks that nothing scrolls sideways at 320 px, also with text at 200% (UI-16). */
const expectFits = async (page: Page) => {
  const before = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 800 });
  for (const size of ['200%', '100%']) {
    const [scroll, client] = await page.evaluate((fontSize) => {
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      return [root.scrollWidth, root.clientWidth];
    }, size);
    expect(scroll, `text at ${size}`).toBe(client);
  }
  if (before) await page.setViewportSize(before);
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a member makes an address, follows their tasks there, and ends it', async ({
      page,
      accounts,
      account,
    }) => {
      await forgetMail(account.email);
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addTask(id, { name: 'Windows, inside', duration: 15, frequency: 'biweekly' });
      await accounts.addTask(id, { name: 'Dust', duration: 15, frequency: 'biweekly' });
      await accounts.publishThisWeek(id);
      await signIn(page, account, `/households/${id}`);
      await page.goto('/account/calendar');
      const section = page.getByRole('main');
      await expect(section).toContainText('anyone with the address can read them');
      await expect(
        section.getByRole('button', { name: 'I agree, make an address' }),
      ).toHaveAccessibleDescription(agreement);
      if (javaScriptEnabled) await expectFits(page);
      if (javaScriptEnabled) await expectAccessible(page, 'before an address');
      await section.getByRole('button', { name: 'I agree, make an address' }).focus();
      await page.keyboard.press('Enter');

      const field = section.getByLabel('The address of your calendar');
      await expect(field).toHaveValue(/\/calendar\/[\w-]{43}\.ics$/);
      if (javaScriptEnabled) {
        await expect(field).toBeFocused();
        await expectAccessible(page, 'a new address');
        await expectFits(page);
      }
      await expect(section).toContainText('You have an address, made on');
      await expect(
        section.getByRole('button', { name: 'I agree, make a new address' }),
      ).toHaveAccessibleDescription(
        `${agreement} Lost the address? A new one ends the one you have.`,
      );
      const address = await field.inputValue();
      const calendar = await fetched(page, address);
      expect(calendar.status).toBe(200);
      expect(calendar.headers).toMatchObject({
        'content-type': 'text/calendar; charset=utf-8',
        'cache-control': 'private, no-store',
        'referrer-policy': 'same-origin',
      });
      expect(calendar.headers).not.toHaveProperty('set-cookie');
      expect(calendar.text).toContain('SUMMARY:2 tasks for this week\r\n');
      expect(calendar.text).toContain('DESCRIPTION:Dust\\nWindows\\, inside\r\n');

      const mail = await mailTo(account.email, 'An address was made for your Householdr calendar');
      expect(mail).not.toContain('.ics');

      // It isn't shown again, and the page to leave the household says there is one.
      await page.goto(`/households/${id}/leave`);
      await expect(page.getByText('Your calendar has a private address.')).toBeVisible();
      if (javaScriptEnabled) {
        await expectAccessible(page, 'leaving with an address');
        await expectFits(page);
      }
      await page.getByRole('link', { name: 'Go to your account' }).click();
      await page.getByRole('link', { name: /^Your calendar Address made on / }).click();
      await expect(field).toHaveCount(0);

      await section.getByRole('button', { name: 'End the address' }).click();
      await expect(section.getByRole('status')).toHaveText(
        'The address has ended. You can remove the calendar from your calendar app too.',
      );
      if (javaScriptEnabled) {
        await expect(section.getByRole('heading', { name: 'Your calendar' })).toBeFocused();
      }
      const ended = await fetched(page, address);
      const never = await fetched(page, address.replace(/[\w-]{43}/, 'x'.repeat(43)));
      expect([ended.status, never.status]).toEqual([404, 404]);
      expect(ended.text).toBe(never.text);
    });

    for (const way of ['the e-mail', 'the security page'] as const) {
      test(`an address made on a device that is signed out since ends through ${way}`, async ({
        page,
        browser,
        account,
      }) => {
        await forgetMail(account.email);
        const laptop = await deviceOf(browser, 'laptop', flags, { javaScriptEnabled });
        const elsewhere = await laptop.newPage();
        await signIn(elsewhere, account, '/');
        await elsewhere.goto('/account/calendar');
        await elsewhere.getByRole('button', { name: 'I agree, make an address' }).click();
        const address = await elsewhere.getByLabel('The address of your calendar').inputValue();
        await signIn(page, account, '/');
        await page.goto('/security');
        const devices = page.getByRole('region', { name: 'Signed-in devices' });
        await devices.getByRole('button', { name: 'Sign out', exact: true }).click();
        await expect(devices.getByRole('status')).toHaveText('That device is signed out.');
        expect((await fetched(page, address)).status).toBe(200);

        const others = devices.getByRole('button', { name: 'Sign out all other devices' });
        await expect(others).toHaveAccessibleDescription(
          'This also ends the private address of your calendar.',
        );
        if (way === 'the e-mail') {
          const mail = await mailTo(
            account.email,
            'An address was made for your Householdr calendar',
          );
          expect(mail).not.toContain('.ics');
          await page.goto(/Go to your account:\s+(\S+)/.exec(mail)?.[1] ?? '');
          await page.getByRole('link', { name: /^Your calendar Address made on / }).click();
          await page.getByRole('button', { name: 'End the address' }).click();
          await expect(page.getByText('The address has ended.')).toBeVisible();
        } else {
          if (javaScriptEnabled) await expectAccessible(page, 'an address, no other devices');
          await others.focus();
          await page.keyboard.press('Enter');
          await expect(devices.getByRole('status')).toHaveText('All other devices are signed out.');
          await expect(others).toHaveCount(0);
        }
        expect((await fetched(page, address)).status).toBe(404);
        await laptop.close();
      });
    }

    test('after an old sign-in, they confirm it’s them first', async ({
      page,
      accounts,
      account,
    }) => {
      await signIn(page, account, '/');
      await page.goto('/account/calendar');
      const section = page.getByRole('main');
      const make = section.getByRole('button', { name: 'I agree, make an address' });
      await expect(make).toBeVisible();
      await accounts.signedInLongAgo(account.email);
      await make.click();
      await section.getByRole('link', { name: 'Confirm it’s you' }).click();
      await expect(page).toHaveURL('/security?confirm=calendar-address');
      const confirm = page.getByRole('region', { name: 'Confirm it’s you' });
      await expect(confirm).toContainText('Making an address for your calendar asks for a sign-in');
      await confirm.getByLabel('Password').fill(account.password);
      await confirm.getByRole('button', { name: 'Confirm' }).click();
      await expect(
        page.getByRole('status').filter({ hasText: 'you can make an address' }),
      ).toBeVisible();
      await page.getByRole('link', { name: 'Back to your account' }).first().click();
      await expect(page).toHaveURL('/account/calendar');
      await make.click();
      await expect(section.getByLabel('The address of your calendar')).toBeVisible();
    });
  });
}
