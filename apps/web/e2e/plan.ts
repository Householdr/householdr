import type { Locator } from '@playwright/test';
import { expect } from './fixtures';

/**
 * Opens a member's `list` in a week's plan, which is folded to their name unless it is the reader's
 * own. A disclosure's summary has no role of its own to find it by (TEST-3); the name in it has.
 */
export const unfold = async (list: Locator) => {
  await expect(list.getByRole('list')).toHaveCount(0);
  await list.getByRole('heading', { level: 3 }).click();
  await expect(list.getByRole('list')).toBeVisible();
};

/** What opens them, on the reader's own task and on any other. */
const choices = /^\s*(Someone else\?|Choose who does it or did it)\s*$/;

/** Opens or closes what involves someone else in `task`, folded as there is more than one choice. */
export const toggleChoices = async (task: Locator) => {
  await task.getByText(choices).click();
};
