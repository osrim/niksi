# Architecture

For contributors. `niksi` is a Bun workspace with one package in `cli/`. Terms follow [CONTEXT.md](../../CONTEXT.md).

## Layers

```text
index.ts -> commands -> ui -> core
                    \------> core
```

- `index.ts` registers commands, renders root help, starts the update check, and turns argument and top-level errors into exit codes. It handles `__complete-skills` and `__scan-source` before argument parsing and the update check.
- `commands/` owns each command's policy and sequence. A prompt or spinner used by one command only may live in that command.
- `ui/` holds terminal behavior shared by commands: prompts, the review gate, reports, styling, per-skill progress, and exit status for UI failures.
- `core/` implements behavior with no terminal input, terminal output, or process exit. Its errors and results carry text from outside unescaped, and [`ui/style.ts`](terminal-style.md#text-from-outside) makes it safe when it prints.

Imports point downward only. Commands may import `ui/` and `core/`. UI may import `core/`. Nothing imports `commands/` or `index.ts`.

## Modules

```text
cli/src/
  index.ts
  test-env.ts        environment capture and restore, tests only
  test-cli.ts        CLI runners and fixtures, tests only
  test-output.ts     output capture and fake terminal, tests only
  test-color.ts      fresh-process probe for color output, tests only
  test-timing.ts     slowdown against a same-size linear baseline, tests only
  commands/          add, adopt, install, update, remove, list, audit, disable, enable, prune, completion, scan-source
  ui/                prompts and the frame, error messages, review, gate, decisions, pager, reports, help, status, destination choices
  core/
    add-command.ts   the destination flags of a printed nik add command
    completion/      completion spec from the registered commands, bash, zsh, and fish scripts, skill names for the helper
    config.ts        remembered scope and agent choices
    gone.ts          the commands that remove a gone skill or switch to a namesake
    patch.ts         a Git patch by file, with secrets masked, for the review and the report
    patch-stat.ts    changed line counts by file, from the masked patch
    paths.ts         XDG roots, project root, lockfile path
    policy.ts        lockfile entries and sources checked against the project policy
    project-config.ts niksi.json: project cooldown and project policy, read in project scope only
    suggest.ts       command and option typo suggestions
    update-check.ts  latest release version check
    update-report.ts Markdown report of an update run
    json.ts          JSON text with control characters escaped
    run-json.ts      the JSON of an add or update run, from the run report
    usage.ts         usage error type and its remedy
    verdicts.ts      JSON entry of each verdict and the exit code of update --check
    source/          coordinates, Git and local sources, the clone cache, discovery, listings, revisions, upstream, release age, provenance hints, content match, namesakes of a gone skill, diffs of two sets of files, compare links
    skill/           files, frontmatter, integrity, dependency mentions, Markdown map
    scan/            the skill file reader, scan rules, findings, and per-rule fixtures
    install/         scope, agents, store, target checks, links, path copies, replacement, destination, lockfile, install record, leftovers, unmanaged skills, adoption
```

`core/source/` and `core/install/` are siblings. Runtime imports point from `install/` to `source/` only. Source adapters may type-import installed skill data. Commands and UI combine the two.

## Listing

`core/source/listing.ts` holds what opening a source gives: the source, the discovery root, the revision, and every discovered skill. `openCoordinate` opens a typed coordinate for `add`. `openRevision` opens a recorded source at one revision, for the dependency report of `update`. `core/source/discover.ts` finds the skills, and the listing alone decides which are ambiguous or shadowed. It exports neither, so a caller asks the listing instead:

| question | answer |
| --- | --- |
| Which skills does `add` offer? | `offered` |
| Which skills do these typed names and paths select? | `select`, which returns the skills, or a `Refusal` |
| Which skills does a batch mention and not hold? | `missing`. A dependency with several skills is a name they share, and a person picks one |
| What does a person type to select this skill again? | `selector` on each skill |
| Which `nik add` commands add these skills? | `commands`, because a shadowed skill and each skill of a shared name need a command of their own |

- `select` follows the order in [commands.md](../commands.md#add). `openCoordinate` moves the discovery root to a skill that discovery skips, and `select` tries paths before names.
- Selecting a shadowed skill returns a listing with that skill alone and its path as the discovery root, which the lockfile records. The skill keeps the selector of the listing it came from, so a printed command selects it again.
- `sameNameRefusal` refuses two skills with one name. `add` checks it for typed names, `--all`, the picker, and picked dependencies, because the lockfile holds one entry per name.
- `ui/refusal.ts` prints a `Refusal` and exits `1`.

`core/skill/deps.ts` finds the mentions in skill files. It takes names, and paths where they are known, so `remove` and `disable` can use it without a listing.

## Gone skills

`core/source/namesakes.ts` looks for the namesakes of each gone skill while `computeVerdicts` classifies it. One finder serves a run, so all gone skills of a source share one discovery and its one fetch of `SKILL.md` files. It discovers the revision that `nik add` opens, because a namesake that `add` can't find has no command that works. `core/gone.ts` turns the verdict into commands, for the error on the screen and the update report. It drops a command that `parseCoordinate` would not read back to the same source.

## Diff of an update

`Source.changes` compares the files that `niksi` installed with the files it would install. A Git source reads both from the clone with `fetchFiles`, and a local source compares with the installed copy. Neither diffs the clone, so a file that `isSkillContent` leaves out never shows.

- `diffFiles` in `core/source/files-diff.ts` writes both sets into a temporary bare repository and runs `git diff` there. `Changes.patch` is what Git printed, for the pager.
- `readPatch` in `core/patch.ts` takes only the line numbers from that patch. It masks each whole file with `maskText` and picks the lines from the result, so a secret is never masked from a fragment. A line that it can't find in the files is masked.
- `maskText` and `maskPath` in `core/scan/redact.ts` mask a file and a file name. `redact` masks a short text, such as a finding's detail. All three use the same patterns.
- `statOf` in `core/patch-stat.ts` counts from the masked patch. Git's own `--stat` cuts long names, and so could cut a token to a part that no pattern matches.

Every cut runs on masked text.

## Clone cache

`core/source/clone-cache.ts` owns the folders under `~/.cache/niksi/repos`, and `cloneOrFetch` in `core/source/git.ts` fills them. Runs never wait for each other to clone or fetch:

- A clone is written into a work directory of its own (`<key>.new-*`), then renamed into place. A run that loses the rename deletes its own copy and fetches into the winner's clone.
- When a fetch into a clone fails, the new clone gets the next free name (`<key>.1`, `<key>.2`). The clone it replaces stays, because another run can still read it. The highest number is the current clone.
- Git exits `1` when another run moved a ref during the fetch. `fetchClone` then fetches again, and doesn't count the source as unreachable.
- `joinCache` runs once per process, before the first use of the cache. It sweeps, then holds a shared lock on `~/.cache/niksi/repos.lock` until the process ends. `core/source/file-lock.ts` takes the lock through `bun:sqlite`, and the system releases it when a process dies.
- `sweepClones` deletes only under the exclusive lock, so never while another run uses the cache. When it can't have the lock, it leaves the cleanup to a later run. Cargo guards the cleanup of its cache the same way.
- It deletes a work directory 2 weeks after it was made, and a replaced clone 2 weeks after its replacement was made. The age protects a run that holds no lock: `niksi` 0.5 and older, or a network drive without locks.

## Scan

`core/scan/skill-text.ts` reads the skill files for every scan rule. `readSkill` decides which files are read as text, and gives a `TextFile` for each one. A `TextFile` answers what a rule can ask about a file: its text and kind, its shell statements, prose sentences, fences, links, and hidden text, and how a place in it is judged. It works out each answer when a rule first asks, and keeps it until the scan ends. Two equal texts in one scan share their answers.

`core/scan/rules.ts` lists the rules and turns what they detect into findings. A rule takes a `TextFile` and never decodes, maps, or splits a text itself. Text found inside a file, such as hidden or pushed text, goes back through `plainText`, which reads it as a plain text file.

`core/scan/judged-finding.ts` turns what a rule saw into its finding. A `JudgedRule` reports sightings: where each match and its command start, the severity before judgement, and the text to quote. The module puts them in text order, asks whether a prohibition governs the command, lowers a match in a comment or in demoted prose, picks the strongest, words the detail, and builds the match list that `update` compares. `newFindings` words its findings through the same module. The other rules, such as `embedded-secret`, judge no prose and word their own findings.

In prose, `commandStarts` in `core/scan/command-start.ts` finds where the command around a match starts, for a rule that passes its command names.

A fence has two readings, and the scan needs both. `mapMarkdown` ends a fence at raw HTML, as a renderer does, so text after it isn't taken for code. `blockReadings` in `core/skill/text.ts` ignores raw HTML, because Claude Code runs a load-time block inside an HTML element. A line in the frontmatter can change how the body reads, so `blockReadings` reads the whole text and also the body alone, and a finding in either one counts.

## GitHub Action

The action is `action.yml` at the repository root. Its steps run the Bash scripts in `action/`, outside the Bun workspace:

- `setup.sh` downloads the `nik` binary, checks it against `checksums.txt`, and puts it on `PATH`. It takes the `version` input, else the version in `cli/package.json` at the action's ref.
- `install.sh`, `update.sh`, and `scan.sh` each run one action mode. They call `nik`, `git`, `gh`, `jq`, and `awk`, and never import from `cli/`. `fit-report.awk` shortens the report for the job summary and the pull request body. It finds the parts to leave out by the lines that the report writes itself. Scan mode uses the internal `nik __scan-source` command to scan skills in place and count findings.

`cli/src/commands/github-action.integration.test.ts` runs each mode script against `nik` from source, local Git repositories, and a stub `gh`. It doesn't test `setup.sh`, because tests don't use the network. On pull requests, the `action` job in `checks.yml` runs install mode end to end with the released binary and smoke-tests scan mode with the binary built from the pull request. The user-facing contract is in [ci.md](../ci.md).

## Write path

Every command that writes goes through `ui/flow.ts`, which exports `fetchSkillFiles`, `confirm`, `restoreSkill`, `reportRestoreError`, `land`, and `landAndClose`.

| command | uses |
| --- | --- |
| `add` | `fetchSkillFiles` through `ui/review.ts`, `confirm`, `land` |
| `adopt` | `land` |
| `update` | `land` |
| `remove` | `confirm`, `landAndClose` |
| `install` | `restoreSkill`, `reportRestoreError`, `land` |
| `disable` | `confirm`, `landAndClose` |
| `enable` | `restoreSkill`, `reportRestoreError`, `landAndClose` |
| `prune` | `confirm`, `landAndClose` |

`restoreSkill` restores one lockfile entry. It reads the destination from the recorded placement, takes the files from the store or the source, checks the integrity, and writes. For a local source it first compares the source directory with the recorded integrity, so a stored copy cannot hide a source that changed or no longer has the skill. `reportRestoreError` reports a failed restore with its remedy. `land` applies each item, reports failures, writes the supplied lockfile after the batch, and hides managed links from Git. A failed item does not stop the batch. `land` returns how many items landed and failed, and does not touch the process. `add`, `adopt`, `update`, and `install` record each result in the run report. `remove`, `disable`, `enable`, and `prune` have no report, so they call `landAndClose`, which runs `land`, prints the last line, and exits `1` after a failure. When a command supplies a lockfile, the written lockfile matches what is on disk. `add`, `remove`, `disable`, and `enable` always supply a lockfile. `update` supplies one only when a selected revision moved or a selected file update was approved. `install` supplies none because it restores the recorded state without changing it, so a failed restore leaves the recorded entry with no files on disk. `prune` supplies none because it deletes only unrecorded store entries and never changes a lockfile. `prune` also passes `quiet`, so only failures and the last line print.

`core/install/lockfile.ts` splits a lockfile into enabled and disabled entries. Commands that select a batch read that split. `list` shows every entry and reads the `disabled` flag per row.

`core/install/lockfile.ts` derives one `Placement` from each entry: link, agent copy, or path copy. A link placement carries the recorded agents, which are empty when the entry records none, as in a version 1 lockfile. For a link, `applySkill` records the union of the recorded agents and the agents linked on disk after the write. `disable` and `enable` fill in the agents of a link entry that records none through `recordLinkAgents`. `core/install/destination.ts` switches on that placement.

`core/install/lockfile.ts` reads lockfile versions 1 and 2, each with its own entry rules, and always writes version 2.

`core/install/destination.ts` gives commands the installed location, filesystem path, state, apply destination, and removal operation. Commands do not read `agents` or `copyPath` to decide placement.

`adopt` does not use `applySkill`. `core/install/unmanaged.ts` finds skill directories in agent skills directories that the lockfile does not record. `core/source/provenance.ts` reads where `gh skill` and `npx skills` say a skill came from, and `core/source/match.ts` compares the files with the past contents of that source from `Source.history`. `adoptSkill` in `core/install/adopt.ts` records an agent copy entry for the directories on disk. It writes a file only to replace the `SKILL.md` of a `gh skill` copy.

`core/install/install-record.ts` owns `installed.json`, the record of what niksi last wrote in this checkout. `applySkill` and `adoptSkill` record a skill, and `removeInstalledSkill` forgets it, so every command that writes keeps the record true. A failed record write never fails the skill: a stale record only costs a question.

- `editedSkills` in `destination.ts` counts a skill as edited when its files match neither the lockfile nor the record. `install`, `update`, `remove`, and `disable` use it before they discard files. `modifiedSkills` compares with the lockfile alone, for `list`.
- `removeLeftovers` in `leftovers.ts` removes what the lockfile dropped or disabled, for `install`. It runs after the restore question, so cancelling leaves everything in place, and before the restore.

The record is untrusted input, because a repository can commit one. It never names a path to delete: `placementDirs` works out each path from the skill name and the placement, with the checks of the lockfile. A directory goes only when its inode number is in the record, its files match the recorded integrity, and it holds nothing that integrity skips. A link goes only when it leads to the skill's own canonical copy. A symlinked `.niksi`, `.niksi/skills`, or `installed.json` counts as no record.

`core/install/apply.ts` refuses unmanaged targets and ensures that a store entry exists. It then applies the destination's placement.

Links use `core/install/link.ts`. Path copies use `core/install/path-copy.ts`. Both use the path probes and containment check in `core/install/target.ts`.

A path copy does not create a canonical copy or agent link. The store is a cache. Installed skills do not depend on it.

## Recovery boundary

Canonical copies, agent copies, and path copies are written by `replaceDir` in `core/install/replace.ts`. `link.ts` and `path-copy.ts` resolve the directory and refuse unmanaged or unsafe targets first.

`replaceDir` writes the new files into a work directory beside the target, so every rename stays on one filesystem. It then moves the old directory into the work directory and moves the new one into place.

- A failure while the files are written leaves the old directory untouched.
- A failure while the new directory is moved into place moves the old one back. If that also fails, the error names the work directory that holds the old files.
- A failed new install leaves no directory at the target.
- When the work directory cannot be removed after a replacement, the replacement still counts. `applySkill` returns the path, and `land` reports it as a warning. When a later placement of the same skill fails, `applySkill` throws a `PlacementError` that carries the paths, and `land` still reports them.

The guarantee covers one directory. `applySkill` records the new integrity only after every placement of the skill is written. When a later placement fails, earlier placements keep the new files and the lockfile entry keeps the old integrity. `land` continues with the next item and writes the lockfile. Links, the store, and the lockfile are not part of this guarantee. Neither are crash recovery and concurrent writers.

## Review gate

`add` reviews new skills through `reviewNewSkills` in `ui/review.ts`. It fetches the selected skills and passes them through the gate. It then offers the dependencies that the approved skills mention, and passes accepted dependencies through the gate, until nothing new is mentioned. It returns the approved skills and the names of declined and blocked skills. `add` keeps selection, destination policy, the write confirmation, and `land`.

Each mention is offered at most once per run. A skill that the current scope
records is never offered. An enabled skill in the other scope is skipped only
when `lackingAgents` finds a link or agent copy in every selected agent directory.
`add` passes its selected directories through `ReviewRequest`. `update` resolves
each skill's destination with `updateDestination`, so dependencies shared by
skills with different destinations are checked separately. Path copies do not
provide other-scope agent availability, and path-copy exports do not use it.
When the other scope satisfies a dependency, the report names that scope. An
unreadable lockfile in the other scope prints a warning, and the check ignores
that scope. A declined or blocked dependency does not remove its approved parent.
Dependencies are offered only in a terminal without `yes`. Otherwise they are
reported with the `nik add` command that adds them. A name that several skills
share is offered as one row per skill, and reported with one command per skill. When `discoveryCoordinate`
cannot build a coordinate for the discovery root, the report prints a warning
instead of the command.

Review questions and dependency offers go through a `Decisions` object from `ui/decisions.ts`. `clackDecisions` asks with Clack. Tests pass scripted decisions. Whether to ask, and what an answer means, stays in the gate and the review module.

New or changed files pass through `ui/gate.ts`. The gate takes a `ReviewOptions` object with `yes`, `dangerousSkipCriticalApproval`, and `denyWarn`. `add`, `adopt`, and `update` set `denyWarn` from the project policy, and the gate then treats a warn finding as critical. `reviewSkills` lists files, runs the scan, shows findings, and returns one review per skill, in the order it showed them: the caller's own item, the outcome (`approved`, `declined`, or `blocked`), the findings it asked about, and the findings unchanged since install. An approved review also holds the accepted rules to record. `update` gives each skill its lockfile entry and the files of its installed copy, with no files when the copy cannot be read. The gate takes the copy as the baseline only while it matches the entry's `integrity`, and otherwise every match is new. It compares with `newFindings` in `core/scan/new-findings.ts`, which scans both copies with `scanMatches` (every match of each rule, before redaction), asks only about new warn and critical matches, and returns the unchanged findings beside them. The gate does not touch the process. A `blocked` review, a finding that needs approval without a terminal or the dangerous flag, becomes a blocked outcome in the run report.

The run report gives the exit code of `add`, `adopt`, `update`, and `install`. `exitCodeOf` in `core/run-report.ts` works it out from the outcomes: `3` for a blocked skill, which includes a skill of `update` whose source the project policy doesn't allow, else `1` for a failed skill or kept edits, else `0`. A report file that `update --report` cannot write also counts as `1`. Only `ui/recap.ts` applies the code, with the last line. `confirmWrite` and `pickUpdates` take the report, so a prompt without a terminal exits `3` when the run already blocked a skill, and `2` otherwise.

With `--json`, `add` and `update` hand their run report to `ui/json-output.ts` as soon as they know the scope. `startJson` points `process.stdout.write` at stderr, so no printed line can reach stdout, and makes `isInteractive` false. `endJson` writes the object. The command calls it at the end of a run, and `exitWithError` calls it before it exits, so each exit after that point writes one object with the outcomes so far and the error. `confirmWrite` and `chooseUpdates` record the skills that wait for an answer before a prompt without a terminal ends the run. `core/run-json.ts` masks an error, and `ui/json-output.ts` escapes it.

`add` and `update` ask their write confirmation through `confirmWrite` in `ui/gate.ts`, not `confirm`. The gate questions and `confirmWrite` offer `Read files…`, or `Read the changes…` and `Read all files…` when a skill has a diff, which pass the reviewed skills to `ui/pager.ts`. The pager module builds the session text from pure helpers and pipes it to the pager.

`dangerousSkipCriticalApproval` skips critical approval after findings are printed. It leaves warn finding review controlled by `yes`, except under `denyWarn`, where warn findings gate as critical and the flag skips them too. Commands pass these options through every review path, including dependencies offered by `add`. The options apply only to the current invocation; placement and persistence code do not use the dangerous flag.

The `acceptedRules` of an approved review are the critical rules it asked about, whether a person approved them or the dangerous flag skipped approval, and the rules of unchanged critical findings that the entry had already accepted. `add`, `adopt`, and `update` record them without a change. `applySkill` writes them in the entry's `review` and keeps `review.external` when the integrity is unchanged. A write without `acceptedRules`, such as an extension to another agent or a moved revision, keeps the recorded `review` only when the integrity is unchanged.

- `add` checks the source against the project policy before it fetches, then reaches the gate for every new skill and for dependencies it offers to install.
- `adopt` refuses a `--source` that the project policy doesn't allow before it fetches, and leaves out a skill whose source found on disk the policy doesn't allow. It then reaches the gate for every skill it records, with the files the entry records.
- `update` leaves out a skill whose source the project policy doesn't allow before it checks upstream. It reaches the gate only when skill files changed. A moved revision with identical files skips it. Missing dependencies are reported, not installed.
- `install` never reaches the gate. Every lockfile entry records content that already passed it, and the integrity check proves the files still match.
- `enable` never reaches the gate. It restores a disabled entry through `restoreSkill`, the same path as `install`.
- `update --check` never reaches the gate. It computes the same verdicts as `update`, with the cooldown of `niksi.json` and ssh in batch mode, prints them, and installs or records nothing.
- `audit` never reaches the gate. It calls `runScanners` on the installed files, marks the critical findings that the entry's `review.acceptedRules` accepts with `markAccepted` when `integrityOf` the files equals the entry's `integrity`, and prints the findings with `logFindings`. In project scope, it marks each warn finding with `markDenyWarn` when the project policy sets `denyWarn`, and a marked finding exits `3`. It asks nothing and writes nothing.

An approval covers one source, path, integrity, and scope. Adding approved content to another agent does not reopen the gate.
