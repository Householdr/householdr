import type { testAccounts } from '@householdr/auth/testing';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// The first round of the comparison game, offered on the household's page once it has started
// (ADR-0007 §4), behind the first-comparisons flag (CODE-20).

const flags = { 'sign-in': true, onboarding: true, 'first-comparisons': true };
const title = 'What’s hard for you';

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

const offerOn = (page: Page) => page.getByRole('region', { name: title });
const pairOn = (page: Page) =>
  page.getByRole('group', { name: 'Which is harder for you?' }).getByRole('button');

/** A started household of the account at `email`, with three tasks to compare. */
async function household(accounts: Awaited<ReturnType<typeof testAccounts>>, email: string) {
  await accounts.addSecondFactor(email);
  const id = await accounts.addHousehold(email, 'Ash Lane');
  await accounts.addTasks(email, id, 'Dishes', 'Ironing', 'Vacuum');
  await accounts.draftNextWeek(id);
  return id;
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a member answers a few questions, once', async ({ page, accounts, account }) => {
      const id = await household(accounts, account.email);
      await signIn(page, account, `/households/${id}`);
      if (javaScriptEnabled) await expectAccessible(page, 'the round offered');
      await offerOn(page).getByRole('link', { name: 'Answer the questions' }).click();
      await expect(page).toHaveURL(`/households/${id}/comparisons/first`);
      await expect(page).toHaveTitle(`${title} · Ash Lane · Householdr`);
      await expect(page.getByText('Question 1 of 3')).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'a question');

      const question = page.getByRole('heading', { name: 'Which is harder for you?' });
      const skipped = (await pairOn(page).allInnerTexts()).sort();
      await page.getByRole('button', { name: 'Skip this one' }).click();
      await expect(question).toBeFocused();
      await expect(page.getByText('Question 1 of 3')).toBeVisible();
      expect((await pairOn(page).allInnerTexts()).sort()).not.toEqual(skipped);

      for (const next of ['Question 2 of 3', 'Question 3 of 3']) {
        await pairOn(page).first().click();
        await expect(page.getByText(next)).toBeVisible();
        await expect(question).toBeFocused();
      }
      await pairOn(page).first().click();
      const done = page.getByRole('heading', { name: 'That’s it, thank you!' });
      await expect(done).toBeFocused();
      // Never what was answered (ADR-0007 §4).
      await expect(page.getByRole('main')).not.toContainText(/Dishes|Ironing|Vacuum/);
      if (javaScriptEnabled) await expectAccessible(page, 'the end');

      await page.getByRole('link', { name: 'Back to Ash Lane' }).click();
      await expect(page).toHaveURL(`/households/${id}`);
      await expect(offerOn(page)).toHaveCount(0);
    });

    test('a member skips it, and still finds the game', async ({ page, accounts, account }) => {
      const id = await household(accounts, account.email);
      await signIn(page, account, `/households/${id}`);
      await offerOn(page).getByRole('button', { name: 'Skip this' }).click();
      await expect(offerOn(page)).toHaveCount(0);
      await expect(page).toHaveURL(`/households/${id}`);
      await page.getByRole('link', { name: title }).click();
      await expect(pairOn(page)).toHaveCount(2);
    });
  });
}

test('fits a narrow screen with large text (UI-16)', async ({ page, accounts, account }) => {
  const id = await household(accounts, account.email);
  await accounts.addChild(id, 'Maximiliana-Alexandrina', '2018-05-01', account.email);
  await signIn(page, account, `/households/${id}`);
  const handOver = await page
    .getByRole('link', { name: /which tasks are hard/ })
    .getAttribute('href');
  await page.setViewportSize({ width: 320, height: 640 });
  const own = `/households/${id}`;
  for (const path of [own, `${own}/comparisons/first`, handOver ?? '', `${handOver ?? ''}/play`]) {
    await page.goto(path);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, path).toBe(0);
  }
});

test('isn’t there while its flag is off', async ({ page, context, baseURL, accounts, account }) => {
  await forceFlags(context, baseURL, { ...flags, 'first-comparisons': false });
  const id = await household(accounts, account.email);
  await signIn(page, account, `/households/${id}`);
  await expect(page.getByRole('link', { name: title })).toBeVisible();
  await expect(offerOn(page)).toHaveCount(0);
  expect((await page.goto(`/households/${id}/comparisons/first`))?.status()).toBe(404);
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(`a child without an account, ${javaScriptEnabled ? 'with' : 'without'} JavaScript`, () => {
    test.use({ javaScriptEnabled });

    test('answers on the head’s device, who then sees only that it was done', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await household(accounts, account.email);
      await accounts.addChild(id, 'Mia', '2018-05-01', account.email);
      await signIn(page, account, `/households/${id}`);
      const start = page.getByRole('link', { name: 'Ask Mia which tasks are hard' });
      const main = page.getByRole('main');

      await start.click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hand the device to Mia');
      if (javaScriptEnabled) await expectAccessible(page, 'handing over');
      await page.getByRole('link', { name: 'Start, and hand it over' }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hi Mia!');
      await expect(page).toHaveTitle('Which is harder? · Householdr');
      // Nothing of the head's: no way to other pages, nor the household's name.
      await expect(page.getByRole('link')).toHaveCount(0);
      await expect(main).not.toContainText('Ash Lane');
      if (javaScriptEnabled) await expectAccessible(page, 'the child’s question');

      // Stopping keeps it open, from where the child left it.
      await pairOn(page).first().click();
      await expect(page.getByText('Question 2 of 3')).toBeVisible();
      await page.getByRole('button', { name: 'Stop' }).click();
      await expect(page.getByText('Now give the device back.')).toBeVisible();
      await page.getByRole('link', { name: 'I have the device back' }).click();
      await start.click();
      await page.getByRole('link', { name: 'Start, and hand it over' }).click();
      await expect(page.getByText('Question 2 of 3')).toBeVisible();
      await pairOn(page).first().click();
      await expect(page.getByText('Question 3 of 3')).toBeVisible();
      await pairOn(page).first().click();
      await expect(page.getByRole('heading', { name: 'That’s it, thank you!' })).toBeFocused();
      await expect(main).not.toContainText(/Dishes|Ironing|Vacuum/);
      if (javaScriptEnabled) await expectAccessible(page, 'giving it back');

      await page.getByRole('link', { name: 'I have the device back' }).click();
      await expect(page).toHaveURL(`/households/${id}`);
      await expect(page.getByText('Has answered the first questions')).toBeVisible();
      await expect(start).toHaveCount(0);
      // The head's own round is still theirs to do.
      await expect(offerOn(page)).toBeVisible();

      // Going back shows no question again, let alone an answer. Without JavaScript the browser may
      // show pages it kept, which never said what was answered.
      if (javaScriptEnabled) {
        const reloaded = page.waitForResponse(/\/comparisons\/__data\.json/);
        await page.goBack();
        await reloaded;
        await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ash Lane');
        await expect(pairOn(page)).toHaveCount(0);
      }
    });
  });
}
