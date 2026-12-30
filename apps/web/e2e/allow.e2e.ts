import type { BrowserContext, Page } from '@playwright/test';
import {
  addPasskeyOnPage,
  expect,
  expectAccessible,
  forceFlags,
  signIn,
  test,
  typeSignIn,
  withAuthenticator,
} from './fixtures';

// Allowing an assistant to see your tasks (ADR-0053 §3): signing in first and coming back, allowing it
// or not, and an app that can't connect. The assistant's own site is a page of the test.

const flags = {
  ...{ 'sign-in': true, onboarding: true, passkeys: true, 'two-factor': true },
  ...{ 'access-keys': true, 'allow-assistants': true },
};
// The browser never finds the assistant's real site, also where a redirect passes the test's page by.
// Only Chromium can be told so: another browser would open the real one.
test.skip(({ browserName }) => browserName !== 'chromium', 'It would open the real site.');
test.use({
  launchOptions: { args: ['--host-resolver-rules=MAP chatgpt.com ~NOTFOUND'] },
});

const returnTo = 'https://chatgpt.com/connector_platform_oauth_redirect';
const asks = {
  response_type: 'code',
  client_id: 'https://chatgpt.com/oauth/client.json',
  redirect_uri: returnTo,
  code_challenge: 'a'.repeat(43),
  code_challenge_method: 'S256',
  state: 'theirs',
};
const asking = (changes: Record<string, string> = {}) =>
  `/allow?${new URLSearchParams({ ...asks, ...changes }).toString()}`;

/** The assistant's site, and what the browser came back to it with. */
const assistantSite = async (context: BrowserContext) => {
  const visits: { answer: Record<string, string>; referrer: string | undefined }[] = [];
  await context.route('https://chatgpt.com/**', async (route) => {
    const request = route.request();
    const { searchParams } = new URL(request.url());
    visits.push({ answer: Object.fromEntries(searchParams), referrer: request.headers().referer });
    await route.fulfill({
      contentType: 'text/html',
      body: '<html data-hydrated><h1>The assistant</h1></html>',
    });
  });
  return visits;
};
const arrived = (page: Page) =>
  expect(page.getByRole('heading', { name: 'The assistant' })).toBeVisible();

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

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('someone signs in first, comes back and allows it', async ({
      page,
      context,
      baseURL,
      account,
      accounts,
    }) => {
      const visits = await assistantSite(context);
      await accounts.addHousehold(account.email, 'Ash Lane');
      await page.goto(asking());
      await expect(page).toHaveURL('/sign-in?next=allow');
      await typeSignIn(page, account);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page).toHaveURL(asking());
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        'Allow ChatGPT to see your tasks?',
      );
      await expect(page.getByText(`You are signed in as ${account.email}`)).toBeVisible();
      await expect(page.getByText('Your household: Ash Lane')).toBeVisible();
      await expect(page.getByText('You then go back to chatgpt.com.')).toBeVisible();
      const box = page.getByLabel('ChatGPT may also mark my tasks as done');
      await expect(box).not.toBeChecked();
      if (javaScriptEnabled) {
        await expectAccessible(page);
        await expectFits(page);
      }

      // A wrong password connects nothing, and the box stays as it was.
      await box.check();
      await page.getByLabel('Your current password').fill('not this one');
      await page.getByRole('button', { name: 'I agree, allow' }).click();
      await expect(page.getByRole('region', { name: 'ChatGPT isn’t connected' })).toBeVisible();
      await expect(box).toBeChecked();
      expect(visits).toEqual([]);
      if (javaScriptEnabled) await expectAccessible(page, 'refused');

      await page.getByLabel('Your current password').fill(account.password);
      const sent = page.waitForRequest((request) => request.url().startsWith(returnTo));
      await page.getByRole('button', { name: 'I agree, allow' }).click();
      const request = await sent;
      if (javaScriptEnabled) await arrived(page);
      else {
        // The page's policy lets the form lead there: only the site itself isn't found (§5).
        await expect.poll(() => request.failure()?.errorText).toBe('net::ERR_NAME_NOT_RESOLVED');
        await expect(page).toHaveURL('chrome-error://chromewebdata/');
      }
      const { origin } = new URL(baseURL ?? '');
      expect(Object.fromEntries(new URL(request.url()).searchParams)).toEqual({
        code: expect.stringMatching(/^[\w-]{43}$/) as unknown as string,
        state: 'theirs',
        iss: origin,
      });
      // At most our own origin, which the answer names too, and never the page's address.
      expect([undefined, `${origin}/`]).toContain(request.headers().referer);
      await page.goto('/security');
      const keys = page.getByRole('region', { name: 'Access keys' });
      await expect(keys.getByRole('listitem')).toContainText('ChatGPT');
      await keys.getByRole('button', { name: 'End this connection' }).click();
      await expect(keys.getByRole('status').first()).toHaveText(
        'The connection has ended. End it in ChatGPT too.',
      );
      await expect(keys.getByRole('listitem')).toHaveCount(0);
    });

    test('someone doesn’t allow it, and it gets nothing', async ({ page, context, account }) => {
      const visits = await assistantSite(context);
      await signIn(page, account, '/');
      await page.goto(asking());
      await page.getByRole('link', { name: 'Don’t allow' }).click();
      await arrived(page);
      expect(visits).toMatchObject([
        { answer: { error: 'access_denied', state: 'theirs' }, referrer: undefined },
      ]);
    });

    test('another account can be used, which comes back too', async ({
      page,
      account,
      accounts,
    }) => {
      const otherAccount = { ...account, email: `other-${account.email}` };
      await accounts.add(otherAccount);
      await signIn(page, account, '/');
      await page.goto(asking());
      await page.getByRole('button', { name: 'Sign out and use another account' }).click();
      await expect(page).toHaveURL('/sign-in?next=allow');
      await typeSignIn(page, otherAccount);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page.getByText(`You are signed in as ${otherAccount.email}`)).toBeVisible();
    });
  });
}

test('someone allows it with a passkey and the keyboard only', async ({
  page,
  context,
  account,
}) => {
  const visits = await assistantSite(context);
  await signIn(page, account, '/');
  await page.goto('/security');
  await withAuthenticator(page);
  await addPasskeyOnPage(page, account.password);
  await page.goto(asking());
  const tabTo = async (name: string) => {
    for (let pressed = 0; pressed < 30; pressed++) {
      const focused = page.locator(':focus');
      if ((await focused.count()) > 0 && (await focused.textContent())?.trim() === name) return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`The keyboard doesn’t reach ${name}.`);
  };
  await expect(page.getByRole('button', { name: 'Use a passkey instead' })).toBeVisible();
  await tabTo('I agree, allow');
  await tabTo('Use a passkey instead');
  await page.keyboard.press('Enter');
  await arrived(page);
  expect(visits[0]?.answer).toHaveProperty('code');
});

test('an app that we don’t know can’t connect, and leads nowhere', async ({ page, context }) => {
  const visits = await assistantSite(context);
  await page.goto(asking({ client_id: 'https://evil.example/client.json' }));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This app can’t connect');
  await expect(page.getByRole('main')).not.toContainText('evil.example');
  await expectAccessible(page);
  await expectFits(page);
  // An assistant that we know, asking something else, hears that itself.
  await page.goto(asking({ code_challenge_method: 'plain' }));
  await arrived(page);
  expect(visits).toMatchObject([{ answer: { error: 'invalid_request' } }]);
});
