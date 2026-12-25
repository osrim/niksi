# Terminal style

For contributors. Rules for what `niksi` prints and asks. User-facing behavior of prompts, flags, and exit codes is in [commands.md](../commands.md).

## Streams

Human output goes to stdout inside a Clack frame. Runtime warnings, errors, and the update notice go to stderr. The review stays on stdout: the security findings, the `declined` or `blocked` line of a skill the gate stopped, the collision warnings and the cooldown line of `add`, and the recap. So do the notes that `audit` prints after its findings: the `policy.denyWarn` note and the advice to read the flagged files. The `audit` warning that a modified skill gets no accepted critical finding is a runtime warning, so it goes to stderr. `list --json`, `audit --json`, and `update --check --json` write only JSON to stdout.

A command checks its flags, `niksi-lock.json`, and `niksi.json` before it opens the frame. An error found then is one plain block on stderr and stdout stays empty: the first line says what happened and why, the next says what to do. A usage error ends with `` See `nik <command> --help`. ``, and an unknown option first suggests the nearest option of that command. A `niksi.json` error links to the configuration docs instead. A note from those checks, such as `Home directory. Using global scope.`, prints once the frame opens. An error after the frame opens goes to stderr, and the frame closes on stdout with `Stopped.`, so stdout never holds an open frame.

```text
Unknown option `--chek`
Did you mean `--check`? See `nik update --help`.
```

When one command does what the user meant, the error ends with that command on a line of its own, indented by two spaces, with the names and flags of the run. Throw a `RetypeError` for it. The entry point adds the command:

```text
tdd looks like a skill name. Name its repository too:
  nik add owner/repo tdd -p
```

The internal `__scan-source` command writes JSON counts to stdout and discovery warnings and findings to stderr. The GitHub Action puts stderr in the job log.

## Prompts

Every prompt has a flag replacement, and the replacements do not overlap:

- `--all` selects skills. It never confirms a write.
- `--yes` accepts ordinary confirmations and defaults. It never approves a critical finding, or a warn finding when the project policy sets `denyWarn`.
- `--purge` deletes the only copy of a skill in `remove`. `--yes` alone keeps it.
- `--dangerous-skip-critical-approval` skips critical approval for the current invocation. It keeps findings visible and does not accept warn findings or confirm a write. Under `denyWarn`, it skips the approval of warn findings too, since they gate as critical.
- In `add`, `adopt`, and `update`, a critical finding needs a terminal unless `--dangerous-skip-critical-approval` is provided. Without either, the skill is skipped with exit `3`. Under `denyWarn`, a warn finding gets the same critical question and the same exit.
- An ordinary prompt with no terminal and no replacement flag exits `2` with a message that names the flag, except in `install`. When the run already blocked a skill, it exits `3` instead. `add` first prints the skills it offers on stdout, in the rows of `add --list`, so the reader can choose. Those rows cut a description only in a terminal.

Without a terminal, `install` keeps edited skills and installs the other entries, because restoring silently would destroy edits. A skill that nobody edited needs no question, so `install` updates it, or removes a linked one, with and without a terminal.

Each skill gets at most one review question. There is no typed confirmation.

Worst last: within any list, the worst item comes last. `add` and `adopt` review clean skills first, then each skill with warn findings, then each skill with critical findings. Each question sits directly under its skill's block, with no other skill between them. Dependencies picked from the offer follow the same order. Then one plan sits directly above the one write confirmation:

```text
8 skills to .claude/skills and .agents/skills
2 with warn findings: delta, golf
1 not added: india (declined)
Add 8 skills?
```

The plan names the destination, the skills that carry warn or critical findings, and the skills left out with the reason. Its height does not grow with the number of clean skills. `adopt` says `3 skills to record in niksi-lock.json`, `not adopted`, and `Adopt 3 skills?`. With `--yes` there is no confirmation and no plan.

Facts sit directly above the question they inform. `add` asks about a local source outside the project right after the scope, before the agent picker. A collision warning prints directly above the plan, and the age of a revision inside the cooldown is the plan's last line. With `--yes`, both print in the same place without the plan.

The questions of `add` and `adopt` say what each option does:

| Finding | Question | Options |
| --- | --- | --- |
| critical | `india has 1 critical finding. Install it?` | `Skip india` (default), `Install anyway`, `Read files…` |
| warn | `Install delta with 2 warn findings?` | `Yes` (default), `No`, `Read files…` |

`adopt` says `Record it?`, `Record anyway`, and `Record delta with…`. A critical question that also covers warn findings counts both: `india has 1 critical and 2 warn findings. Install it?` Under `denyWarn`, a warn finding gets the critical question. `update` asks `india has 1 new critical finding. Update it?` with `Keep the installed version` (default) and `Update anyway`, and `Update delta with 2 new warn findings?` with `Yes` (default) and `No`. In `update`, `Read the changes…` and `Read all files…` stand in for `Read files…`. Its plan says `7 skills to update (project)` and `not updated`, and its confirmation `Update 7 skills?`.

The write confirmation is a select with `Yes` (default), `No`, and `Read files…`. A reading option opens the pager and then asks the same question again, so reading adds no question. The hint of `Read files…` and `Read all files…` is `the scan only matches known patterns. Press q to return`, and the hint of `Read the changes…` is `press q to return`. The pager opens on the alternate screen, so after `q` the question sits under its findings and the paged text leaves nothing in the scrollback. A question with nothing to read stays a yes/no confirm. The session contents are in [security-scan.md](../security-scan.md#reading-files).

In a picker, a letter never changes the selection, and the last line lists the keys that do. The searchable picker marks the current row with `❯` and a selected row with a filled box, so both read without color. A picker counts the rows it hides. When the terminal is too short, the searchable picker leaves out the blank lines, then the keys, then the count, then the end of an error, and always shows the search and the current row. Space never changes a row that is not on the screen. When an empty answer has no meaning, Enter keeps the picker open and says what to do. The keys are in [commands.md](../commands.md#pickers).

Cancel exits `130` with `Cancelled.` Completed writes remain completed.

## Review layout

The review of `add`, `adopt`, and `update` is short by default, and `--verbose` restores every line. A skill with no warn or critical finding is one `name: result` line. A flagged skill is one block: findings first, then the `info` line, the frontmatter values, the notable files that no finding names, and the count of files left out. No file shows twice. A list that leaves items out says how many and how to list them, as in `and 58 more files (list them with --verbose)`. Equal `binary`, `archive`, or `executable` warn findings of a directory fold into one line, as in `54 binary files in data/ (list them with --verbose)`. Any difference in severity, detail, or mark keeps a finding on its own line, and a critical finding or a program never folds. Output without a `--verbose` flag, such as the pager and `__scan-source`, never folds. Findings that share a rule and an explanation share one heading, `<rule>: <what it saw>`. Below them, one line says when that is normal and what to check, and a dim `Learn more:` line links to the rule in [rules.md](../rules.md) at the running version. The frame never breaks that link: a terminal narrower than the link wraps it. Summarize repeated `info` findings as counts, such as `9 links to 2 hosts: github.com, docs.acme.dev`, and name every host. A line that names hosts wraps inside the gutter. In `update`, a changed skill shows its revision range and its changed lines in place of the frontmatter values and the files. A removed line is red and starts with `- `, an added line is green and starts with `+ `. A change of more than 10 lines, or of more than 4,000 characters, shows its diff stat and one dim line that says how to read the diff. Secrets in changed lines and file names are masked as in findings. Each space at the end of a changed line shows as `·`, because two of them break a line in Markdown. When `********` is on a changed line, one more line says that it hides changed text and where to read it. Skills that moved without file changes fold into one line. The forms are in [security-scan.md](../security-scan.md#review).

## Defaults

Announce a default when the user did not choose it:

```text
Using project scope. Use -g for global.
Linking to claude.
```

`--path` selects project scope and a destination root. It prints no scope or agent default.

`install` and `enable` select agents only when the entries they restore include a link entry without recorded agents. When every link entry records agents, or there are only copies, they print no agent default. With `--agent`, they print `Ignoring --agent. Every skill to restore records its destination.` on stderr. When there is nothing to restore, they print no notice.

## Result lines

Use `name: result` for one skill. Name the skill once. Put a remedy on the next line when there is one. Never print a stack trace.

```text
grilling: enabled @ v1.2.0
grilling: removed from custom-directory/grilling
my-notes: no longer tracked, files kept in .claude/skills/my-notes
grilling: source no longer has skills/grilling.
Run nik remove grilling -p to remove it.
grilling: v2.0.0 available, 1 day old, waits for cooldown
```

A failed skill does not stop the batch. The command continues, writes state that matches disk, and exits `1`.

## Recap

`add`, `adopt`, `install`, and `update` print no result line per skill. Each ends with a recap, rendered from the run report, that names every skill that is not a plain success:

```text
Blocked (1)
  india: 1 critical finding, curl-pipe-shell at scripts/setup.sh:3
    Run in a terminal: nik add acme/multi india -p
Added with findings (2)
  delta: 2 warn findings, allowed-tools
  golf: 1 warn finding, destructive
Added @ v1.3.2: alpha, bravo, charlie, delta, echo, foxtrot, golf, hotel
└  Added 8 of 9 skills (project). 1 blocked. Commit niksi-lock.json.
```

- Headings, in this order when present: `Declined`, `Waiting`, `Kept your edits`, `Failed`, `Blocked`, then `Added with findings`, `Adopted with findings`, or `Updated with findings`. A heading with no skill does not print.
- A listed skill shows its worst finding: the count at its worst severity, the rule, and the file and line. A failed skill shows the first line of its error, which also goes to stderr.
- A blocked skill shows `Run in a terminal:` and a command with the run's scope flag. For `add`, the command has the coordinate, the skill, and the run's `--agent`, `--copy`, and `--path` flags. For `adopt`, it has the skill and the run's `--source`. For `update`, it has the skill.
- In `update`, a skill whose source the project policy refuses shows under `Blocked` with its reason and the remedy: `Remove it with nik remove <skill> -p, or allow its source in niksi.json.` A requested skill that no longer is in its source, has no reachable upstream, or has a rewritten pinned ref shows under `Failed`. For a skill that its source no longer has, the line names the paths of the skills with the same name, and the commands are in the error on stderr.
- A skill the user named that `adopt` skipped shows under `Failed` with the reason: `drift: copies differ`, or `pdf: links to <target>`.
- A waiting skill shows its upstream label and age, as in `tdd: v2.0.0 available, 1 day old, waits for cooldown`.
- Plain successes fold into one line of names per revision, wrapped to the terminal width. A local source has no revision label, so its line is `Added: <names>`. `update` names the revision range, as in `Updated v1.0.0 → v1.1.0: <names>`, and puts skills that moved without file changes on their own line: `Updated v1.0.0 → v1.1.0, no file changes: <names>`.
- `install` folds its successes into one line of counts instead: `13 skills in place: 2 written, 11 already present`. A skill is already present when it was on disk with its recorded content before the run. A run where no skill landed prints no counts line. Below the counts, one indented line per revision range names the skills that moved, as in `  v1.0.0 → v1.1.0: changelog, test-plan`.
- After the counts, `install` names the skills that the lockfile dropped or disabled, as information: `Removed 1 skill that niksi-lock.json no longer has: code-review`, or `Removed 1 skill that niksi-lock.json disables: code-review`. A skill it left in place is `Kept 1 copied skill that niksi-lock.json no longer has: code-review`, `Kept 1 edited skill that…`, or `Kept 1 skill that…`, with the reason and the paths on the next line. The reasons are in `KEPT_LEFTOVER` in `ui/recap.ts`. None of these counts in the last line. One it could not remove is listed under `Failed`.
- A skill whose restore `install` did not do is listed under `Kept your edits` as `alpha: modified since install`, with no remedy, since the user chose to keep the edits.
- The first `add` on a machine prints one information line directly above the last line: `Try it: type /code-review in Claude Code, or ask for it by name.` The agent is one that reads the skill: one named by `--agent`, else a detected one, else the one the skills directory belongs to. `sigil` in `core/install/agents.ts` holds what a person types before the name, and only for agents whose docs say so. Without it, or when the frontmatter hides the skill from the person, the line is `Try it: ask your agent to use code-review.` A skill that the agent may not start on its own drops `, or ask for it by name`.

The last line is `<Verb> N of M skills (<scope>). <other outcomes, worst last>. Commit niksi-lock.json.`, where the verb is `Added`, `Adopted`, `Installed`, or `Updated`. `of M` appears only when a skill was left out. The other outcomes are counts such as `1 declined, 2 kept your edits, 1 failed, 1 blocked`. When `update` cannot write its `--report` file, `Could not write the report.` follows the counts, or the message of a run that did nothing. The commit hint appears only when the project lockfile changed. Skills that `update` did not try to write (up to date, pinned, disabled, or not selected) are not counted. When no skill landed, the last line starts with `Nothing added.` (or `Nothing adopted.`, `Nothing installed.`, `Nothing updated.`) instead, for example `Nothing added. 1 declined.`

`remove`, `disable`, and `enable` print a result line per skill and no recap. Their last line has the same form with their own verb, a `failed` count, and in `remove` a `declined` count, as in `Removed 1 of 2 skills (project). 1 failed. Commit niksi-lock.json.`

The exclude line reports what this run changed in the exclude block, as in `Hid 2 new links from Git (.git/info/exclude).` or `Stopped hiding 1 removed link from Git (.git/info/exclude).` A link that is still on disk is a `kept link`, as in `Stopped hiding 1 kept link from Git (.git/info/exclude).` It does not print when the block stayed the same.

A run that does nothing ends with one message for its cause:

| Cause | Last line |
| --- | --- |
| The picker of `update`, `remove`, `disable`, or `enable` was left empty | `Nothing selected.` |
| The picker had nothing to offer | `Nothing to add\|adopt\|copy\|disable\|enable\|install\|prune\|update.` |
| The user answered No at the confirmation | `Nothing added\|adopted\|disabled\|pruned\|removed\|updated.`, under the recap when the run already left out a skill, as in `Nothing added. 1 declined.` |
| Every selected skill was declined, blocked, waiting, or failed | `Nothing added.`, `Nothing adopted.`, or `Nothing updated.` under the recap |
| Every skill the user named is current | `alpha is up to date.` |

`Nothing selected.` never ends a run that exits `3`: when `update` refused a source before its picker, an empty picker ends with `Nothing updated.` When the project policy refuses an entry, `install` and `enable` end with `Nothing installed.` or `Nothing enabled.` and a remedy line. `install` without a lockfile names the path it looked for and a remedy line, then `Nothing to install.` With `--frozen-lockfile`, it names the path, then `Nothing installed.` and a remedy line. When it refuses the source, `add` ends with `Nothing added.`, and `adopt` with `Nothing adopted.` for a `--source`, each with a remedy line. `update` lists a skill whose source the policy refuses under `Blocked`, and `adopt` lists one whose source it found on disk under `Failed`. Both continue with the other skills.

## Color

| style | meaning |
| --- | --- |
| cyan | skill name |
| bold | heading, or the phrase that a finding matched |
| dim | secondary text or missing state |
| green | success |
| orange | a warn finding, or something the user must act on |
| red | failure or critical finding |
| blue | information |

Each mark has one meaning:

| mark | meaning |
| --- | --- |
| red `■` | a critical finding, or a failure |
| orange `▲` | a warn finding, or something the user must act on |
| blue `●` | information: a default, the cooldown, a mention, a hint |
| green `◆` | success |

Severity never depends on colour alone: the marks are different glyphs, and the text says `critical` or `warn`. Log information with `logInfo` on stderr or `log.info` on stdout. Use `logWarn` or `reviewWarn` only for a warn finding or a step the user must take. A failed spinner prints `■`. No line warns on every run.

Paint through `ui/style.ts` only. It resolves `NO_COLOR`, `FORCE_COLOR`, `TERM=dumb`, and non-TTY output, and strips escape codes that Clack emits when color is off. 
## Text from outside

A skill, a source, a lockfile, and Git can put control characters in the text they supply. `ui/style.ts` makes that text safe, so a caller never escapes. Every function that prints, paints, or asks takes a `Printable`: a plain string, which it escapes, or a `SafeText`, which it prints as it is. Only `ui/style.ts` makes a `SafeText`, so forgotten text shows as `^[` and never reaches the terminal raw.

Say what each value is:

| value | write |
| --- | --- |
| a name, a path, a label, or another single value | put it in a `` safe`…` `` template. Tabs and newlines show as `^I` and `^J`, so it stays on one row |
| a skill name | `skillName(name)` |
| text that may span lines, such as an error message or a finding detail | `block(text)`. Tabs and newlines stay |
| a list | `joinText(items)` |

```ts
logError(safe`${skillName(name)}: ${block(error.message)}`);
```

Build a message that holds painted text with `` safe`…` `` or `joinText`. An untagged template drops the color. Measure with `widthOf`, `pad`, and `truncate`, which count the text as it shows.

Ask through `askConfirm`, `askSelect`, and `askMultiselect` in `ui/prompt.ts`. `askMultiselect` opens the searchable picker of `ui/search-picker.ts`, and takes whole descriptions as hints, since the picker cuts them to the width. Pass what tells two equal labels apart, such as a path, as `detail`, never inside the label: only a label counts as a name in the search. Lint refuses a direct Clack call, and `escapeControl`, `escapeLine`, and `recolored` outside the output modules. Text for another reader keeps its own escaping: the pager session, the Markdown report, `--json`, and the completion helper.

## Width

Print inside the frame through `log` in `ui/log.ts`, never `p.log` directly. In a terminal, it wraps each line inside the `│` gutter and indents continuation lines by two spaces. Spinners from `ui/prompt.ts` wrap their final line the same way. The closing line from `outro` wraps too, with its continuation lines indented under its text and no `│`, since the frame has ended. Piped output keeps whole lines, so a log reader can still match them.

Help prints outside the frame and wraps at spaces to the terminal width. A long option text continues under its own column. When that column is narrower than 24 characters, every text of the table goes on the line below its label. A wrapped example ends its line with `\`, so it pastes as one command. The page of `nik` is written by hand in `ui/help.ts` and fits 80 by 24. A new command goes on it, or in the list of omissions in `help.integration.test.ts`.

## Tables and spinners

Tables have no borders. Group rows by source and indent skill rows by two spaces. Measure rendered width with `Bun.stringWidth`.

One spinner covers one wait. Its final line states the result. During a download, its label counts the files, such as `Fetching 38 skills from … (120 of 245 files)`. Only the animated spinner shows the count: piped output, a CI terminal, and a screen reader never get it. Spinners do not nest. Start one through `ui/prompt.ts`, never Clack directly: when stdout is not a terminal, it prints only the final line, with no cursor codes.

## Lockfile errors

A lockfile error is `file: name: message`, then a line with the next step. `file` is shortened with `~`. `name` is the skill name of the lockfile entry. An invalid skill name is JSON-quoted so an empty or slash-containing name stays visible. The message names the field, the bad value, and what was expected. File-level errors have no name.

```text
~/project/niksi-lock.json: grilling: unknown track "latest", expected auto or pin
Fix the entry by hand, or delete it and add the skill again.
```

```text
niksi-lock.json: grilling: missing integrity
niksi-lock.json: "": invalid skill name
niksi-lock.json: unsupported lockfile version 9
```

An entry error ends with `Fix the entry by hand, or delete it and add the skill again.` A file-level error ends with `Fix the file by hand, or restore it from version control.`
