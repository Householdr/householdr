/**
 * Whether a household with this many current members is a household of one, in which nothing is
 * divided (ADR-0036 §1). Everyone with a profile counts, with or without an account, children too.
 */
export const isHouseholdOfOne = (currentMembers: number) => currentMembers === 1;
