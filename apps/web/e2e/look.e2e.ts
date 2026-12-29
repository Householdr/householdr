import type { Page } from '@playwright/test';
import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// The look of the app (ADR-0048): its logo where someone signs in, and what is on a page in cards,
// never one inside another.

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true });
});

/** How many cards the page has, itself included, once none is in another and nothing sticks out. */
const cardsOf = async (page: Page) => {
  const { cards, nested, sideways } = await page.evaluate(() => {
    const isCard = (element: Element) => {
      const { boxShadow, backgroundColor } = getComputedStyle(element);
      return (
        boxShadow !== 'none' && backgroundColor !== getComputedStyle(document.body).backgroundColor
      );
    };
    const found = [...document.querySelectorAll('main, main .card')].filter(isCard);
    const { scrollWidth, clientWidth } = document.documentElement;
    return {
      cards: found.length,
      nested: found.filter((card) => found.some((other) => other !== card && other.contains(card)))
        .length,
      sideways: scrollWidth - clientWidth,
    };
  });
  expect(nested, page.url()).toBe(0);
  expect(sideways, page.url()).toBe(0);
  return cards;
};

test('the logo greets whoever signs in, once, above the card', async ({ page }) => {
  for (const path of ['/sign-in', '/sign-up']) {
    await page.goto(path);
    await expect(page.getByRole('img', { name: 'Householdr' })).toHaveCount(1);
    await expect(page.getByRole('banner').getByRole('img')).toBeVisible();
    expect(await cardsOf(page), path).toBe(1);
  }
});

test('a page with several parts has a card for each, on the narrowest screen too', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of [
    `/households/${id}`,
    `/households/${id}/plan`,
    `/households/${id}/tasks`,
    `/households/${id}/availability`,
    '/account',
    '/security',
  ]) {
    await page.goto(path);
    expect(await cardsOf(page), path).toBeGreaterThan(0);
    await expectAccessible(page, path);
  }
  await page.goto(`/households/${id}/settings`);
  expect(await cardsOf(page), 'a page about one thing').toBe(1);
});
