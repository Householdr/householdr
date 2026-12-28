import { expect, forceFlags, signIn, test } from './fixtures';

test('fields have text of 16 px on a touch screen, however wide, so Safari doesn’t zoom in on them', async ({
  page,
  accounts,
  account,
  hasTouch,
  context,
  baseURL,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true });
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim');
  // As wide as a phone held sideways.
  await page.setViewportSize({ width: 844, height: 390 });
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/availability`);
  const you = page.getByRole('region', { name: 'Robin (you)' });
  for (const field of [you.getByLabel('Until the end of'), you.getByLabel('First day')]) {
    await expect(field).toHaveCSS('font-size', hasTouch ? '16px' : '14px');
  }
});
