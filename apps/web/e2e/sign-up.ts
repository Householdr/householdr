import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { forgetMail, signUpLink } from './mail';

// Signing up and setting up a household, as a new head does (ADR-0007 §2), for the tests that need
// an account that has only a passkey.

/** Asks for a sign-up link for this test's own address, and opens it on `page`. */
export async function openSignUpLink(page: Page) {
  const email = `${test.info().testId}-head@example.org`;
  await forgetMail(email);
  await page.goto('/sign-up');
  await page.getByLabel('E-mail address').fill(email);
  await page.getByRole('button', { name: 'Send the link' }).click();
  await expect(page.getByRole('status')).toContainText(email);
  const link = await signUpLink(email);
  await page.goto(link);
  await expect(page).toHaveURL('/sign-up/household');
  return { email, link };
}

/** Fills in what the browser can't, and ticks the boxes. */
export async function fillIn(page: Page) {
  await page.getByLabel('Household name').fill('Ash Lane');
  await page.getByLabel('Your name').fill('Robin');
  await page.getByRole('checkbox', { name: 'I am 18 or older' }).check();
  await page.getByRole('checkbox', { name: 'I accept the terms' }).check();
}

/** The page of a household, where its new head lands (ADR-0005 §1). */
export const household = /\/households\/[0-9a-f-]{36}$/;

export const create = (page: Page) =>
  page.getByRole('button', { name: 'Create the household with a passkey' });

/** The page with a new account's ten recovery codes, which can be passed (ADR-0030 §1). */
export async function passRecoveryCodes(page: Page) {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your recovery codes');
  await page.getByRole('link', { name: 'Continue' }).click();
}

/** Passes the recovery codes and how the app works (ADR-0007 §5), to the new head's household. */
export async function goToNewHousehold(page: Page) {
  await passRecoveryCodes(page);
  await expect(page).toHaveURL('/how-it-works');
  await page.getByRole('link', { name: 'To your household' }).first().click();
  await expect(page).toHaveURL(household);
}
