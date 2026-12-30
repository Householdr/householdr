import type { Page } from '@playwright/test';
import { expect, forceFlags, signIn, stepUp, test } from './fixtures';

// Pages slide by depth (ADR-0008 §7, clarification), never under reduced motion (UI-13).

const flags = {
  'sign-in': true,
  onboarding: true,
};

/**
 * Keeps which of the two pages every page transition on this page moves, in order. The browser says
 * when a transition's animations are there, so they are looked at before they can have ended.
 */
const moved = async (page: Page) => {
  await page.evaluate(() => {
    const seen: Promise<string[]>[] = [];
    (window as unknown as { moved: typeof seen }).moved = seen;
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = (update) => {
      const transition = start(update);
      const moving = () =>
        document.getAnimations().flatMap(({ effect }) => {
          if (!(effect instanceof KeyframeEffect)) return [];
          const moves = effect
            .getKeyframes()
            .some(({ translate }) => /[1-9]/.test(String(translate)));
          return moves ? [effect.pseudoElement ?? ''] : [];
        });
      seen.push(transition.ready.then(moving));
      return transition;
    };
  });
  return () =>
    page.evaluate(() => Promise.all((window as unknown as { moved: Promise<string[]>[] }).moved));
};

/** Goes from the household page to its activity log and back up. */
const inAndBack = async (page: Page, id: string) => {
  await page.getByRole('link', { name: 'Activity' }).click();
  await expect(page).toHaveURL(`/households/${id}/activity`);
  await stepUp(page, 'Household');
  await expect(page).toHaveURL(`/households/${id}`);
};

test('a deeper page comes in, and going back up this one slides off', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  const seen = await moved(page);
  await inAndBack(page, id);
  expect(await seen()).toEqual([['::view-transition-new(root)'], ['::view-transition-old(root)']]);
  // Once done, nothing is left moving.
  await expect(page.locator('html')).not.toHaveAttribute('data-transition');
});

test('nothing moves under reduced motion', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  const seen = await moved(page);
  await inAndBack(page, id);
  expect(await seen()).toEqual([]);
});

test('going back before the next page is there shows the page the address says', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  // The browser takes its picture of the household page only once it may, as on a slow phone.
  await page.evaluate(() => {
    const allowed = new Promise<void>((resolve) => {
      (window as unknown as { goOn: () => void }).goOn = resolve;
    });
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = (update) =>
      start(async () => {
        await allowed;
        if (typeof update === 'function') await update();
      });
  });
  await page.getByRole('link', { name: 'Activity' }).click();
  await expect(page).toHaveURL(`/households/${id}/activity`);
  await page.goBack();
  await expect(page).toHaveURL(`/households/${id}`);
  await page.evaluate(() => {
    (window as unknown as { goOn: () => void }).goOn();
  });
  await expect(page.locator('html')).not.toHaveAttribute('data-transition');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ash Lane');
  await expect(page).toHaveTitle('Ash Lane · Householdr');
  // And the page works: going on from it leads where it says.
  await inAndBack(page, id);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ash Lane');
  expect(errors).toEqual([]);
});
