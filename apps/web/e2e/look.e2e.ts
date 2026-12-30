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
  await page.goto(`/households/${id}/leave`);
  expect(await cardsOf(page), 'a page about one thing').toBe(1);
});

test('a field with an error shows whether it has the focus (UI-7)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks/new`);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    // A select shows its ring only to someone who uses the keyboard.
    await page.keyboard.press('Tab');
    const { kinds, without } = await page.evaluate(() => {
      const controls = "main :is([data-slot='input'], [data-slot='native-select'])";
      for (const folded of document.querySelectorAll('details')) folded.open = true;
      const found = [
        ...document.querySelectorAll<HTMLInputElement | HTMLSelectElement>(controls),
      ].filter((control) => control.checkVisibility());
      const ring = document.createElement('i');
      ring.style.color = 'var(--ring)';
      document.body.append(ring);
      const colour = getComputedStyle(ring).color;
      ring.remove();
      // An outline on a select, as WebKit leaves out its shadow.
      const hasRing = (control: HTMLElement) => {
        const { boxShadow, outlineStyle, outlineWidth, outlineColor } = getComputedStyle(control);
        return control instanceof HTMLSelectElement
          ? outlineStyle === 'solid' && outlineWidth === '3px' && outlineColor === colour
          : boxShadow.includes(`${colour} 0px 0px 0px 3px`);
      };
      const without = found.filter((control) => {
        control.setAttribute('aria-invalid', 'true');
        control.style.transition = 'none';
        document.querySelector<HTMLElement>(':focus')?.blur();
        const before = hasRing(control);
        control.focus();
        return before || !hasRing(control);
      });
      return {
        kinds: [...new Set(found.map((control) => control.type))],
        without: without.map(({ id }) => id),
      };
    });
    expect(kinds).toEqual(expect.arrayContaining(['text', 'date', 'select-one']));
    expect(without, colorScheme).toEqual([]);
  }
});
