import { expect, forceFlags, signIn, test } from './fixtures';

// The exact day behind one said vaguely (ADR-0008 §6, clarification), whose tooltip loads after the
// page (UI-18).

test('the exact day shows on focus, hover and a tap, also when asked for before its code is there', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
  hasTouch,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true });
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/settings`);
  await page.getByLabel('Household name').fill('Birch Court');
  await page.getByRole('button', { name: 'Save the settings' }).click();
  await expect(page.getByRole('status')).toHaveText('The settings are saved.');

  // A slow connection: the tooltip's own code, which places it, waits.
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  let waiting = false;
  await page.route('**/_app/immutable/**/*.js', async (route) => {
    const response = await route.fetch();
    if ((await response.text()).includes('bits-floating')) {
      waiting = true;
      await arrived;
    }
    await route.fulfill({ response });
  });
  await page.goto(`/households/${id}/activity`);
  await expect.poll(() => waiting).toBe(true);
  const today = page.getByRole('list', { name: 'Activity' }).getByRole('button', { name: 'Today' });
  const exact = /^[A-Z][a-z]+, \d{1,2} [A-Z][a-z]+ \d{4}$/;
  await today.focus();
  await expect(today).toHaveAccessibleDescription('');
  arrive();
  await expect(today).toHaveAccessibleDescription(exact);
  await expect(today).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(today).toHaveAccessibleDescription('');
  await today.blur();
  if (hasTouch) {
    await today.tap();
    await expect(today).toHaveAccessibleDescription(exact);
    await today.tap();
  } else {
    await today.hover();
    await expect(today).toHaveAccessibleDescription(exact);
    await page.mouse.move(0, 0);
  }
  await expect(today).toHaveAccessibleDescription('');
});
