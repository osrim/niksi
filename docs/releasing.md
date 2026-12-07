# Releasing

For maintainers. A release is a tag, a GitHub Release with four binaries, one or two Homebrew formulas, and, for a stable version, five npm packages.

## Version scheme

`niksi` is 0.x. A breaking change bumps the minor version. Anything else bumps the patch version. Move to 1.0 when a breaking minor bump would annoy users.

The version lives in `cli/package.json`. The tag is the version with a `v` prefix. `release.yml` fails when they differ.

The GitHub Action at a tag downloads the binaries of that tag's release. A workflow that uses `osrim/niksi@vX.Y.Z` fails until `release.yml` uploads them. For that reason, the `action` job in `checks.yml` runs on pull requests only: `bumpp` pushes the release commit to `main` before the binaries exist.

## Release notes

The release notes are the version's entry in `CHANGELOG.md`, under the heading `## [X.Y.Z](...)`. In Claude Code, run `nik install --agent claude` once per checkout to link the skill from `niksi-lock.json`, then run `/start-release X.Y.Z` on `main` to draft the entry from the commits since the previous release. The skill leaves the entry uncommitted and replies with the remaining steps.

An alpha gets its own entry. A stable version's entry covers every commit since the previous stable version, alphas included, because stable users never saw the alphas. Move any applicable notes from `Unreleased` into the version entry.

## Release command

From `cli/`, on `main`, with only the changes `/start-release` leaves: the `CHANGELOG.md` entry and, for a stable version, the version examples in `docs/ci.md` and `docs/commands.md`:

```sh
bun run release X.Y.Z
```

`bumpp` writes `cli/package.json`, commits it with `CHANGELOG.md` and the version examples in `docs/ci.md` and `docs/commands.md` as `chore: release vX.Y.Z`, tags `vX.Y.Z`, and pushes. The tag push starts `release.yml`. `cli/bump.config.ts` stops the bump when `CHANGELOG.md` has no entry for the version.

`bumpp` is a pinned dev dependency. Do not run `bunx bumpp`. `bunx` fetches the latest version and its dependencies at release time and runs them on the machine that holds push rights. The pin, the lockfile hash, and the three-day `minimumReleaseAge` in `bunfig.toml` cover `bumpp` like any other dependency.

After the run stages the npm packages, approve them. See "Approving the npm packages" below.

## What release.yml does

The `build` job is a matrix. Each matrix job compiles one binary on a runner that can run it:

| binary | runner |
| --- | --- |
| `darwin-arm64` | `macos-latest` |
| `darwin-x64` | `macos-latest`, smoke test under Rosetta |
| `linux-x64` | `ubuntu-latest` |
| `linux-arm64` | `ubuntu-24.04-arm` |

Each matrix job checks `nik --version`, runs `nik add` and `nik install` against a local skill, and uploads `niksi-<os>-<arch>.tar.gz` as a workflow artifact. The `linux-x64` job also runs the test suite. The matrix holds no secrets, so it is the only place that installs dependencies and runs third-party code.

The `release` job runs on `ubuntu-latest` after all matrix jobs pass. It holds the release token, the tap deploy key, and the npm OIDC token, so it never runs `bun install`. The two scripts it runs import only builtins and `package.json`.

1. Checks that `cli/package.json` matches the tag and that `CHANGELOG.md` has an entry for the version.
2. Downloads the tarballs and writes `checksums.txt`.
3. Uploads them to a GitHub Release, with the `CHANGELOG.md` entry and an Install section as the notes.
4. Renders `Formula/niksi-alpha.rb` and, for a stable version, `Formula/niksi.rb` with `cli/scripts/brew-formula.ts`, then pushes them to `osrim/homebrew-tap` with the `TAP_DEPLOY_KEY` secret.
5. For a stable version, renders the npm packages with `cli/scripts/npm-packages.ts`, unpacks one binary into each platform package, and stages them with `npm stage publish`.

Step 4 runs after the Release. The asset must be public before the formula points at it. From then on `brew upgrade` serves the new version. The script never moves a formula to an older version, so a patch release tagged after an alpha leaves `niksi-alpha` on the alpha.

Step 5 stages `niksi` and the four platform packages `@osrim/niksi-<os>-<arch>`. Installs do not see a staged version until a maintainer approves it. `niksi` holds `bin/nik.js`, a node shim that runs the binary from the platform package npm installed, and pins the four as `optionalDependencies` at the release version.

The step skips a package that the registry already published at that version. It cannot see staged versions, because the OIDC token can only stage. There is no npm token. The registry trusts `release.yml` through OIDC and records provenance on the package page. The npm CLI does the publish, not `bun publish`, because OIDC lives in npm's client.

The GitHub Release stays the source of truth. The update notice in `nik` reads it, then names `brew`, `npm`, or the download page depending on where the running binary lives.

## Approving the npm packages

The trusted publisher can only stage. Approval is the human step that a stolen workflow, action, or GitHub session cannot perform. It needs a 2FA code per package.

```sh
npm login
npm stage list                     # one stage id per package
npm stage download <stage-id>      # optional: inspect a tarball
npm stage approve <stage-id>       # the four @osrim/niksi-* first, then niksi
npm logout
```

The registry scans each staged tarball before it accepts an approval. Until then `approve` fails with "automated review hasn't finished". The binaries take a few minutes. Retry.

Approve the platform packages before `niksi`, so `niksi` never resolves before its binaries exist. `npm stage reject <stage-id>` drops a staged version and spends the version number. Log out afterwards. The 2025 worms stole live sessions from `~/.npmrc`.

Then check from an empty directory: `npx niksi --version`.

To check the build and the formulas locally, use a fake `checksums.txt` with four different hashes. Render both formulas into a scratch directory and lint them:

```sh
bun run build && ./dist/nik --version
printf '%064d  niksi-darwin-arm64.tar.gz\n%064d  niksi-darwin-x64.tar.gz\n%064d  niksi-linux-arm64.tar.gz\n%064d  niksi-linux-x64.tar.gz\n' 1 2 3 4 > dist/checksums.txt
bun scripts/brew-formula.ts stable 0.1.0 dist/checksums.txt dist/tap
bun scripts/brew-formula.ts alpha 0.2.0-alpha.0 dist/checksums.txt dist/tap
brew style dist/tap/Formula/*.rb
```

To check the npm packages locally, stage them with the binary you just built. Then install the two that fit this machine into a new empty directory. `--install-links` copies them in the way a registry install does. Without it, npm links the directories and `nik` can't find its binary. `npm pack --dry-run` on `dist/npm/niksi` must list only `LICENSE`, `README.md`, `bin/nik.js`, and `package.json`.

```sh
platform=$(./dist/nik --version | cut -d' ' -f2)
bun scripts/npm-packages.ts 0.1.0 dist/npm
cp dist/nik "dist/npm/niksi-$platform/nik"
npm pack --dry-run dist/npm/niksi
cd "$(mktemp -d)" && npm init -y > /dev/null
npm install --install-links "$OLDPWD/dist/npm/niksi" "$OLDPWD/dist/npm/niksi-$platform"
./node_modules/.bin/nik --version
```

## npm setup, once

The registry only accepts a trusted publisher on a package that already exists, so a maintainer first published each of the five by hand.

1. `npm login`. Run `bun scripts/npm-packages.ts 0.0.0 dist/npm`, then `npm publish --access public` in each directory under `dist/npm`. At `0.0.0` the platform packages hold no binary. Never reuse a version. `0.0.0` stays on the registry.
2. On [npmjs.com](https://www.npmjs.com), for each package, Settings:
   - Trusted Publisher: GitHub Actions, owner `osrim`, repository `niksi`, workflow `release.yml`, environment empty. Leave "Allow `npm publish`" unticked. The workflow only needs staging, which is always allowed.
   - Publishing access: "Require two-factor authentication and disallow bypass 2fa tokens".
3. `npm logout`. Never create a granular access token for these packages. Use a passkey or security key for npm 2FA, not an authenticator app. The 2025 phishing sites relayed one-time codes.

After that, `release.yml` stages every release and you approve it. Provenance appears on each package page.

## Supported platforms

macOS on Apple silicon and Intel. Linux on x64 and arm64 with glibc 2.17 or newer. The x64 binaries are Bun `baseline` builds, so they run without AVX2 and under Rosetta. Alpine and other musl distributions are not supported. Bun has `-musl` targets when that changes.

## Alpha releases

An alpha is a numbered prerelease of the next version, such as `0.5.0-alpha.0`. Run `/start-release` and the release command with the full alpha version:

```sh
bun run release 0.5.0-alpha.0   # each alpha
bun run release 0.5.0           # the final version, when the alphas are done
```

A tag with `-` becomes a GitHub prerelease. The update notice and `releases/latest` skip it. The tap step updates only `niksi-alpha`, so `niksi` users never see it. The npm step skips it, so an alpha needs no approval and never reaches npm.

To follow every release, alphas included, on your own machines:

```sh
brew install osrim/tap/niksi-alpha   # brew uninstall niksi first: both formulas install nik
brew upgrade niksi-alpha             # after each release
```

`niksi-alpha` follows stable releases too, so it never falls behind `niksi`. The update notice stays quiet about newer alphas, so run `brew upgrade` yourself.

While an alpha is out, `cli/package.json` on `main` holds the alpha version, and `osrim/niksi@main` downloads the alpha binaries.

## When a release fails

- Never reuse a version. A version that reached the tap or the registry is on users' machines. npm refuses a version it saw before, even after `npm unpublish`.
- Runner or network failure: re-run from the Actions tab with `workflow_dispatch` and the tag as input. Existing assets are replaced. For a tag cut before `CHANGELOG.md` existed, also pick the tag as the workflow ref, so the tag's own `release.yml` runs. The current one fails on the missing entry.
- Failure before the tap step, fix needed in code: delete the tag and the Release, merge the fix on `main`, then tag again by hand. `cli/package.json` already holds `X.Y.Z`, so `bumpp` is not run again.

  ```sh
  gh release delete vX.Y.Z --yes
  git push origin :refs/tags/vX.Y.Z
  git tag -d vX.Y.Z
  # after the fix is on main
  git tag vX.Y.Z && git push origin vX.Y.Z
  ```

- Failure in the npm step: first approve or reject every package the run already staged, with `npm stage list`. Then re-run from the Actions tab. The step skips published versions but cannot see staged ones, and npm rejects a second stage of the same version.
- A staged package you do not trust: `npm stage reject <stage-id>`, then ship a patch release. Nothing reached users.
- Failure after the tap step, or a bug found in a shipped version: ship a patch release.
