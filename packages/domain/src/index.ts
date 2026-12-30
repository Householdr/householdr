// Business rules as pure functions over plain data: no I/O, no clock, no randomness (ADR-0008 §3, CODE-5).
export {
  allocate,
  type Allocation,
  type AllocationInput,
  type AllocationMember,
  type AllocationTask,
  type Assignment,
  type Reason,
  type UnassignedCause,
} from './allocation/allocate';
export {
  isEligible,
  type Candidate,
  ruleAgainst,
  type Constraint,
  type RuleAgainst,
  type TaskRules,
} from './allocation/eligibility';
export {
  allocationUnits,
  byTime,
  linkedPairs,
  type PairedOccurrence,
  type PlannedOccurrence,
} from './allocation/units';
export {
  availabilityInWeek,
  availableWindows,
  isAvailableDuring,
  type Absence,
  type Availability,
  type DatedPattern,
} from './availability/availability';
export {
  datedPattern,
  fortnightStarts,
  homePatternProblem,
  nextTimesHere,
  placedFrom,
  wholeDaysAway,
  type HomePattern,
  type HomePatternProblem,
} from './availability/home-pattern';
export { plannableDays, unplannableEnds, type AbsenceEnd } from './availability/planned-absence';
export {
  suddenUnavailability,
  unavailableDays,
  windowLeft,
  windowToReallocate,
} from './availability/sudden-unavailability';
export {
  estimateBurdens,
  type BurdenEstimate,
  type BurdenTask,
  type Evidence,
} from './burdens/estimate';
export {
  figuresOver,
  type Figures,
  type HouseholdFigures,
  type PlannedWork,
  type RoundedShare,
} from './figures/figures';
export { ownDays } from './plans/own-days';
export { asksFeedback } from './burdens/feedback';
export { firstRound } from './burdens/first-round';
export { inRandomOrder, nextPair } from './burdens/next-pair';
export {
  completionCredits,
  defaultRebalance,
  rebalanceRates,
  settleWeek,
  type CostedTask,
  type Points,
  type RebalancePreset,
  type WeekSettlement,
} from './ledger/settlement';
export { correctionReasons, maxCorrection, type CorrectionReason } from './ledger/correction';
export { swapEffect } from './ledger/swap';
export { wholePoints } from './ledger/whole-points';
export {
  countries,
  countryOfTimeZone,
  isCountry,
  timeZonesOf,
  type Country,
} from './households/countries';
export { isHouseholdOfOne } from './households/household-of-one';
export { inactivityDays } from './households/inactivity';
export { householdDate } from './households/date';
export { supportServiceIn, type SupportService } from './households/support-services';
export { isAdultOn } from './members/age';
export { consentAgeIn, hasConsentAgeOn } from './members/consent-age';
export { headCandidates, type HeadCandidate } from './members/succession';
export {
  areQuietHours,
  categoryOf,
  channelChoices,
  choiceFor,
  channelsWith,
  defaultPreferences,
  isChosen,
  managedCategories,
  managedPreferences,
  notificationCategories,
  type ChannelChoice,
  type ChosenKind,
  type NotificationCategory,
  type NotificationPreferences,
  type QuietHours,
  withoutEmail,
} from './notifications/preferences';
export { managedChannelChoices } from './notifications/managed-channels';
export { isKnownPushService } from './notifications/push-services';
export {
  channelsFor,
  emailTime,
  gatheredAt,
  netChanges,
  isSummarised,
  isTooLate,
  joinsGathering,
  mornings,
  pushTime,
  readyAt,
  reminderTime,
  underCeiling,
  type Reach,
} from './notifications/timing';
export {
  dueReminders,
  earlyReminders,
  listedInMorning,
  reminderPush,
  remindedOccurrences,
  reminderPushTimes,
  type HouseholdReminders,
  type RemindedMember,
  type RemindedOccurrence,
  type ReminderKind,
  type ReminderPush,
} from './notifications/reminders';
export {
  isOverviewTime,
  overviewOf,
  byPlace,
  placeOn,
  type DayPlace,
  type OverviewLater,
  type OverviewTask,
} from './notifications/daily-overview';
export { mayNeedSameDay, sameDayTasks } from './notifications/same-day';
export { leadsTo, type NotificationPage } from './notifications/leads-to';
export {
  recipients,
  toldInstead,
  type Notifiable,
  type NotificationEvent,
  type NotificationKind,
} from './notifications/recipients';
export {
  canForAccount,
  type Account,
  type AccountAction,
  type SignedIn,
} from './permissions/account';
export {
  can,
  type Member,
  type MemberAction,
  type Permission,
  type Role,
} from './permissions/household';
export {
  codeBeside,
  hasTwoFactors,
  mayRemovePasskey,
  mayTurnOffTotp,
  type CodeBeside,
  type SignInMethods,
} from './permissions/two-factors';
export {
  defaultPlanTimings,
  draftChoices,
  duePlanStep,
  nextPlanWeek,
  planTimes,
  publishChoices,
  type PlanStatus,
  weekHasBegun,
  type PlanStep,
  type PlanTimings,
} from './plans/plan-times';
export {
  comingPlanTimes,
  defaultStart,
  firstPlanWeek,
  startChoices,
  type StartChoice,
} from './plans/start';
export { nextAhead } from './plans/ahead';
export { nextTime } from './plans/next-time';
export {
  averageWeeklyMinutes,
  awayThroughout,
  goneDays,
  clip,
  occurrenceId,
  weekOccurrences,
  windowDays,
  type PlanTask,
  type Recurrence,
  type WeekInput,
  type WeekOccurrences,
} from './plans/week-occurrences';
export {
  advancedRuleOf,
  advancedSchedule,
  advancedScheduleOf,
  isAdvancedSchedule,
  isScheduleDate,
  scheduleDateRange,
  scheduleOfAdvanced,
  weekdays,
  weekdaysOfMonth,
  type AdvancedRule,
  type AdvancedSchedule,
  type Weekday,
  type WeekdayOfMonth,
} from './schedules/advanced';
export {
  calendarFile,
  readCalendarFile,
  type CalendarFile,
  type TitledDates,
} from './schedules/calendar-file';
export { runsOutAfter } from './schedules/run-out';
export { expand } from './schedules/expand';
export {
  defaultTiming,
  frequencies,
  frequencyOf,
  frequencyRule,
  type Frequency,
} from './schedules/frequency';
export {
  occurrences,
  oneOffOccurrence,
  type Occurrence,
  type Timing,
  type Window,
  type WindowEdge,
} from './schedules/occurrence';
export type { Rule, Schedule, Season } from './schedules/schedule';
export {
  dueDate,
  dueness,
  firstDueDate,
  sinceLastDoneOccurrence,
  spreadFirstDueDates,
  type AwayPeriod,
  type Dueness,
  type Interval,
  type SinceLastDone,
} from './schedules/since-last-done';
export { pastDay, type PastDay } from './schedules/past-day';
export {
  changeStartDay,
  isStartDayFixed,
  planWeek,
  type HouseholdCalendar,
  type PlanWeek,
} from './schedules/week';
export { intervalTimesPerYear, timesPerYear } from './schedules/yearly';
export {
  finishableSteps,
  reachedAfter,
  resumeAt,
  setupStepCount,
  stepBefore,
  type FinishableStep,
  type SetupStep,
  type SetupTasks,
} from './setup/steps';
export { fairFractions, type PortionBasis } from './shares/fair-portion';
export {
  overlap,
  setShares,
  temporaryShareDays,
  weekShare,
  type ShareBasis,
  type ShareSettings,
  type TemporaryShare,
} from './shares/share';
export {
  changedStartRange,
  defaultOnMiss,
  fixedWindow,
  isFixedWindow,
  isOneOffDeadline,
  isStartDay,
  isTaskBaseline,
  isTaskDuration,
  isTaskInterval,
  startRange,
  taskBaseline,
  taskDuration,
  taskInterval,
} from './tasks/task';
export {
  readTaskList,
  repeatFrom,
  repeatValue,
  taskList,
  type Listed,
  type ListedRepeat,
  type ListedTask,
  type TaskList,
} from './tasks/task-list';
export {
  appliesToHome,
  isTemplateKey,
  templateKeys,
  templates,
  type TaskTemplate,
  type TemplateKey,
  type TemplateSchedule,
} from './templates/catalogue';
export {
  catalogueAreas,
  homeFeatures,
  type CatalogueArea,
  type HomeFeature,
} from './templates/lists';
export { cultureCountries, languages, partsOf, type Language } from './cultures/culture';
export { dateText } from './cultures/dates';
