# Releasing Householdr

How a release happens, and what to do when one fails
([ADR-0009](adr/0009-development-workflow-and-releases.md) §6, §8).

## How a release happens

1. Every push to `main` runs `🏁 Main` (`.github/workflows/main.yml`). Its first job, release-please,
   keeps a release pull request open with the next version and the changelog, both taken from the
   Conventional Commit titles merged since the last release.
2. Merging that pull request creates the tag `vX.Y.Z` and the GitHub release on its commit. The full
   pipeline then runs on that commit: Bundle, Verify, Unit, E2E and Container, which builds the three images
   and scans them.
3. Only if all of that passes does `🚀 Publish: Images` push exactly the images Container scanned, as
   `X.Y.Z`, `X.Y` and the commit's SHA. `🧪 Test: Smoke` then starts them from the registry with the
   release's own `compose.yaml` and `.env.example`, as [self-hosting](self-hosting.md) describes.

The first release is `0.1.0`. Until `1.0.0`, a breaking change or a `feat` raises the minor version, and
a `fix` the patch.

## The changelog

The release notes list features, fixes, performance changes and reverts; other types don't change
anything for users, so they're left out. Every feature lands behind a release flag, so its `feat`
commit reaches a release before the feature is on. The pull request that removes a feature's flag
(CODE-20) therefore carries a `feat(...)` title that describes the feature, so the release that ships
it announces it.

## When a release fails

The tag and the GitHub release exist before the images are pushed. So a failure in the commit check,
the pipeline, the scan or the push leaves a release without images.

- **Never move or delete a published tag.** Someone may already have it.
- **Use "Re-run failed jobs", never "Re-run all jobs".** Re-running all jobs runs release-please again.
  It finds its pull request already released and creates nothing, so every job after it is skipped. The
  run goes green, and nothing is published. If that has happened, fix forward.
- **A transient failure**, such as a runner, the network or the registry: re-run the failed jobs of the
  same workflow run. They build the same commit. The jobs hand the build and the images to each other
  as artifacts, which are kept for one day. After that, a re-run fails, so fix forward.
- **A failed commit check** (`🚀 Publish: Check the commit`) means release-please released a commit
  other than the one the run builds. That happens when a later push replaced the release's run before
  it started (`main.yml`). A re-run can't fix it: fix forward.
- **A real failure**, such as a failing test or a vulnerability the scan stops: fix forward. The fix
  merges as `fix(...)`, and release-please cuts the next patch version. Edit the failed release's notes
  to say that no images were published for it.
- **A failed smoke test** means the images are already pushed. If the failure was transient, such as a
  pull from the registry, re-run the smoke test alone: it pulls again. Otherwise fix forward the same
  way, and say in the failed release's notes not to use it.

## Between releases

Every Monday, `🐳 Image scan` (`.github/workflows/image-scan.yml`) scans the latest release's images
again, with the same Grype and the same rule as the release. It lists every high and critical finding
in its summary, and fails when one has a fix. It can also be started by hand from the Actions tab.

- **A failure at `🐳 Container: Scan`** means a published release has a vulnerability that a new
  release can fix, often in the base image. Merge what brings the fix as a `fix(...)`, such as
  Dependabot's base-image bump or a dependency update, and release-please cuts the next patch version.
- **A failure at `🐳 Container: Pull`** means the latest release's images can't be pulled, so nothing
  was scanned. Usually its release run failed, and it has no images (see "When a release fails"). The
  scan then fails every week until the next release, which fixing forward brings.

GitHub turns a scheduled workflow off after 60 days without activity in the repository; the Actions
tab turns it back on.

## After the first release

Once the first release's run has passed, start `🐳 Image scan` by hand from the Actions tab. Its
sign-in to the GitHub Container Registry and its pull can't run until a release has published images,
so this first run checks them.

A new package on the GitHub Container Registry is private. An admin makes `householdr-web`,
`householdr-worker` and `householdr-migrate` public, so self-hosters can pull them without signing in.
Then the registry sign-ins go, so the release and the weekly scan pull as self-hosters do: the smoke
test's in `main.yml`, and in `image-scan.yml` both `🐳 Container: Sign in` and the job's
`packages: read`.
