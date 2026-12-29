import type { Locator } from '@playwright/test';
import { expect } from './fixtures';

/**
 * Opens another member's `list` in a week's plan, which is folded to their name. A disclosure's summary has no role of its own to find it by (TEST-3); the name in it has.
 */
export const unfold = async (list: Locator) => {
  await expect(list.getByRole('list')).toHaveCount(0);
  await list.getByRole('heading', { level: 4 }).click();
  await expect(list.getByRole('list')).toBeVisible();
};

/** Opens the reader's own tasks of `list` that were done before the plan was opened, and gives those. */
export const openDone = async (list: Locator) => {
  await list.getByText('Done', { exact: true }).click();
  return list.getByRole('list', { name: 'Done' }).getByRole('listitem');
};

/**
 * Opens or closes `task`, for why it went to whoever has it and what else can be done with it. What
 * opens it has no role of its own either.
 */
export const toggleChoices = async (task: Locator) => {
  await task.locator('summary').first().click();
};
