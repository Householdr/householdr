import { createECDH, randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, forceFlags, signIn, signOut, test } from './fixtures';

// Push on a device, from the notification settings page (ADR-0014 §7, clarification): turned on
// with the browser's permission, saved with the account and this device's session, and turned off
// again. A headless browser has no push service to subscribe with and asks nobody for permission,
// so the tests stand in for both: a person who allows notifications, and a PushManager that hands
// out a subscription of the test's own. The rest is real: our service worker's registration, and
// what the server keeps.

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** Where the stand-in for the browser keeps its subscription's key. */
const held = 'e2e-push-subscription';

/**
 * Stands in for a person allowing notifications when asked, and for the browser's push service,
 * with a subscription whose endpoint is `endpoint`. The browser keeps the key it was made with, as
 * `held` in its storage, and makes no second one with another key.
 */
const withPushService = (page: Page, endpoint: string) =>
  page.addInitScript(
    ({ address, keys, held }) => {
      const allowed = 'e2e-notifications-allowed';
      Object.defineProperty(Notification, 'permission', {
        get: () => (localStorage.getItem(allowed) ? 'granted' : 'default'),
      });
      Notification.requestPermission = () => {
        localStorage.setItem(allowed, 'yes');
        return Promise.resolve('granted');
      };
      const subscription = (key: string) => ({
        endpoint: address,
        expirationTime: null,
        options: {
          userVisibleOnly: true,
          applicationServerKey: Uint8Array.from(key.split(','), Number).buffer,
        },
        toJSON: () => ({
          endpoint: address,
          expirationTime: null,
          keys,
        }),
        unsubscribe: () => {
          localStorage.removeItem(held);
          return Promise.resolve(true);
        },
      });
      PushManager.prototype.subscribe = function (options) {
        const made = options?.applicationServerKey;
        if (!(made instanceof Uint8Array)) throw new Error('No key to subscribe with');
        const key = String(made);
        if ((localStorage.getItem(held) ?? key) !== key) {
          return Promise.reject(new DOMException('Another key', 'InvalidStateError'));
        }
        localStorage.setItem(held, key);
        return Promise.resolve(subscription(key) as unknown as PushSubscription);
      };
      PushManager.prototype.getSubscription = function () {
        const key = localStorage.getItem(held);
        const found = key ? subscription(key) : null;
        return Promise.resolve(found as unknown as PushSubscription | null);
      };
    },
    {
      address: endpoint,
      held,
      // A browser's P-256 public key and 16-byte secret, of the test's own.
      keys: {
        p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
        auth: randomBytes(16).toString('base64url'),
      },
    },
  );

const section = (page: Page) => page.getByRole('region', { name: 'Push on this device' });

test('a member turns push on for this device, and off again', async ({
  page,
  accounts,
  account,
  baseURL,
}, testInfo) => {
  await withPushService(page, `https://fcm.googleapis.com/fcm/send/${testInfo.testId}`);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto('/notification-settings');

  const push = section(page);
  await expect(push.getByRole('status')).toHaveText('Push is off for this device.');
  await expectAccessible(page, 'push off');
  // Through whom, the risk and what pressing it agrees to, all before the button (ADR-0014 §7).
  const agrees = push.getByRole('button', { name: 'I agree, turn on push for this device' });
  await expect(agrees).toHaveAccessibleDescription(
    /^Messages reach this device through .+ Apple, Google, Microsoft or Mozilla.+There is no such decision for Apple and Mozilla.+If you press the button, you agree/,
  );
  await agrees.click();
  await expect(push.getByRole('status')).toHaveText('Push is on for this device.');
  await expect(push.getByText(/^Messages reach this device through/)).toHaveCount(0);
  // Another button took its place, so the focus goes to the heading (UI-7).
  await expect(push.getByRole('heading')).toBeFocused();
  // Our own service worker, and nothing else, now runs for the site.
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await navigator.serviceWorker.getRegistration())?.active?.scriptURL,
      ),
    )
    .toBe(new URL('/service-worker.js?language=en', baseURL).href);

  // The server holds it for this device: it is still on after a reload.
  await page.reload();
  await expect(section(page).getByRole('status')).toHaveText('Push is on for this device.');
  await expectAccessible(page, 'push on');

  await section(page).getByRole('button', { name: 'Turn off push for this device' }).click();
  await expect(section(page).getByRole('status')).toHaveText('Push is off for this device.');
  await page.reload();
  await expect(section(page).getByRole('status')).toHaveText('Push is off for this device.');
});

test('push from before the instance got new keys is off, and turning it on works again', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  await withPushService(page, `https://fcm.googleapis.com/fcm/send/${testInfo.testId}`);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto('/notification-settings');
  const status = section(page).getByRole('status');
  const turnOn = section(page).getByRole('button', {
    name: 'I agree, turn on push for this device',
  });
  await turnOn.click();
  await expect(status).toHaveText('Push is on for this device.');
  const madeWith = () => page.evaluate((name) => localStorage.getItem(name), held);
  const current = await madeWith();

  // As if it was made with the keys the instance had before.
  await page.evaluate((name) => {
    localStorage.setItem(name, '4,1,2,3');
  }, held);
  await page.reload();
  await expect(status).toHaveText('Push is off for this device.');
  await turnOn.click();
  await expect(status).toHaveText('Push is on for this device.');
  expect(await madeWith()).toBe(current);
  await page.reload();
  await expect(status).toHaveText('Push is on for this device.');
});

test('push stays on after confirming it’s you and signing in again (ADR-0014 §7)', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  await withPushService(page, `https://fcm.googleapis.com/fcm/send/${testInfo.testId}`);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto('/notification-settings');
  const status = section(page).getByRole('status');
  await section(page)
    .getByRole('button', { name: 'I agree, turn on push for this device' })
    .click();
  await expect(status).toHaveText('Push is on for this device.');

  await accounts.signedInLongAgo(account.email);
  await page.goto('/security?confirm=data-export');
  const confirm = page.getByRole('region', { name: 'Confirm it’s you' });
  await confirm.getByLabel('Password').fill(account.password);
  await confirm.getByRole('button', { name: 'Confirm' }).click();
  await expect(page).toHaveURL('/security?confirm=data-export&confirmed');
  await page.goto('/notification-settings');
  await expect(status).toHaveText('Push is on for this device.');

  await signIn(page, account, `/households/${id}`);
  await page.goto('/notification-settings');
  await expect(status).toHaveText('Push is on for this device.');
});

test('push on this device is off for another account signed in on it later', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  await withPushService(page, `https://fcm.googleapis.com/fcm/send/${testInfo.testId}`);
  const own = await accounts.addHousehold(account.email, 'Ash Lane');
  const other = { email: `${testInfo.testId}-sam@example.org`, password: account.password };
  await accounts.add(other);
  const theirs = await accounts.addHousehold(other.email, 'Cedar Row');

  await signIn(page, account, `/households/${own}`);
  await page.goto('/notification-settings');
  await section(page)
    .getByRole('button', { name: 'I agree, turn on push for this device' })
    .click();
  await expect(section(page).getByRole('status')).toHaveText('Push is on for this device.');
  // Signing out ends the session, and push with it (ADR-0018 §2).
  await page.goto('/security');
  await signOut(page);

  await signIn(page, other, `/households/${theirs}`);
  await page.goto('/notification-settings');
  await expect(section(page).getByRole('status')).toHaveText('Push is off for this device.');
});

/** What the service worker shows and opens, kept by the test's stand-ins for both. */
interface Kept {
  shown: { title: string; body?: string }[];
  opened: string[];
}

for (const newer of [false, true]) {
  test(`a push shows on the device, and tapping it opens its page${newer ? ', also while a newer worker waits' : ''}`, async ({
    page,
    context,
    baseURL,
    accounts,
    account,
  }, testInfo) => {
    await withPushService(page, `https://fcm.googleapis.com/fcm/send/${testInfo.testId}`);
    const id = await accounts.addHousehold(account.email, 'Ash Lane');
    await signIn(page, account, `/households/${id}`);
    await page.goto('/notification-settings');
    await section(page)
      .getByRole('button', { name: 'I agree, turn on push for this device' })
      .click();
    await expect(section(page).getByRole('status')).toHaveText('Push is on for this device.');
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));

    // A headless browser shows no notifications, and opens no window that nobody tapped for, so the
    // test keeps both, and taps each notification as soon as it is shown.
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await worker.evaluate(() => {
      const scope = globalThis as unknown as {
        kept: Kept;
        registration: ServiceWorkerRegistration;
        clients: { openWindow: (url: string) => Promise<null> };
      };
      const kept: Kept = { shown: [], opened: [] };
      scope.kept = kept;
      scope.clients.openWindow = (url) => {
        kept.opened.push(url);
        return Promise.resolve(null);
      };
      scope.registration.showNotification = (title, { body, data } = {}) => {
        kept.shown.push({ title, ...(body !== undefined && { body }) });
        const notification = { data: data as unknown, close: () => undefined };
        const tap = new Event('notificationclick');
        dispatchEvent(Object.assign(tap, { notification, waitUntil: () => undefined }));
        return Promise.resolve();
      };
    });

    if (newer) {
      // As after a release: the newer one waits until no page uses the one before it, which still runs.
      // This page does only once it is opened after that one was ready: the first may have been sooner.
      await page.reload();
      await expect
        .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state))
        .toBe('activated');
      const states = await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.register(
          '/service-worker.js?language=nl',
        );
        const { installing, active } = registration;
        if (installing?.state === 'installing') {
          await new Promise((resolve) => {
            installing.addEventListener('statechange', resolve);
          });
        }
        return { waiting: registration.waiting !== null, same: registration.active === active };
      });
      expect(states).toEqual({ waiting: true, same: true });
    }

    // Chromium's own tools hand the service worker a push, as the push service would.
    const cdp = await context.newCDPSession(page);
    const registered = new Promise<string>((resolve) => {
      cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations: [registration] }) => {
        if (registration) resolve(registration.registrationId);
      });
    });
    await cdp.send('ServiceWorker.enable');
    const push = { title: 'Ash Lane', body: 'This week’s plan is published.' };
    await cdp.send('ServiceWorker.deliverPushMessage', {
      origin: new URL(baseURL ?? '').origin,
      registrationId: await registered,
      data: JSON.stringify({ ...push, path: `/households/${id}/plan` }),
    });
    await expect
      .poll(() => worker.evaluate(() => (globalThis as unknown as { kept: Kept }).kept))
      .toEqual({ shown: [push], opened: [new URL(`/households/${id}/plan`, baseURL).href] });
  });
}

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the page says turning push on needs it', async ({ page, accounts, account }) => {
    const id = await accounts.addHousehold(account.email, 'Ash Lane');
    await signIn(page, account, `/households/${id}`);
    await page.goto('/notification-settings');
    await expect(section(page)).toContainText('Turning push on needs JavaScript in this browser.');
    await expect(section(page).getByRole('button')).toHaveCount(0);
  });
});
