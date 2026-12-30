// Sign-in, sessions and cookies, between the application and the web app (ADR-0023 §2, clarification).
export { deleteInactiveAccounts } from './inactive-accounts';
export {
  accountEmailSent,
  deleteOldAccountEmails,
  forgetAccountEmail,
  passToGuardians,
  prepareAccountEmail,
  type AccountEmail,
  type AccountEmailContext,
  type EmailToAccount,
  type TakeOverNews,
  type Warning,
} from './account-emails';
export { holdForDeletion } from './account-deletion';
export { createAuth, type Auth, type AuthSettings } from './auth';
export {
  accessKeyHolder,
  accessKeysOf,
  deleteExpiredAccessKeys,
  endAccessKey,
  makeAccessKey,
  maxAccessKeys,
  seeAccessKeys,
  unseenAccessKeys,
  type AccessKey,
  type KeyHolder,
} from './access-keys';
export { assistants, type Assistant } from './assistants';
export {
  assistantAnswer,
  authorizationFields,
  readAuthorizationRequest,
  type AuthorizationRequest,
} from './authorization-request';
export { allowAssistant, giveTokens, tidyConnection, type TokenError } from './connections';
export {
  calendarAddressOf,
  endCalendarAddress,
  makeCalendarAddress,
  type CalendarAddress,
} from './calendar-address';
export { type Cookie } from './cookies';
export { deleteForgottenCounts } from './forgotten-counts';
export { counterKeys, type CounterKey } from './counter-keys';
export { instanceOrigin } from './instance-origin';
export { sessionSecret } from './session-secret';
export { totpKeys, type TotpKeys } from './totp-keys';
export {
  createHouseholdWithPasskey,
  createHouseholdWithPassword,
  householdPasskeyOptions,
  householdTwoFactorSetup,
  type HouseholdSignUpContext,
  type HouseholdSignUpField,
} from './household-sign-up';
export {
  invitationPasskeyOptions,
  joinWithPasskey,
  joinWithPassword,
  type InvitationSignUpContext,
  type InvitationSignUpField,
} from './invitation-sign-up';
export {
  approveDevice,
  askedToSignIn,
  askToSignIn,
  collectSession,
  mayApproveDevices,
  deleteOldDeviceRequests,
  deviceCookie,
  findAskingDevice,
  type AskingDevice,
} from './device-sign-in';
export { answerRequest } from './guardian-requests';
export {
  deletionByGuardian,
  guardedChildren,
  removeChildsPasskey,
  signOutChildsDevice,
  type GuardedChangeResult,
} from './guarded-children';
export { forgetOldBrowsers } from './known-browsers';
export { factorChallenge, type Factor, type FactorChange, type FactorFailure } from './factor';
export { confirmWithPasskey, passkeyChallenge, signInWithPasskey } from './passkey-sign-in';
export { type Terms } from './passkey-sign-up';
export {
  accountPasskeys,
  addPasskey,
  approvedByGuardian,
  confirmAddingPasskey,
  confirmWithPassword,
  passkeyOptions,
  type PasskeysContext,
  removePasskey,
  signedInRecently,
} from './passkeys';
export { accountAddress, accountHasPassword, accountLabel } from './account';
export { confirmEmailChange, emailChangeAddress, requestEmailChange } from './email-change';
export {
  finishTakeOvers,
  requestTakeOver,
  stopLinkWorks,
  stopTakeOver,
  stopTakeOverByLink,
  takeOver,
} from './take-over';
export {
  decideTakeOver,
  deleteOldTakeOverChecks,
  logOpenChecks,
  openChecks,
  reportTakeOver,
  tellOfChecks,
  type TakeOverDecided,
} from './take-over-check';
export { changePassword } from './password-change';
export {
  passwordResetRequest,
  requestPasswordReset,
  resetLink,
  setNewPassword,
  type NewPasswordResult,
  type PasswordResetContext,
} from './password-reset';
export { recoverWithCode } from './code-recovery';
export {
  recoverWithPasskey,
  makesFirstWayIn,
  recoversPasskey,
  recoveryPasskeyOptions,
} from './passkey-recovery';
export {
  passwordSignIn,
  signInWithPassword,
  type Client,
  type SignInContext,
  type SignInResult,
} from './sign-in';
export {
  deleteExpiredLinks,
  requestSignUp,
  signUpLinkAddress,
  signUpRequest,
  type SignUpContext,
} from './sign-up';
export { recoveryCodesLeft } from './recovery-codes';
export {
  accountTwoFactor,
  finishTwoFactor,
  offersTwoFactor,
  replaceRecoveryCodes,
  startTwoFactor,
  turnOffTwoFactor,
  type TwoFactorContext,
  type TwoFactorSetup,
} from './two-factor';
export { deleteExpiredSecurityRecords } from './security-records';
export { codeAwaited, signInWithCode, type CodeResult } from './two-factor-sign-in';
export {
  sessionStands,
  currentSession,
  deleteExpiredSessions,
  deviceToSignOut,
  replaceSession,
  sessionCookie,
  signedInDevices,
  keepTasksHere,
  signOut,
  signOutDevice,
  signOutOtherDevices,
  type Device,
  type Session,
  type SessionsContext,
  type SignOutDeviceResult,
} from './sessions';
export {
  changeChild,
  childUsing,
  makeWay,
  restingCookie,
  restingOnDevice,
  type Browser,
  type ChangeChildResult,
  type ChildOnDevice,
} from './shared-device';
export { signOutEveryone } from './sign-out-everyone';
export { deleteByOperator, exportByOperator, leaveForSuspended } from './suspended-rights';
export { deleteOldSuspensions, liftSuspension, suspendAccount, useAccount } from './suspension';
