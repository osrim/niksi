# CI

The `niksi` GitHub Action runs `nik` in a workflow, so you can restore, update, and scan skills without installing anything yourself. For other CI systems, see [commands.md](commands.md#ci).

Pick the section for what you want to do:

| you want to | action mode | section |
| --- | --- | --- |
| Have your project's skills on disk in a job, and fail when the lockfile is stale. | `install` | [Restore skills in a job](#restore-skills-in-a-job) |
| Check the installed skills with the current rules on every pull request. | `install` | [Audit skills in a pull request](#audit-skills-in-a-pull-request) |
| Get a pull request when a skill from a Git source has an update. | `update` | [Get pull requests for skill updates](#get-pull-requests-for-skill-updates) |
| Record the new integrity of skills that you keep in your own repository. | `update` | [Record edits to your own skills](#record-edits-to-your-own-skills) |
| Scan the skills you publish, and show a badge in your README. | `scan` | [Scan a skill repository](#scan-a-skill-repository) |

## Set up the action

Add a step that uses `osrim/niksi` and sets `mode`:

```yaml
- uses: osrim/niksi@v0.5.1
  with:
    mode: install
```

The examples on this page use the tag so they're easy to read. In your workflow, pin the action to the full commit of the release tag, and keep the tag in a comment:

```yaml
- uses: osrim/niksi@<commit of v0.5.1> # v0.5.1
```

The action downloads the `nik` binary of its own release, checks it against the release's `checksums.txt`, and puts it on `PATH`. To run another release, set `version`, for example `version: 0.3.7`.

The action runs on GitHub-hosted Linux and macOS runners, x64 or arm64. It needs `bash`, `curl`, `git`, `jq`, and `gh`, which GitHub-hosted runners include. There's no Windows build.

## Restore skills in a job

Install mode runs `nik install --project --yes` in the checkout. It restores every enabled skill in `niksi-lock.json` and fails the step when `nik` exits non-zero. Use it before a step that needs the skills, such as an agent that runs in CI.

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: osrim/niksi@v0.5.1
        with:
          mode: install
          agent: claude
```

The action passes `agent` to `--agent`, which sets the agents for link entries that record no agents. Without `agent`, `nik` uses the detected defaults. Link entries that record agents, agent copies, and path copies install to the destination that their lockfile entry records.

The step fails in these cases:

- A skill doesn't match its recorded integrity.
- A local skill's source changed since `niksi-lock.json`. Run `nik update <skill>` and commit the lockfile.
- A local source no longer has the skill. Run `nik remove <skill>` and commit the lockfile.
- A skill comes from a source that the policy in `niksi.json` doesn't allow. The step restores nothing. Run `nik remove <skill>`, or allow the source in `niksi.json`. See [Project configuration](configuration.md#project-configuration).
- `niksi.json` isn't valid. The step exits `2`.

## Audit skills in a pull request

To check a project's skills on every pull request, restore them, then run `nik audit`. Install mode puts `nik` on `PATH` for the later steps of the job.

```yaml
name: skill audit

on:
  pull_request:

permissions: {}

jobs:
  audit:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: osrim/niksi@v0.5.1
        with:
          mode: install
          agent: claude
      - run: nik audit --project
```

Keep the audit after the install. `nik audit` reads the files on disk, and a fresh checkout usually has none of them, so an audit that runs first scans nothing and exits `1`.

The audit step ends with one of these codes:

| code | meaning | what to do |
| --- | --- | --- |
| `0` | No finding needs attention, or no enabled skill is recorded. Info findings and [accepted critical findings](security-scan.md#accepted-findings) pass. | Nothing. |
| `1` | A skill has a warn finding or can't be read, or nothing was scanned because the recorded skills are missing. | Read the finding in the job log and look up its rule in [rules.md](rules.md). If the last line says `Nothing scanned`, run the install first. |
| `2` | Invalid usage, or `niksi.json` isn't valid. | Fix the command or the file that the message names. |
| `3` | A critical finding that `niksi-lock.json` doesn't accept, or a warn finding when `niksi.json` sets `policy.denyWarn`. | Read the flagged file before you merge. |

When some skills are missing and others were scanned, the findings decide the code, and the last line counts the missing ones.

A warn finding fails this job on every run, because the lockfile records acceptance for critical findings only.

## Get pull requests for skill updates

Update mode runs `nik update --project --yes --report <file>` in the checkout and adds [the report](commands.md#update-report) to the job summary. The report lists each skill with its old and new revision, a diff stat, its diff in a folded block, a link that compares the two commits on `github.com` or `gitlab.com`, its new findings with what to check, and a count of the findings unchanged since install. Without `source`, the action passes `--all`, which selects every skill that isn't pinned.

An upstream revision that changes a skill's files waits for a later run while it is younger than 3 days, so a tag pushed from a hijacked account doesn't reach your pull request the same day. The report lists a waiting skill under **Not updated** with its age. See [the cooldown](commands.md#cooldown).

When `pull-request` is `true`, the default, the action then manages one pull request:

1. It commits `niksi-lock.json` and the skill copies it records, made with `--copy`, to `branch` and force-pushes it. New copy files that `.gitignore` excludes, and other files that earlier steps of the job wrote or staged, stay out of the commit.
2. It opens a pull request into the branch the workflow runs on, with `title` as the title and the report as the body. If a pull request from `branch` is already open, it updates that one.
3. When none of those files changed, it opens nothing and prints `Nothing to update.` It also closes the open pull request from `branch`, unless a skill needs a person (exit `3`).

GitHub limits a pull request body to 65,536 characters and a job summary to 1 MiB. When the report is longer than 60,000 bytes in the body, or 1,000,000 bytes in the summary, the page leaves out what does not fit:

1. It leaves out diffs, and says so under each skill that lost one.
2. When there is still no room, it leaves out the lines that say what to check, then the diff stats and the compare links.
3. The outcomes and the findings stay. When they alone don't fit, the page ends with the number of lines left out.

A shortened body starts with a link to the job summary. A shortened summary names the `report` output, which always holds the whole report.

The report holds text of the changed files, with [secrets masked](security-scan.md#masked-secrets) and each skill's diff cut at 5,000 characters. When a skill comes from a private source, everyone who can read the pull request or the job summary can read that text.

To check for updates once a week, run update mode on a schedule:

```yaml
name: skill updates

on:
  schedule:
    - cron: "0 6 * * 1"
  workflow_dispatch:

permissions: {}

jobs:
  update:
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: osrim/niksi@v0.5.1
        with:
          mode: update
```

### Permissions and tokens

Before update mode can open a pull request, set up the repository:

1. Give the job `contents: write` to push the branch and `pull-requests: write` to open the pull request.
2. In the repository settings, under **Actions** > **General**, turn on **Allow GitHub Actions to create and approve pull requests**.

The action pushes and calls `gh` with `token`, which defaults to `GITHUB_TOKEN`. It replaces the credentials that `actions/checkout` stores, so `persist-credentials: false` works.

GitHub starts no workflows for a pull request that `GITHUB_TOKEN` opens, so checks don't run on it. The pull request body says so and tells someone with write access to select **Approve workflows to run** on the pull request to start them. To get checks without that step, set `token` to a GitHub App token or a fine-grained token with the same permissions.

`nik update` reads skill files and never runs them, so the job runs no upstream skill code while it holds the token.

### Critical findings and the project policy

A critical finding needs a person's approval, and update mode never skips it. The blocked skill stays at its recorded revision. The report lists it under **Needs a person**, with the `nik update` command to run in a terminal. The action still opens the pull request with the other updates, then fails the step with exit `3`.

The policy in `niksi.json` blocks a skill the same way. When `policy.denyWarn` is `true`, a warn finding needs approval like a critical one. When `policy.sources` doesn't allow a skill's source, the skill stays at its recorded revision, and the report lists it under **Needs a person** with its source. Remove the skill with `nik remove`, or allow its source in `niksi.json`. See [Project configuration](configuration.md#project-configuration).

When `nik update` exits `1` or `2`, the action opens no pull request and fails the step.

## Record edits to your own skills

If you keep your own skills in the repository, such as in `skills/`, editing one changes its integrity. Until `niksi-lock.json` records the new integrity, `nik install` fails for that skill. Update mode with `source: local` records it for you after each push. It leaves skills from Git sources at their recorded revision.

This workflow has two jobs. On a pull request, the `review` job sets `pull-request` to `false`: it shows the report in the job summary, pushes nothing, and needs no write permission. After a push to `main`, the `pull-request` job opens the lockfile pull request.

```yaml
name: skills lockfile

on:
  push:
    branches: [main]
    paths: ["skills/**", "niksi-lock.json"]
  pull_request:
    paths: ["skills/**", "niksi-lock.json"]

permissions: {}

concurrency:
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true

jobs:
  review:
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: osrim/niksi@v0.5.1
        with:
          mode: update
          source: local
          pull-request: false

  pull-request:
    if: github.event_name == 'push'
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: osrim/niksi@v0.5.1
        with:
          mode: update
          source: local
```

The `concurrency` group stops two runs on `main` from force-pushing the branch at the same time. Merging the lockfile pull request starts the workflow again. That run finds nothing to update and opens nothing.

The `pull-request` job needs the same [permissions and repository setting](#permissions-and-tokens) as any update mode job.

## Scan a skill repository

Scan mode uses the same scan rules as `nik add`. It reads each discovered skill under `path` directly from the checkout, including skills with the same name in different directories. It fails the step on a critical finding. Warn and info findings pass, and the checkout's `niksi.json` doesn't apply. Scan mode needs a `nik` binary from v0.5.0 or later.

```yaml
name: skill scan

on:
  push:
    branches: [main]
  pull_request:

permissions: {}

jobs:
  scan:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: osrim/niksi@v0.5.1
        with:
          mode: scan
```

The job summary shows the number of scanned skills and the findings by severity. The job log shows every finding. [rules.md](rules.md) explains each rule.

### Add the badge

Scan mode writes a Markdown badge to the job summary and to the `badge` output. The badge shows the status of the scan workflow on the default branch and links to `niksi`:

```markdown
[![niksi scan](https://github.com/owner/skills/actions/workflows/skill-scan.yml/badge.svg)](https://github.com/osrim/niksi)
```

Copy it into your README. The badge shows the status of the whole workflow, so keep the scan in a workflow of its own.

## Inputs

| input | action mode | default | meaning |
| --- | --- | --- | --- |
| `mode` | all | | `install`, `update`, or `scan`. Required. |
| `version` | all | the action's release | The `niksi` version to run. |
| `agent` | `install` | | Agents for link entries that record no agents, separated by commas. |
| `source` | `update` | | Update only the skills from this source. Takes the coordinates that `nik update --source` takes, including `local`. |
| `pull-request` | `update` | `true` | Open or update a pull request. `false` writes only the report. |
| `branch` | `update` | `niksi-update` | The pull request branch. It must differ from the branch the workflow runs on. |
| `title` | `update` | `chore: update skills` | The pull request title and commit message. |
| `token` | `update` | `GITHUB_TOKEN` | The token that pushes the branch and calls `gh`. |
| `path` | `scan` | `.` | The directory to scan. |

## Outputs

| output | action mode | value |
| --- | --- | --- |
| `report` | `update` | Path of the Markdown report. |
| `pull-request-url` | `update` | URL of the opened or updated pull request. Empty when nothing changed. |
| `badge` | `scan` | Markdown for the badge. |

## Exit codes

The step exits with the code of `nik`, as listed in [commands.md](commands.md#exit-codes), except where this table says otherwise.

| code | install | update | scan |
| --- | --- | --- | --- |
| `0` | Every enabled skill is on disk with its recorded integrity. | Every selected skill is up to date or updated. The pull request is open, updated, or closed. | No critical finding. Warn findings pass. |
| `1` | A skill failed to restore, or a skill comes from a source that `niksi.json` doesn't allow. | A skill failed. No pull request. | `path` isn't a directory, no skills were found, a skill couldn't be read, or the `nik` binary is older than v0.5.0. |
| `2` | Invalid input, or an invalid `niksi.json`. | Invalid input. Also when `pull-request` is `true` and the workflow doesn't run on a branch, such as on `pull_request`, or when `branch` is the branch it runs on. | Invalid input. |
| `3` | | Findings that need approval, or the policy in `niksi.json`, blocked a skill. The pull request still carries the other updates, even when another skill failed. The job summary lists that skill under **Not updated**. | A skill has a critical finding. |

An unknown `mode` exits `2`. An invalid `version`, a failed download or checksum, or an unsupported runner exits `1`.
