// Use cases: authorise, validate, transact, emit events, return a result (ADR-0023).
export type {
  Clock,
  Flags,
  LogFields,
  Logger,
  Mail,
  Mailer,
  Push,
  PushContent,
  PushOutcome,
  PushTarget,
  Random,
} from './ports';
export { openWhatsNew, whatsNewFor } from './accounts/whats-new';
export { flags, type FlagKey } from './flags/registry';
export {
  householdActivity,
  type ActivityEntry,
  type SetBeforeStartNames,
} from './households/activity';
export { helpImprove, helpsImprove, leaveOutOfFigures } from './figures/help-improve';
export { operatorFigures, type FiguresReport } from './figures/operator-figures';
export { householdInsights } from './households/insights';
export { answerComparison } from './burdens/answer-comparison';
export { comparisonGame, type ComparedTask } from './burdens/comparison-game';
export { feedbackAsked, giveFeedback } from './burdens/feedback';
export {
  answerFirstRound,
  firstRounds,
  skipFirstRound,
  viewFirstRound,
} from './burdens/first-round';
export {
  addAbsence,
  addAwayPeriod,
  removeAbsence,
  removeAwayPeriod,
  viewAvailability,
  type AbsenceField,
  type AbsenceView,
  type HouseholdAway,
  type MemberAvailability,
} from './availability/absences';
export type { PublishedAround } from './availability/plans-around';
export {
  previewPattern,
  removePattern,
  setPattern,
  viewPattern,
  type PatternField,
} from './availability/patterns';
export { endUnavailable, reportUnavailable } from './availability/unavailability';
export { addAdult } from './households/add-adult';
export { addChild, type NewChildProblem } from './households/add-child';
export { leaveHousehold, leaveOptions } from './households/leave';
export { answerHeadRole } from './households/succession';
export {
  answerHeadProposal,
  memberToPropose,
  proposeHead,
  withdrawHeadProposal,
} from './households/propose-head';
export {
  agreeToDeletion,
  cancelHouseholdDeletion,
  householdDeletionOf,
} from './households/delete-household';
export {
  closedHouseholdOf,
  closedHouseholdsOf,
  restoreHousehold,
  type ClosedHousehold,
} from './households/restore-household';
export { viewMember } from './households/view-member';
export { stepDown, stepDownOptions } from './households/step-down';
export { correctAsAgreed, correctProfile, profileToCorrect } from './households/correct-profile';
export {
  askToDeleteProfile,
  deleteProfile,
  deleteProfileByOperator,
  profileToDelete,
} from './households/delete-profile';
export { resumeInHouseholds, suspendInHouseholds, type Suspended } from './households/suspension';
export { closePausedHousehold, inviteHeadAgain } from './households/paused-households';
export { deleteClosedHouseholds } from './households/closed-households';
export {
  householdClosedEmail,
  type HouseholdClosedEmail,
} from './households/household-closed-email';
export { makeGrownChildrenAdults } from './households/coming-of-age';
export { deleteExpiredConsents } from './households/expired-consents';
export { deleteExpiredInvitations } from './households/expired-invitations';
export { deleteFormerNames } from './households/former-names';
export type { ProfileProblem } from './households/profile-fields';
export { memberToRemove, removeMember } from './households/remove-member';
export { name as nameField } from './households/name';
export {
  changePlanSettings,
  planSettings,
  type OddWeek,
  type PlanSettings,
  type PlanSettingsField,
} from './households/plan-settings';
export {
  changeHouseholdSettings,
  householdSettings,
  type HouseholdSettings,
  type SettingsField,
} from './households/settings';
export {
  createHousehold,
  isNewHouseholdField,
  newHousehold,
  type CreateHouseholdContext,
  type NewHouseholdField,
} from './households/create-household';
export {
  createOwnHousehold,
  ownHouseholdToCreate,
  type OwnHouseholdField,
} from './households/create-own-household';
export { finishSetupStep, setupProgress } from './households/setup-steps';
export { startHousehold, startOptions } from './households/start-household';
export { accountsToLink, linkManagedAccount } from './households/link-account';
export { accountToUnlink, inviteAgain, unlinkAccount } from './households/unlink-account';
export {
  acceptInvitation,
  invite,
  openInvitation,
  revokeInvitation,
  type InvitationContext,
  type OpenInvitation,
} from './households/invitations';
export { inactivityOn, utcDay } from './households/last-opened';
export {
  deleteInactiveHouseholds,
  householdWarned,
  householdWarning,
} from './households/inactive-households';
export {
  accountHouseholdList,
  householdAccess,
  mayRemoveAccountPasskey,
  mayTurnOffTwoFactor,
  membership,
  viewHousehold,
  type AccountHousehold,
  type HouseholdContext,
  type HouseholdMember,
  type HouseholdsContext,
} from './households/membership';
export { approveCompletion, setApproval } from './completions/approval';
export { viewApprovals } from './completions/view-approvals';
export { completeAhead, viewAhead } from './completions/complete-ahead';
export { logExtra, viewExtra } from './completions/log-extra';
export { completeOccurrence } from './completions/complete-occurrence';
export { undoCompletion } from './completions/undo-completion';
export { livesAlone } from './households/household-of-one';
export { viewFormerMembers } from './households/view-former-members';
export { householdBalances, type BalanceChange, type MemberBalance } from './ledger/balances';
export { balanceToCorrect, correctBalance, type CorrectionField } from './ledger/correct-balance';
export { settlePlanWeek } from './ledger/settle-plan-week';
export { deleteExpiredNotifications, forgetListedReminders } from './notifications/expired';
export {
  deleteExpiredUnsubscribeLinks,
  unsubscribe,
  unsubscribeLinkWorks,
} from './notifications/unsubscribe';
export { type NotificationAbout, type PlanDays, type ReminderWindow } from './notifications/about';
// The page a notification leads to, which the worker's push and the web app's list both need.
export { leadsTo } from '@householdr/domain';
export {
  householdNotifications,
  type HouseholdNotification,
} from './notifications/household-notifications';
export { isCategoryReleased } from './notifications/released';
export {
  changeNotificationPreferences,
  notificationPreferencesOf,
  type PreferencesField,
  type SavedPreferences,
} from './notifications/preferences';
export { accountCode } from './households/sign-in-methods';
export { dateText, partsOf, type CodeBeside, type Language } from '@householdr/domain';
export { recoveryWait, recoveryWaitTime, type RecoveryWaits } from './accounts/recovery-wait';
export { accountNamed, isAccountNamed } from './accounts/named-account';
export { accountOf, canForGuarded, canForOwnAccount } from './accounts/account';
export {
  agesTooHigh,
  endGuardianship,
  guardiansOf,
  lockHouseholdsOf,
  mayTakeOver,
  openTakeOver,
  sawTakeOverEnd,
  takeOverDay,
  takeOverEnded,
  takeOverStarted,
  takeOverTime,
  type AgeAsked,
  type OpenTakeOver,
  type TakingOver,
} from './accounts/take-over';
export {
  childrenToSignIn,
  managedChildrenInHouseholds,
  managedChildrenOf,
  setUpManagedAccount,
  type ManagedAccountContext,
} from './households/child-devices';
export {
  accountDetailsOf,
  changeAccountName,
  changeCulture,
  type AccountDetails,
} from './accounts/details';
export {
  answerGuardians,
  askGuardians,
  deleteExpiredGuardianRequests,
  dropRequest,
  guardianRequestsFor,
  isAsked,
  withdrawRequest,
  type GuardianRequest,
} from './accounts/guardian-requests';
export {
  acceptGuardianInvitation,
  deleteExpiredGuardianInvitations,
  guardianInvitationWorks,
  guardiansFor,
  inviteGuardian,
  isLastGuardian,
  openGuardianInvitation,
  revokeGuardianInvitation,
  stepDownAsGuardian,
} from './accounts/co-guardians';
export { againIfJoined, holdHomes, sameHomes } from './accounts/joined';
export { birthDateToCorrect, correctBirthDate } from './accounts/birth-date';
export { cultureFor, languageFor, offeredLanguages } from './accounts/language';
export { accountDeletionOf, deleteAccount, showsAgain } from './accounts/delete-account';
export {
  askDataExport,
  buildDataExport,
  dataExportOf,
  deleteExpiredExports,
  downloadDataExport,
} from './accounts/data-export';
export { accountExport } from './accounts/export-account';
export type { TemplateName } from './accounts/export-household';
export { guardianExport } from './accounts/guardian-export';
export {
  changeShownAs,
  formerHouseholdsOf,
  type FormerHousehold,
} from './accounts/former-households';
export {
  morningEmailFailed,
  prepareMorningEmail,
  queueDueEmails,
  type MorningEmailContext,
  type PreparedEmail,
} from './notifications/morning-email';
export {
  prepareSameDayEmail,
  queueDueSameDayEmails,
  sameDayEmailFailed,
  type PreparedSameDayEmail,
} from './notifications/same-day-email';
export {
  deleteExpiredPushes,
  preparePush,
  pushSent,
  queueDuePushes,
  type PreparedPush,
} from './notifications/push-delivery';
export {
  accountPushSent,
  deleteOldAccountPushes,
  prepareAccountPush,
  queueDueAccountPushes,
  type PreparedAccountPush,
} from './notifications/account-push';
export { pushToAccount, tellGuardian } from './accounts/account-email';
export type { PushDeliveryContext } from './notifications/push-context';
export { queueDueReminders } from './notifications/reminders';
export { writeDueOverviews } from './notifications/daily-overview';
export type { SummarisedTask, WeekSummary } from './notifications/week-summary';
export {
  devicePushEndpoints,
  removePushSubscription,
  savePushSubscription,
} from './notifications/push-subscriptions';
export { isChildAnywhere } from './calendar/child-account';
export {
  keptTaskDays,
  keptTasks,
  sendTicked,
  type KeptHousehold,
  type KeptTask,
  type Sent,
} from './plans/kept-tasks';
export { ownTasks, type OwnTask } from './plans/own-tasks';
export { markOwnTask, unmarkOwnTask } from './completions/mark-own-task';
export { calendarTokenHash, ownCalendar, type CalendarEntry } from './calendar/own-calendar';
export { closeDueOccurrences } from './plans/closing';
export { draftPlan } from './plans/draft-plan';
export { queueDuePlanSteps, type ScheduleContext } from './plans/plan-schedule';
export type { PlanContext } from './plans/planning';
export { moveAssignment } from './plans/move-assignment';
export { publishPlan } from './plans/publish-plan';
export { answerSwap, proposeSwap, withdrawSwap, type PendingSwap } from './plans/swaps';
export {
  byWhen,
  viewPlan,
  type MemberPlan,
  type PlanCompletion,
  type PlannedAssignment,
  type PlannedFor,
  type UnassignedOccurrence,
  type WeekPlan,
} from './plans/view-plan';
export type { MemberShare, PlannedShare } from './shares/member-share';
export { changeShare, householdShares, type ShareChange } from './shares/shares';
export {
  addTemporaryShare,
  removeTemporaryShare,
  type TemporaryShareField,
  type TemporaryShareInput,
} from './shares/temporary-shares';
export { addArea, listAreas, removeArea, renameArea, type Area } from './tasks/areas';
export { addOneOff } from './tasks/add-one-off';
export { addTask } from './tasks/add-task';
export { addTemplates } from './tasks/add-templates';
export { addList, readList, taskListText, undoList, type ListedField } from './tasks/task-list';
export { templateCatalogue, type CatalogueGroup } from './tasks/template-catalogue';
export { calendarTasks, setCalendarDays } from './tasks/calendar-tasks';
export { datesInFile, sentTitles, setDatesFromFile, type TitledDay } from './tasks/dates-from-file';
export { datesRunOut } from './tasks/dates-run-out';
export { editOneOff } from './tasks/edit-one-off';
export type { OneOffPlace } from './tasks/place-one-off';
export { editTask } from './tasks/edit-task';
export { listTasks, type OneOffSummary, type TaskSummary } from './tasks/list-tasks';
export { type OneOffField } from './tasks/one-off-fields';
export { oneOffToEdit } from './tasks/one-off-to-edit';
export { removeOneOff } from './tasks/remove-one-off';
export { removeTask } from './tasks/remove-task';
export { type EditableOneOff } from './tasks/stored-one-off';
export { advanced, shared, sinceLastDone, type Repeat, type TaskField } from './tasks/task-fields';
export type { AreaName, NamedTask, TaskName } from './tasks/task-name';
export { taskToEdit, type EditableTask } from './tasks/task-to-edit';
// The household member as permissions see them, which the web app's guard keeps per request; why an
// occurrence went where it did, which the plan's page puts in words; and how fast balances even
// out, which the balances page does; how long ago a day was, which pages say vaguely; and what a
// notification says happened, which the notifications page puts in words, and the channels a
// member chooses from for each category, which their settings page does.
export type {
  ChannelChoice,
  Member,
  NotificationCategory,
  NotificationKind,
  CorrectionReason,
  PastDay,
  Reason,
  RebalancePreset,
  Role,
  RuleAgainst,
  StartChoice,
  UnassignedCause,
} from '@householdr/domain';
export { defaultFlags, flagsFor, flagValues } from './flags/values';
export { logQueueErrors } from './queue-errors';
// The apps open the database and the job queue here, to put them into their contexts (ADR-0023 §4);
// only use cases and `auth` query the one and queue jobs on the other.
export {
  connect,
  jobQueue,
  listenForChanges,
  type Change,
  type ChangeType,
  type Database,
  type JobQueue,
  type Jobs,
} from '@householdr/db';
export { hears } from './hears';
