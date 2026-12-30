# Architecture decision records

| ADR | Title | Status |
|---|---|---|
| [0001](0001-domain-model-and-weekly-allocation.md) | Domain model and weekly allocation | Accepted, superseded in part by 0036, 0039 and 0040 |
| [0002](0002-balance-ledger.md) | Balance ledger — deficits, credit and swaps | Accepted, superseded in part by 0036, 0039, 0040 and 0047 |
| [0003](0003-burden-estimation.md) | Burden estimation — global seed, implicit ratings and the comparison game | Accepted, superseded in part by 0034 and 0036 |
| [0004](0004-recurrence-schedules.md) | Recurrence schedules | Accepted, superseded in part by 0038, 0042 and 0049 |
| [0005](0005-membership-and-availability.md) | Membership and availability | Accepted, superseded in part by 0036 |
| [0006](0006-plan-lifecycle-and-completion.md) | Plan lifecycle and completion | Accepted, superseded in part by 0036, 0049 and 0052 |
| [0007](0007-onboarding.md) | Onboarding a new household | Accepted, superseded in part by 0036, 0039 and 0049 |
| [0008](0008-tech-stack.md) | Tech stack and engineering principles | Accepted, superseded in part by 0025, 0045, 0050 and 0053 |
| [0009](0009-development-workflow-and-releases.md) | Development workflow, CI/CD and releases | Accepted, superseded in part by 0024 and 0027 |
| [0010](0010-identity-invitations-and-childrens-accounts.md) | Identity, invitations and children's accounts | Accepted, superseded in part by 0028, 0029, 0030, 0033, 0035, 0037, 0039, 0043, 0044, 0047, 0048 and 0049 |
| [0011](0011-accessibility-and-responsive-baseline.md) | Accessibility and responsive-first baseline | Accepted, superseded in part by 0049 |
| [0012](0012-privacy-and-data-protection.md) | Privacy and data protection | Accepted, superseded in part by 0029, 0030, 0033, 0034, 0035, 0039 and 0052 |
| [0013](0013-monetisation.md) | Monetisation (public copy; billing operations private) | Draft |
| [0014](0014-notifications-and-reminders.md) | Notifications and reminders | Accepted, superseded in part by 0032, 0035, 0036, 0043, 0046 and 0047 |
| [0015](0015-feature-flags-and-experiments.md) | Feature flags, segments and experiments (public copy; how our Flipt runs is private) | Accepted, superseded in part by 0032 and 0052 |
| [0016](0016-localisation.md) | Localisation | Accepted, superseded in part by 0032 |
| [0017](0017-security-baseline.md) | Security baseline | Accepted, superseded in part by 0025, 0031, 0041 and 0053 |
| [0018](0018-household-safety.md) | Safety inside the household | Accepted, superseded in part by 0029, 0030, 0035, 0039, 0043 and 0047 |
| [0019](0019-live-updates-and-concurrent-edits.md) | Live updates and concurrent edits | Accepted, superseded in part by 0050 |
| 0020 | Hosting and operations | Private |
| [0021](0021-self-hosted-edition.md) | A source-available, self-hostable core | Accepted, superseded in part by 0024 |
| [0022](0022-development-standards-and-adr-first.md) | Development standards and ADR-first development | Accepted |
| [0023](0023-application-layer.md) | A framework-agnostic application layer | Accepted |
| [0024](0024-public-core-from-stage-0.md) | The core is public from stage 0 | Accepted |
| [0025](0025-public-api-and-connected-apps.md) | A public API for your own tasks | Accepted, superseded in part by 0053 |
| [0026](0026-mcp-server.md) | An MCP server for AI assistants | Accepted, superseded in part by 0053 |
| [0027](0027-feature-branches.md) | Feature branches, with end-to-end tests only on the way into `main` | Accepted |
| [0028](0028-one-way-e-mail-changes-and-sign-in-factors.md) | E-mail address changes are one-way, and sign-in changes ask for a factor | Accepted, superseded in part by 0030 and 0037 |
| [0029](0029-guardians-approve-changes-to-a-childs-profile.md) | Every guardian approves a change to a child's profile | Accepted |
| [0030](0030-recovery-codes-for-every-account.md) | Recovery codes for every account, and the way back without them | Accepted |
| [0031](0031-the-proxy-limits-requests-in-general.md) | The proxy limits requests in general | Accepted |
| [0032](0032-whats-new-ships-with-the-app.md) | What's new ships with the app | Accepted |
| [0033](0033-ending-a-childs-managed-account.md) | Ending a child's managed account | Accepted, superseded in part by 0043 |
| [0034](0034-no-household-average.md) | No household average of how hard tasks are | Accepted |
| [0035](0035-members-are-told-when-their-household-closes.md) | Members are told when their household closes | Accepted |
| [0036](0036-a-household-of-one.md) | A household of one | Accepted, superseded in part by 0049 |
| [0037](0037-a-weaker-way-in-never-opens-a-stronger-one.md) | A weaker way in never opens what a stronger one guards | Accepted |
| [0038](0038-tasks-that-come-several-times-a-week.md) | Tasks that come several times a week belong to their days | Accepted |
| [0039](0039-what-our-policies-promise.md) | What our policies promise, the product does | Accepted, superseded in part by 0036 and 0052 |
| [0040](0040-fair-over-many-weeks.md) | The division stays fair over many weeks | Accepted |
| [0041](0041-your-own-tasks-in-your-calendar.md) | Your own tasks in your calendar | Accepted |
| [0042](0042-dates-from-a-calendar-file.md) | A task's dates from a calendar file | Accepted |
| [0043](0043-taking-an-account-over-takes-7-days.md) | Taking a child's account over takes 7 days | Accepted, superseded in part by 0044 |
| [0044](0044-taking-an-account-over-takes-7-days-from-18-too.md) | Taking an account over takes 7 days from 18 too | Accepted |
| [0045](0045-no-number-on-the-apps-icon.md) | No number on the app's icon | Accepted |
| [0046](0046-the-daily-overview-tells-what-can-wait.md) | The daily overview tells what can wait | Accepted, superseded in part by 0049 |
| [0047](0047-a-guardian-answers-a-swap-for-their-child.md) | A guardian answers a swap for their child | Accepted |
| [0048](0048-the-look-of-the-app.md) | The look of the app | Accepted, superseded in part by 0049 |
| [0049](0049-one-place-for-each-kind-of-link.md) | One place for each kind of link | Accepted |
| [0050](0050-your-own-tasks-without-a-connection.md) | Your own tasks without a connection | Accepted |
| [0051](0051-bringing-in-a-list-of-tasks.md) | Bringing in a list of tasks | Accepted |
| [0052](0052-insights-for-a-household-and-for-the-operator.md) | Insights for a household, and for the operator | Accepted |
| [0053](0053-connect-an-assistant-with-allow.md) | Connect an assistant with "Allow" | Accepted |
| [0054](0054-each-reader-downloads-only-their-own-language.md) | Each reader downloads only their own language | Accepted |

## Planned

None. New ADRs are added as decisions come up.

## Private ADRs

This repository is the source-available core. Its ADRs were copied from the private design repository
when the core was split off ([ADR-0021](0021-self-hosted-edition.md) §1). ADR-0020 (hosting and
operations) and the roadmap stay private; ADR-0013 and ADR-0015 are published without their
operational details. Numbering is shared, so a number listed as private, or missing, belongs to a
private ADR.

## Format

Each ADR has a status (`Draft`, `Accepted`, `Superseded by NNNN`), context, the decision, the
alternatives considered, consequences and open questions. Start from the [template](template.md).
Number ADRs sequentially across both repositories (PROC-5); never reuse or renumber one. Supersede an accepted
ADR with a new one rather than rewriting it. The full process is in
[`docs/standards/process.md`](../standards/process.md) (PROC-1 to PROC-5).
