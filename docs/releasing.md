# Releasing Householdr

How a release happens, and what to do when one fails
([ADR-0009](adr/0009-development-workflow-and-releases.md) §6, §8).

## How a release happens

1. Every push to `main` runs `🏁 Main` (`.github/workflows/main.yml`). Its first job, release-please,
   keeps a release pull request open with the next version and the changelog, both taken from the
   Conventional Commit titles merged since the last release.
2. Merging that pull request creates the tag `vX.Y.Z` and the GitHub release on its commit. The full
   pipeline then runs on that commit: Bundle, Verify, E2E and Container, which builds the three images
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

The tag and the GitHub release exist before the images are pushed, so a failure in the pipeline, the
scan or the push leaves a release without images.

- **Never move or delete a published tag.** Someone may already have it.
- **A transient failure**, such as a runner, the network or the registry: re-run the failed jobs of the
  same workflow run. They build the same commit.
- **A real failure**, such as a failing test or a vulnerability the scan stops: fix forward. The fix
  merges as `fix(...)`, and release-please cuts the next patch version. Edit the failed release's notes
  to say that no images were published for it.
- **A failed smoke test** means the images are already pushed. Fix forward the same way, and say in
  the failed release's notes not to use it.

## After the first release

A new package on the GitHub Container Registry is private. An admin makes `householdr-web`,
`householdr-worker` and `householdr-migrate` public, so self-hosters can pull them without signing in.
Then the smoke test's registry sign-in goes, so it pulls as they do.
