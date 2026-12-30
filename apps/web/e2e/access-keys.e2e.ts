import type { Page } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';
import { forgetMail, mailTo } from './mail';

// An access key for someone's own tools (ADR-0025): made on the security page, shown once, used by a
// tool, told of on every device, and ended.

const flags = { 'sign-in': true, onboarding: true, 'two-factor': true, 'access-keys': true };

/** What making a key agrees to, above the button. */
const agreement =
  'Whoever has this key can read your tasks. If you choose so below, they can also mark them as ' +
  'done and undo that. The tool you put it in, and the company behind it, can read your tasks and ' +
  'may store them. That can be an AI company. It may be outside Europe, such as in the United ' +
  'States, where your data may be less well protected. We have no contract with it. ' +
  'An AI assistant acts on what it reads, also on task names that others in your household typed. ' +
  'It can get things wrong, so check what it did. Use a key only in a tool of your own. In a work ' +
  'account, everyone there may be able to use it. ' +
  'If you press the button, you agree to this. You can end the key here at any time.';

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** What a tool with `key` gets from the API. */
const asked = async (page: Page, key: string, method = 'GET', path = '/api/v1/tasks') => {
  const response = await page.request.fetch(path, {
    method,
    // SvelteKit takes a request that changes something, without a type, for another site's form.
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
  });
  const text = await response.text();
  return { status: response.status(), body: text ? (JSON.parse(text) as unknown) : null };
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

    test('a member makes a key, a tool marks a task done with it, and they end it', async ({
      page,
      accounts,
      account,
    }) => {
      await forgetMail(account.email);
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addTask(id, { name: 'Dust', duration: 15, frequency: 'biweekly' });
      await accounts.publishThisWeek(id);
      await signIn(page, account, `/households/${id}`);
      await page.goto('/security');
      const section = page.getByRole('region', { name: 'Access keys' });
      const make = section.getByRole('button', { name: 'I agree, make a key' });
      await expect(make).toHaveAccessibleDescription(agreement);
      const mayMark = section.getByLabel('The tool may also mark my tasks as done and undo that');
      await expect(mayMark).not.toBeChecked();
      if (javaScriptEnabled) await expectFits(page);
      await section.getByLabel('Name of the tool').fill('Kitchen screen');
      await mayMark.check();
      await make.focus();
      await page.keyboard.press('Enter');

      const field = section.getByLabel('Your new key');
      await expect(field).toHaveValue(/^[\w-]{43}$/);
      // The notice waits for the next page: without JavaScript, leaving this one loses the key.
      const notice = page.getByRole('complementary', { name: 'A new access key' });
      await expect(notice).toHaveCount(0);
      if (javaScriptEnabled) {
        await expect(field).toBeFocused();
        await expectAccessible(page, 'a new key');
        await expectFits(page);
      }
      await expect(section.getByRole('listitem')).toContainText(
        'It can read your tasks, mark them as done and undo that.',
      );
      // What a tool asks for besides the key, and how to connect one.
      const { origin } = new URL(page.url());
      await expect(section.getByRole('definition')).toHaveText([
        `${origin}/mcp`,
        `${origin}/api/v1`,
      ]);
      await expect(section.getByRole('link', { name: 'How to connect a tool' })).toHaveAttribute(
        'href',
        /\/docs\/api\.md$/,
      );
      const key = await field.inputValue();
      const mail = await mailTo(account.email, 'An access key was made in your Householdr account');
      expect(mail).not.toContain(key);

      const read = await asked(page, key);
      expect(read).toMatchObject({
        status: 200,
        body: { tasks: [{ name: 'Dust', household: 'Ash Lane', done: false }] },
      });
      const { tasks } = read.body as { tasks: { id: string }[] };
      const done = `/api/v1/tasks/${tasks[0]?.id ?? ''}/done`;
      expect(await asked(page, key, 'PUT', done)).toEqual({ status: 204, body: null });
      expect(await asked(page, key)).toMatchObject({ body: { tasks: [{ done: true }] } });
      expect(await asked(page, key, 'DELETE', done)).toEqual({ status: 204, body: null });
      expect(await asked(page, key)).toMatchObject({ body: { tasks: [{ done: false }] } });

      // It isn't shown again, and the page to leave the household says there is one.
      await page.goto(`/households/${id}/leave`);
      await expect(page.getByText('You have an access key for your own tools.')).toBeVisible();
      await expect(notice).toBeVisible();
      if (javaScriptEnabled) {
        await expectAccessible(page, 'leaving with a key');
        await expectFits(page);
      }
      await page.getByRole('main').getByRole('link', { name: 'Go to your access keys' }).click();
      await expect(page).toHaveURL('/security#access-keys');
      await expect(field).toHaveCount(0);

      await section.getByRole('button', { name: 'End this key' }).click();
      await expect(section.getByRole('status')).toHaveText(
        'The key has ended. You can remove it from your tool too.',
      );
      if (javaScriptEnabled) {
        await expect(section.getByRole('heading', { name: 'Access keys' })).toBeFocused();
      }
      const never = await asked(page, 'x'.repeat(43));
      expect(never).toEqual({ status: 401, body: { error: 'unknown-key' } });
      expect(await asked(page, key)).toEqual(never);
    });

    test('every device tells of a new key until it was seen there', async ({
      page,
      browser,
      account,
    }) => {
      const laptop = await deviceOf(browser, 'laptop', flags, { javaScriptEnabled });
      const elsewhere = await laptop.newPage();
      await signIn(elsewhere, account, '/');
      await signIn(page, account, '/');
      await page.goto('/security');
      const section = page.getByRole('region', { name: 'Access keys' });
      await section.getByLabel('Name of the tool').fill('Kitchen screen');
      await section.getByRole('button', { name: 'I agree, make a key' }).click();
      const key = await section.getByLabel('Your new key').inputValue();

      const notice = elsewhere.getByRole('complementary', { name: 'A new access key' });
      for (const path of ['/account', '/']) {
        await elsewhere.goto(path);
        await expect(notice).toContainText('“Kitchen screen”. It can read your tasks.');
      }
      if (javaScriptEnabled) {
        await expectAccessible(elsewhere, 'the notice of a new key');
        await expectFits(elsewhere);
      }
      await notice.getByRole('button', { name: 'OK, I’ve seen it' }).focus();
      await elsewhere.keyboard.press('Enter');
      await expect(notice).toHaveCount(0);
      if (javaScriptEnabled) {
        await expect(elsewhere).toHaveURL('/');
        await expect(elsewhere.getByRole('heading', { level: 1 })).toBeFocused();
      }
      await elsewhere.goto('/account');
      await expect(notice).toHaveCount(0);

      // It is still told of on the other device, which leads to the key.
      await page.goto('/account');
      const here = page.getByRole('complementary', { name: 'A new access key' });
      await here.getByRole('link', { name: 'Go to your access keys' }).click();
      const devices = page.getByRole('region', { name: 'Signed-in devices' });
      const others = devices.getByRole('button', { name: 'Sign out all other devices' });
      await expect(others).toHaveAccessibleDescription('This also ends your access keys.');
      expect((await asked(page, key)).status).toBe(200);
      await others.click();
      await expect(devices.getByRole('status')).toHaveText('All other devices are signed out.');
      await expect(here).toHaveCount(0);
      expect((await asked(page, key)).status).toBe(401);
      await laptop.close();
    });

    test('after an old sign-in, they confirm it’s them first', async ({
      page,
      accounts,
      account,
    }) => {
      await signIn(page, account, '/');
      await page.goto('/security');
      const section = page.getByRole('region', { name: 'Access keys' });
      await section.getByLabel('Name of the tool').fill('Kitchen screen');
      await accounts.signedInLongAgo(account.email);
      await section.getByRole('button', { name: 'I agree, make a key' }).click();
      await expect(page).toHaveURL('/security?confirm=access-key');
      // It is on this same page, so it sends nobody to another one.
      await expect(section).toContainText('Do that first, then you can make it here.');
      await expect(section).not.toContainText('on the security page');
      const confirm = page.getByRole('region', { name: 'Confirm it’s you' });
      await expect(confirm).toContainText('Making an access key asks for a sign-in');
      await confirm.getByLabel('Password').fill(account.password);
      await confirm.getByRole('button', { name: 'Confirm' }).click();
      await expect(
        page.getByRole('status').filter({ hasText: 'you can make an access key' }),
      ).toBeVisible();
      await section.getByLabel('Name of the tool').fill('Kitchen screen');
      await section.getByRole('button', { name: 'I agree, make a key' }).click();
      await expect(section.getByLabel('Your new key')).toBeVisible();
    });
  });
}
