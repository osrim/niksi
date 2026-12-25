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
  commands/          add, adopt, install, update, remove, list, audit, disable, enable, prune, completion, help, scan-source
  ui/                prompts and the frame, error messages, review, gate, decisions, pager, reports, help, status, destination choices, the first-add hint
  core/
    add-command.ts   the destination flags of a printed nik add command
    completion/      completion spec from the registered commands, bash, zsh, and fish scripts, skill names for the helper
    config.ts        remembered scope and agent choices, and the note that the first-add hint was shown
    gone.ts          the commands that remove a gone skill or switch to a namesake
    patch.ts         a Git patch by file, with secrets masked, for the review and the report
    patch-stat.ts    changed line counts by file, from the masked patch
    limit.ts         a cap on jobs that run at once
    paths.ts         XDG roots, project root, lockfile path
    policy.ts        lockfile entries and sources checked against the project policy
    project-config.ts niksi.json: project cooldown and project policy, read in project scope only
    command-line.ts  the typed words split into command, names, and flags before cac parses the flags
    suggest.ts       command and option typo suggestions
    update-check.ts  latest release version check
    update-report.ts Markdown report of an update run
    usage.ts         usage error type and its remedy, and the error for a source to type another way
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

`goneSkills` in `core/gone.ts` turns each gone verdict into what `update` says and prints, for the error on the screen, the recap, and the update report. A printed command must work, so it checks first:

- `core/source/namesakes.ts` looks for the namesakes at the revision that `nik add` opens. One finder serves a run, so all gone skills of a source share one discovery and its one fetch of `SKILL.md` files.
- `planRemoval` says whether `nik remove` deletes the installed files. `nik add` never replaces files that `remove` kept, so without that there is no command to switch. `update` never suggests `--purge`, because the files can be the only copy.
- It drops a `nik add` command that `parseCoordinate` would not read back to the same source.

## Diff of an update

`Source.changes` compares the files that `niksi` installed with the files it would install. A Git source reads both from the clone with `fetchFiles`, and a local source compares with the installed copy. Neither diffs the clone, so a file that `isSkillContent` leaves out never shows.

- `diffFiles` in `core/source/files-diff.ts` writes both sets into a temporary bare repository and runs `git diff` there. `Changes.patch` is what Git printed, for the pager.
- `readPatch` in `core/patch.ts` takes only the line numbers from that patch. It masks each whole file with `maskText` and picks the lines from the result, so a secret is never masked from a fragment. A line that it can't find in the files is masked.
- `maskText` and `maskPath` in `core/scan/redact.ts` mask a file and a file name. `redact` masks a short text, such as a finding's detail. All three use the same patterns. `maskText` never judges a single line of a key block: the length of the whole block decides. `masksChange` tells the review and the report that a mask is on a changed line.
- `statOf` in `core/patch-stat.ts` counts from the masked patch. Git's own `--stat` cuts long names, and so could cut a token to a part that no pattern matches.

Every cut runs on masked text.

## Clone cache

`core/source/clone-cache.ts` owns the folders under `~/.cache/niksi/repos`, and `cloneOrFetch` in `core/source/git.ts` fills them. Runs never wait for each other to clone or fetch:

- A clone is written into a work directory of its own (`<key>.new-*`), then renamed into place. A run that loses the rename deletes its own copy and fetches into the winner's clone.
- A clone starts without file contents. `Source.readSkills` reads the files of all the skills a command needs, also when they sit at different commits: `core/source/read-skills.ts` lists the files once per commit and gets the absent ones in one `git fetch`. The fetch names blobs and moves no ref, so several runs can fetch into one clone at once.
- `readSkills` gives each skill its files or its own error. After a failed fetch, such as for one missing file, it reads each skill alone, so only the broken skill fails. A path that Git refuses, or a file name that is not UTF-8, also fails only the skill that holds it, and that skill never installs.
- A source that can't be reached is asked once per run. `ensureClone` keeps a failed clone, and `git()` remembers a clone whose source is lost: it answers later fetches with the same failure, and stops Git from fetching on its own.
- `git()` in `core/source/git.ts` starts every Git process. It runs at most 8 at once, because each one takes several file descriptors, it fixes the language of Git's messages, because `niksi` reads them, and it makes Git take each path as a name, not as a pattern.
- Git exits `1` when it can't update a ref, as when another run moves it during the fetch. `fetchClone` then fetches again, 3 times in all.
- When a fetch into a clone fails, the run makes a new clone, which gets the next free name (`<key>.1`, `<key>.2`). The highest number is the current clone. When the failure was not about refs, the run first fetches into the old clone once more. If that works, the failure was a short one, and the run deletes its own copy.
- A run deletes only the work directory it made itself. The replaced clones and the work directories of killed runs stay, because another run can still use them.
- On a case-insensitive disk, branches that differ only in case share one ref file. When both move, Git refuses the fetch, and the source gets another clone.

## Scan

`core/scan/skill-text.ts` reads the skill files for every scan rule. `readSkill` decides which files are read as text, and gives a `TextFile` for each one. A `TextFile` answers what a rule can ask about a file: its text and kind, its shell statements, prose sentences, fences, links, and hidden text, and how a place in it is judged. It works out each answer when a rule first asks, and keeps it until the scan ends. Two equal texts in one scan share their answers.

`core/scan/rule-list.ts` holds each rule id with its confidence and its explanation: what the rule saw, and when that is normal and what to check. The screen, the report, and `audit --json` all read it from there. A rule whose patterns need different advice has `KINDS`, and gives each sighting the `explanation` that fits. A file still gives one finding, the strongest, which alone decides, counts, and is accepted. Its `kinds` are for display: `byExplanation` spreads them for the screen and the report, and `audit --json` leaves them out. When copies of a skill differ, `mergeCopies` gives one finding for each match, whatever the words around it, and keeps what the copies show as kinds.

A rule gives a `RawFinding`, whose text can hold a secret. `finish` in `core/scan/index.ts` is the only way from there to a `Finding`: it masks and cuts every text, and no output function takes a raw one. A rule cuts a text only through `excerpt`, which masks before it cuts. What tells two findings apart is a `key` beside the finding, never in it, with only the secrets of `redact` masked, so two webhooks with one mask stay two findings. `planted-secrets.test.ts` plants secrets in every fire case of every rule and looks for them in each output.

`core/scan/rules.ts` holds the scanners and turns what they detect into findings. A rule takes a `TextFile` and never decodes, maps, or splits a text itself. Text found inside a file, such as hidden or pushed text, goes back through `plainText`, which reads it as a plain text file.

`core/scan/judged-finding.ts` turns what a rule saw into its finding. A `JudgedRule` reports sightings: where each match and its command start, the severity before judgement, and the text to quote. The module puts them in text order, asks whether a prohibition governs the command, lowers a match in a comment or in demoted prose, picks the strongest, words the detail, and builds the match list that `update` compares. `newFindings` words its findings through the same module. A quote with a `length`, as `prompt-injection` and the pattern rules give, shows only the words around its match, and the finding says where the phrase is in its detail, so `ui/` can paint it. The place is worked out after secrets are masked. `phraseQuotes` in `core/scan/phrase-quotes.ts` takes these words from `maskedText`, the whole file with its secrets and webhook paths masked, because a label or a key header can be on another line. `core/scan/masked-place.ts` says where a match of the raw text is in the masked one. When that is not sure, nothing is marked. The other rules, such as `embedded-secret`, judge no prose and word their own findings.

In prose, `commandStarts` in `core/scan/command-start.ts` finds where the command around a match starts, for a rule that passes its command names. `holderStart` in `core/scan/held-match.ts` does it for a rule that matches a path, a host, a variable, or a flag: it returns the command's start only when it can prove that all of the text up to the match is one command.

A fence has two readings, and the scan needs both. `mapMarkdown` ends a fence at raw HTML, as a renderer does, so text after it isn't taken for code. `blockReadings` in `core/skill/text.ts` ignores raw HTML, because Claude Code runs a load-time block inside an HTML element. A line in the frontmatter can change how the body reads, so `blockReadings` reads the whole text and also the body alone, and a finding in either one counts.

## GitHub Action

The action is `action.yml` at the repository root. Its steps run the Bash scripts in `action/`, outside the Bun workspace:

- `setup.sh` downloads the `nik` binary, checks it against `checksums.txt`, and puts it on `PATH`. It takes the `version` input, else the version in `cli/package.json` at the action's ref.
- `install.sh`, `update.sh`, and `scan.sh` each run one action mode. They call `nik`, `git`, `gh`, `jq`, and `awk`, and never import from `cli/`. `fit-report.awk` shortens the report for the job summary and the pull request body. It finds the parts to leave out by the lines that the report writes itself. Scan mode uses the internal `nik __scan-source` command to scan skills in place and count findings.

`cli/src/commands/github-action.integration.test.ts` runs each mode script against `nik` from source, local Git repositories, and a stub `gh`. It doesn't test `setup.sh`, because tests don't use the network. On pull requests, the `action` job in `checks.yml` runs install mode end to end with the released binary and smoke-tests scan mode with the binary built from the pull request. The user-facing contract is in [ci.md](../ci.md).

## Write path

Every command that writes goes through `ui/flow.ts`, which exports `fetchSkillFiles`, `readBySource`, `fetchForRestore`, `confirm`, `restoreSkill`, `reportRestoreError`, `land`, and `landAndClose`.

| command | uses |
| --- | --- |
| `add` | `fetchSkillFiles` through `ui/review.ts`, `confirm`, `land` |
| `adopt` | `land` |
| `update` | `readBySource`, `land` |
| `remove` | `confirm`, `landAndClose` |
| `install` | `fetchForRestore`, `restoreSkill`, `reportRestoreError`, `land` |
| `disable` | `confirm`, `landAndClose` |
| `enable` | `fetchForRestore`, `restoreSkill`, `reportRestoreError`, `landAndClose` |
| `prune` | `confirm`, `landAndClose` |

`fetchForRestore` runs before the first `restoreSkill`. It reads every entry that the store does not hold through `readBySource`, with one request per source, and returns the files or the error of each skill. `restoreSkill` uses that result, so it asks the source for nothing a second time.

`restoreSkill` restores one lockfile entry. It reads the destination from the recorded placement, takes the files from the store or the source, checks the integrity, and writes. For a local source it first compares the source directory with the recorded integrity, so a stored copy cannot hide a source that changed or no longer has the skill. `reportRestoreError` reports a failed restore with its remedy. `land` applies each item, reports failures, writes the supplied lockfile after the batch, and hides managed links from Git. A failed item does not stop the batch. `land` returns how many items landed and failed, and does not touch the process. `add`, `adopt`, `update`, and `install` record each result in the run report. `remove`, `disable`, `enable`, and `prune` have no report, so they call `landAndClose`, which runs `land`, prints the last line, and exits `1` after a failure. When a command supplies a lockfile, the written lockfile matches what is on disk. `add`, `remove`, `disable`, and `enable` always supply a lockfile. `update` supplies one only when a selected revision moved or a selected file update was approved. `install` supplies none because it restores the recorded state without changing it, so a failed restore leaves the recorded entry with no files on disk. `prune` supplies none because it deletes only unrecorded store entries and never changes a lockfile. `prune` also passes `quiet`, so only failures and the last line print.

`core/install/lockfile.ts` splits a lockfile into enabled and disabled entries. Commands that select a batch read that split. `list` shows every entry and reads the `disabled` flag per row.

`core/install/lockfile.ts` derives one `Placement` from each entry: link, agent copy, or path copy. A link placement carries the recorded agents, which are empty when the entry records none, as in a version 1 lockfile. For a link, `applySkill` records the union of the recorded agents and the agents linked on disk after the write. `disable` and `enable` fill in the agents of a link entry that records none through `recordLinkAgents`. `core/install/destination.ts` switches on that placement.

`core/install/lockfile.ts` reads lockfile versions 1 and 2, each with its own entry rules, and always writes version 2.

`core/install/destination.ts` gives commands the installed location, filesystem path, state, apply destination, and removal operation. Commands do not read `agents` or `copyPath` to decide placement.

`core/install/removal-plan.ts` decides for `remove`, `disable`, and the cleanup of `install` what happens to each selected skill, for the whole run, before anything is deleted. `planRemoval` first surveys every skill of both lockfiles, and every untracked skill folder in the agents' directories:

- what deleting it takes away: its folders, and the links to them
- what it needs while it stays: its folders, and the way to every file it links to, including each link on that way
- what its local source needs, in the same sense

A folder goes only when nothing that must survive is in it, is equal to it, or leads into it. What must survive: the files of each skill that stays, and the local source of every skill, because that source is the reason why a copy may go. A skill that is its own source is the simplest case of this rule. A folder that stays can hold back the next one, so the plan repeats until nothing changes, and the order of the names has no effect. A purge releases only the skills it names. Paths compare by device and inode number, so two spellings of one folder match on a disk that ignores case. A link up to a directory around the skill, such as the project, protects nothing else in it. `node_modules` and `.git` are not read. `remove` calls the plan again after the last answer, since an answer can make a skill stay.

A write replaces a whole folder, so `applySkill` asks `losersOf` in the same module which other skills would lose a file to the new version, and refuses the write when there is one. It uses the same survey. The folder of a skill or of its source must stay exactly as it is. A file that a skill only links to may change, but not go. The survey runs only when the folder holds a file that the new version does not have, or a nested `SKILL.md`.

`adopt` does not use `applySkill`. `core/install/unmanaged.ts` finds skill directories in agent skills directories that the lockfile does not record. `core/source/provenance.ts` reads where `gh skill` and `npx skills` say a skill came from, and `core/source/match.ts` compares the files with the past contents of that source from `Source.history`. `adoptSkill` in `core/install/adopt.ts` records an agent copy entry for the directories on disk. It writes a file only to replace the `SKILL.md` of a `gh skill` copy.

`core/install/install-record.ts` owns `installed/<skill>.json`, the record of what niksi last wrote in this checkout. `applySkill` and `adoptSkill` record a skill, and `removeInstalledSkill` forgets it, or `retireProofs` when `remove` keeps the files, so every command that writes keeps the record true. Each skill has its own file, so parallel runs need no lock.

The record holds one proof for each directory and link that niksi wrote: its real path, its inode number and birth time, and the integrity of a directory. `replaceDir` and `linkSkill` return the identity of what they made. A place keeps its proof until niksi writes it again. A link that already works is left as it is and gets no proof.

A new proof that can't be written never fails the skill, because it only costs a question. An old proof that can't be deleted does: `endProofs` runs before the lockfile entry of an adopted skill, or of a skill that is its own source, and throws when the record stays. `retireProofs` does the same before `remove` drops the entry of a skill whose files it keeps, and also throws for a record that a symlink hides or that it can't read, because a later run could. Those files are the only copy.

`directoryState` answers whether niksi wrote exactly the directory at one path, and whether it is unchanged. `wroteLink` answers whether niksi made a link. Both look at what is on disk now, never at what the record says it is. They are the only answers that let niksi replace or remove something without a question:

- `editedSkills` in `destination.ts` counts a skill as edited when a directory differs from the lockfile and is not `unchanged`. `install`, `update`, `remove`, and `disable` use it before they discard files. `modifiedSkills` compares with the lockfile alone, for `list`.
- `install` sets `keepEdits` on the destination of each skill it did not ask about. `replaceDir` then checks the old directory again after it moved it aside, and puts it back when it changed.
- `removeLeftovers` in `leftovers.ts` cleans up what the lockfile dropped or disabled, for `install`. It runs after the restore question, so cancelling leaves everything in place, and before the restore.

`removeLeftovers` removes two kinds of thing: a canonical copy, and the links that niksi made to it. It keeps the whole skill and says why when there is a copy, when the record or a disabled lockfile entry says it is one (`--path .niksi/skills` puts a copy in the canonical directory), an edit, or a link without a proof. What passes these checks goes through `planRemoval` as one batch, which can only keep more. The skills that the first checks keep count as skills that stay. The entry is gone by then, so the record holds the local source. It counts only after the proof, because a repository can commit a record. `linksInto` finds the links in the skills directories of both scopes, also through another link. The canonical copy moves aside first and is checked there. Then each link goes, after its own check. A mismatch or an error puts the canonical copy back, so the links that are left still work. The record goes last. A later run that finds a moved item (`.<skill>.niksi-*/old`) names it and touches nothing.

The device number is not part of a proof, because it changes with the order in which disks mount. Git leaves it out of its index check for a similar reason (`USE_STDEV` in `statinfo.c`). Without a birth time there is no proof.

The record is untrusted input, because a repository can commit one. It never names a path to delete: each path comes from the skill name, and the recorded path is only compared with it. A symlinked `.niksi`, `.niksi/skills`, `.niksi/installed`, or record file counts as no record. A file in an unknown format is never written or deleted. Neither is a record of the other scope, because `NIKSI_HOME` can make both scopes use one folder.

`refuseForeignLinks` in `apply.ts` refuses to replace a broken link into niksi's folder that niksi did not make. `refuseUntrackedCanonical` refuses to replace a canonical copy that no lockfile entry tracks (`managed` on the link destination), unless it has the same integrity or is `unchanged`. `replaceDir` checks the old directory again after it moved it aside.

`core/install/apply.ts` refuses unmanaged targets and ensures that a store entry exists. It then applies the destination's placement.

Links use `core/install/link.ts`. Path copies use `core/install/path-copy.ts`. Both use the path probes and containment check in `core/install/target.ts`.

A path copy does not create a canonical copy or agent link. The store is a cache. Installed skills do not depend on it.

## Recovery boundary

Canonical copies, agent copies, and path copies are written by `replaceDir` in `core/install/replace.ts`. `link.ts` and `path-copy.ts` resolve the directory and refuse unmanaged or unsafe targets first.

`replaceDir` writes the new files into a work directory beside the target, so every rename stays on one filesystem. It then moves the old directory into the work directory and moves the new one into place.

- A failure while the files are written leaves the old directory untouched.
- A failure while the new directory is moved into place moves the old one back. If that also fails, the error names the work directory that holds the old files.
- A failed new install leaves no directory at the target.
- niksi never puts the old directory or link back over something that took its place meanwhile. `putBack` uses calls that fail when the path exists, and the error names the work directory instead.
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

`add` and `update` ask their write confirmation through `confirmWrite` in `ui/gate.ts`, not `confirm`. The gate questions and `confirmWrite` offer `Read files…`, or `Read the changes…` and `Read all files…` when a skill has a diff, which pass the reviewed skills to `ui/pager.ts`. The pager module builds the session text from pure helpers and pipes it to the pager.

`dangerousSkipCriticalApproval` skips critical approval after findings are printed. It leaves warn finding review controlled by `yes`, except under `denyWarn`, where warn findings gate as critical and the flag skips them too. Commands pass these options through every review path, including dependencies offered by `add`. The options apply only to the current invocation; placement and persistence code do not use the dangerous flag.

The `acceptedRules` of an approved review are the critical rules it asked about, whether a person approved them or the dangerous flag skipped approval, and the rules of unchanged critical findings that the entry had already accepted. `add`, `adopt`, and `update` record them without a change. `applySkill` writes them in the entry's `review` and keeps `review.external` when the integrity is unchanged. A write without `acceptedRules`, such as an extension to another agent or a moved revision, keeps the recorded `review` only when the integrity is unchanged.

- `add` checks the source against the project policy before it fetches, then reaches the gate for every new skill and for dependencies it offers to install.
- `adopt` refuses a `--source` that the project policy doesn't allow before it fetches, and leaves out a skill whose source found on disk the policy doesn't allow. It then reaches the gate for every skill it records, with the files the entry records.
- `update` leaves out a skill whose source the project policy doesn't allow before it checks upstream. It reaches the gate only when skill files changed. A moved revision with identical files skips it. Missing dependencies are reported, not installed.
- `install` never reaches the gate. Every lockfile entry records content that already passed it, and the integrity check proves the files still match.
- `enable` never reaches the gate. It restores a disabled entry through `restoreSkill`, the same path as `install`.
- `add --list` never reaches the gate. It checks the source against the project policy, opens the listing with ssh in batch mode, and prints what `offered` holds. It reads no lockfile, and installs or records nothing.
- `update --check` never reaches the gate. It computes the same verdicts as `update`, with the cooldown of `niksi.json` and ssh in batch mode, prints them, and installs or records nothing.
- `audit` never reaches the gate. It calls `runScanners` on the installed files, marks the critical findings that the entry's `review.acceptedRules` accepts with `markAccepted` when `integrityOf` the files equals the entry's `integrity`, and prints the findings with `logFindings`. In project scope, it marks each warn finding with `markDenyWarn` when the project policy sets `denyWarn`, and a marked finding exits `3`. It asks nothing and writes nothing.

An approval covers one source, path, integrity, and scope. Adding approved content to another agent does not reopen the gate.
