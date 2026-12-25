# Glossary

`niksi` installs Agent Skills from Git repositories and local directories. It scans each new skill and pins its content.

Use these terms in code, docs, and output.

## Sources

| term | meaning | avoid |
| --- | --- | --- |
| coordinate | User input in the form `owner/repo[/path/to/skill][@ref]` for GitHub, a Git URL, or a local path. | spec, locator, target |
| forge URL | Web URL of a repository page, such as `https://github.com/o/r/tree/main/skills`. | browser URL, web link |
| discovery root | Directory within a source that limits the search for skills. | subtree, base directory |
| source | Git repository or local directory that holds a skill. | repo, substrate |
| source kind | `git` or `local`. | type |
| source id | String the lockfile stores in `source`: an `https://`, `ssh://`, or `file://` URL, a `user@host:path` address, or `local:` followed by a path. | repo, url |
| revision | Resolved source state and its track. Git sources include a commit. | version, ref, pin |
| track | `auto` follows the latest stable tag or the head of the default branch; [Tag or branch](docs/commands.md#tag-or-branch) says which. `pin` stays at the typed ref. | mode, tracking, strategy |
| commit | Full Git commit: 40 hex characters, or 64 in a SHA-256 repository. | ref, hash, SHA |
| short id | First 8 hex characters of a commit, or of the integrity when there is no commit. | short hash, abbreviated commit |
| label | Human form of a revision: the pinned ref, else the tag, else the short id. | display name, version string |
| integrity | `niksi`'s sha256 of installed skill files. | hash, checksum, digest |
| ref | Tag, branch, or commit typed after `@`. | revision, reference |
| pinned | Installed with an explicit ref. It updates only when named. | locked, frozen |
| upstream | Revision an installed skill would move to. | target, remote, head |
| cooldown | Number of days an upstream revision that changes a skill's files must age before `update` takes it without being named. The age is the Git committer date of the upstream commit. A moved skill has no cooldown. | quarantine, release delay |
| waiting | Outdated skill whose upstream revision is younger than the cooldown. `update` keeps it at its recorded revision unless you name or pick it. | held, delayed, cooling |
| verdict | `update`'s classification of one installed skill: up to date, outdated, moved, pinned, rewritten, gone, or unreachable. | status, state |
| up to date | Installed files match upstream and the revision did not move. | current, fresh, synced |
| ahead | Number of new commits on the skill path between the installed and upstream commits. | behind, distance |
| unreachable | The source cannot be cloned or fetched. | offline, failed, error |
| outdated | Upstream skill files differ from installed files. | stale, behind |
| moved | Upstream revision changed but the skill files did not. | retagged, shifted |
| rewritten | A pinned symbolic ref now resolves to a different commit. | retagged |
| gone | The source no longer has the skill at its recorded path. | missing, deleted |
| namesake | Skill in the same source with the name of a gone skill, at another path. `update` suggests it and never switches to it. | replacement, moved skill |
| modified | Installed files differ from the locked integrity: someone edited them, or the lockfile moved. | dirty, drift, tampered |
| edited | Modified, and at least one directory has no proof that niksi wrote it as it is now. Only edited files need a question before they are replaced. | changed by hand, customized |
| restored | Modified files replaced with locked content. | reset, repaired, reverted |

## Skills

| term | meaning | avoid |
| --- | --- | --- |
| skill | Directory with `SKILL.md` at its root. | package, plugin, module |
| discovered skill | Skill found before installation. | remote skill, candidate |
| listing | What opening a source at one revision gives: its discovery root and every discovered skill. | catalog, index |
| selector | Name or path that a person types after a coordinate to select one skill of the listing: the name, or the path below the discovery root when the name does not select that skill. | identifier, key |
| ambiguous | Two discovered skills in one source share a name, and neither is shadowed. Each is selected by its path. | duplicate, conflict |
| shadowed | A discovered skill in `plugins/<plugin>/skills/` whose name a skill in `skills/` already has. `add` lists only the `skills/` one; the shadowed one is selected by its path alone. | hidden, duplicate |
| dependency | Another skill needed from the same source. | requirement, peer |
| mention | One use of another skill's name, or one relative Markdown link to its `SKILL.md` or directory, in a skill file. | reference, link, citation |
| batch | The skills one command run processes. One failure does not stop the batch. | set, group, queue |

## Installation

| term | meaning | avoid |
| --- | --- | --- |
| scope | `global` for one machine or `project` for one project root. | workspace, environment, context |
| project root | Nearest parent with `niksi-lock.json`, a skills directory's root (`.agents`, `.claude`, `.opencode`, `.kiro`, `.cline`, `.qwen`), or `.git`. | workspace root, repo root, cwd |
| lockfile entry | One skill's record in `niksi-lock.json`. | row, record |
| install record | `installed/<skill>.json` beside the canonical copies: the revision niksi last wrote for one skill in one scope of this checkout, with a proof for each directory and link. Not the lockfile, and never committed. | state file, manifest, receipt |
| proof | What the install record holds for one directory or link that niksi wrote: its path, inode number, and creation time, and the integrity of a directory. An adopted skill, a skill that is its own source, and a link niksi found working have none. | evidence, ownership, claim |
| leftover | Skill in the install record that the lockfile dropped or disabled since. `install` removes a linked one when niksi made all of it, nobody edited it, and nothing else uses it. A copy always stays, with a note. | orphan, stale skill |
| store | Download cache in `~/.local/share/niksi/store`. Installed skills do not depend on it. | cache, vault |
| store entry | Cached directory in the store holding one skill at one integrity. Never a link target. | package dir, cache entry, snapshot |
| materialize | Write skill files into a store entry and check the integrity. | download, cache, populate |
| unrecorded entry | Store content that no lockfile `niksi` can see records: an entry, a temporary directory from an interrupted download, or any other file. | stale entry, orphan, garbage |
| prune | Delete every unrecorded entry from the store. | clean, gc, purge, clear cache |
| canonical copy | Real skill directory in the scope's `skills` directory (`.niksi/skills` or `~/.local/share/niksi/skills`) that links point to. One per scope. `niksi` owns it while a link entry names it. | master copy, primary |
| link | Relative symlink from an agent's skills directory to the canonical copy. The lockfile entry records the agents. | shortcut, alias, pointer |
| copy | Real skill directory that `add --copy` writes: an agent copy or a path copy. | clone, download |
| agent copy | Copy in an agent's skills directory. The lockfile entry records the agents. | agent-dir copy |
| path copy | Copy below a destination root. The lockfile entry records `copyPath`. | custom copy, export |
| placement | `link`, `agent copy`, or `path copy`: how a lockfile entry reaches disk. Each entry has exactly one. | kind, form |
| mode | `link` or `copy`: whether an installed skill is a symlink or real directory. | form, verb, kind |
| destination root | Project-relative directory recorded in `copyPath` for path copies. Each skill is a named child. | output directory, target directory |
| managed | Link that points into the canonical copy, or copy that the matching lockfile entry names. | owned, tracked |
| unmanaged | Existing link or directory at a destination that is not managed. `niksi` refuses to replace or delete it. | foreign, stray, existing |
| recorded | Present in the lockfile, whether or not a link or copy exists. | listed, locked |
| installed | Recorded in the lockfile and present as a link or copy. | added, present, tracked |
| missing | Recorded, but no link or copy is present at its recorded location. | not linked, not installed, absent |
| disabled | Recorded, and absent from disk on purpose. `install` and `update` skip it until `enable` restores it. | off, paused, muted, inactive |
| state | What `list --json` reports for one lockfile entry: installed, modified, missing, or disabled. Distinct from `update`'s verdict. | status, presence |
| enable | Restore a disabled skill from the lockfile with no new review. | re-enable, turn on, reinstall |
| held | Installed skill that the `add` picker shows but does not offer. | taken |
| extend | Add an installed skill to more agents without a new review. | relink, widen |
| adopt | Record an unmanaged skill directory in an agent's skills directory as a lockfile entry, after a review. The files stay where they are. | import, take over, claim |
| destination | Where `niksi` writes a skill: its scope, placement, and agents or destination root. | target |
| location | Where an installed skill already is. It includes its placement and the agents or path-copy presence found on disk. | presence |
| land | Apply a batch, write the lockfile, and hide links from Git. | commit, finalize, flush |
| collision | Same skill name in the other scope's skills directory or in an ancestor directory. | conflict, duplicate, clash |
| overlap | One detected agent reads two or more chosen skills directories, and at least one of them can be dropped. Cursor reads `.claude/skills` and `.agents/skills`. | clash, double load |
| exclude block | `niksi`'s section of `.git/info/exclude` that hides project links. | ignore block |
| remembered choice | Scope and agents kept in `config.json` and preselected next time. | saved choice, preference, default |

## Security

| term | meaning | avoid |
| --- | --- | --- |
| scan | Local pass that returns findings. | check, lint |
| audit | Command that scans installed skills again with the current rules. It writes nothing. | rescan, recheck |
| rule | Named check the scan runs. Every finding cites one rule. | check, pattern, detector |
| sighting | One place where a rule saw a match, with the severity before a prohibition, a comment, or demoted prose lowers it. A rule reports sightings, and the scan turns them into a finding. | raw match, hit |
| explanation | What a rule saw, and when that is normal and what to check. Every finding shows it, and links to the rule in docs/rules.md. | description, help text |
| finding | Scan result with `info`, `warn`, or `critical` severity. | issue, violation, alert |
| confidence | How sure a finding is: `high`, `medium`, or `low`. A `critical` finding with `low` confidence gates as `warn`. | certainty, likelihood |
| critical finding | Result that needs human approval unless the invocation skips critical approval. | error, failure |
| warn finding | Result that pauses for review unless `-y` is set. When the project policy sets `denyWarn`, it needs approval like a critical finding. | warning, minor finding |
| new finding | In `update`, a warn or critical match that the installed copy did not have: no match of the same rule, in the same file, with the same matched text. Only new findings ask. The others fold into a count of findings unchanged since install. | changed finding, delta |
| review | One skill's pass through the gate: scan, findings, notable files (in `update`, the revision range and the changed lines, or the diff stat of a long change), and at most one question. A skill with no warn or critical finding takes one line. The question can offer `Read files…`, or in `update` `Read the changes…` and `Read all files…`, which open a pager. Reading is not a question. | verify, validate |
| notable file | File the review lists for a flagged skill: a script, an executable, a binary, an archive, or a symlink that no warn or critical finding names. Other text files, such as Markdown, JSON, YAML, or SVG, are left out. `--verbose` lists every file. | important file, key file |
| gate | UI that shows findings and asks for approval. It reviews the worst skill last. | prompt, confirmation, checkpoint |
| plan | The lines directly above the write confirmation of `add`, `adopt`, and `update`: how many skills go where, the skills with warn or critical findings, the skills not written with the reason, and in `add` the age of a revision inside the cooldown. Its height does not grow with the number of clean skills. | summary, preview |
| approval | Human approval for one source, path, integrity, and scope. | trust, waiver, allowlist entry |
| accepted | Critical finding whose rule id the lockfile entry records in `review.acceptedRules`, because `add` or `update` approved it for that integrity. `audit` reports it, and it does not change the exit code. | ignored, waived, suppressed |
| declined | The user answered no at the gate. The skill is skipped. | rejected, refused |
| blocked | Critical findings, or warn findings under `denyWarn`, with no terminal to approve them and no flag to skip approval. In `update`, also a skill whose source the project policy doesn't allow. The skill is skipped and the command exits `3`. | refused, rejected |
| kept your edits | Outcome of an edited skill that `install` did not restore, because the user answered no or there was no terminal to ask. The edits stay on disk, and the command exits `1`. | skipped, preserved |
| skipped | Skill the command did not write: declined, blocked, edited and kept, or failed. Output names the reason, never a bare `skipped`. | ignored, omitted |
| run report | Each skill's outcome in one batch, with its findings: landed (added, adopted, updated, or installed), declined, waiting, kept your edits, failed, or blocked. It gives the exit code of the run. For `update`, it also holds the skills the run left alone, and `update --report` renders from it. | summary, result set |
| recap | The last lines of a batch command, rendered from the run report: the skills that need attention under one heading per outcome, the skills that landed as names (as counts in `install`), and one line of counts that agrees with the exit code. | summary, footer, outro |
| project configuration | Committed `niksi.json` at the project root: the project's cooldown and project policy. Only project scope reads it. Code abbreviates it to project config. | project settings, workspace config |
| project policy | `policy` in the project configuration: the Git sources that the project's skills may come from, and whether a warn finding needs approval (`denyWarn`). `add` refuses a source it doesn't allow before fetching, `adopt` skips a skill from one, and `update` blocks a skill from one. `install` and `enable` write nothing while an entry they would restore breaks it, and `audit` exits `3` on a warn finding under `denyWarn`. Local sources always pass. | allowlist, rules |

## Agents

| term | meaning | avoid |
| --- | --- | --- |
| agent | Tool that loads skills. | harness, client, host, editor |
| universal | `.agents` skills directory. Read by Codex, Cursor, Gemini CLI, GitHub Copilot, Windsurf, Amp, Antigravity, Factory Droid, Roo Code, Zed, Junie, Kilo Code, Warp, Augment Code, Trae, and OpenCode. | other, generic, fallback |
| detected | Agent whose config directory, project directory, or binary exists on this machine. | installed, found, present |
| cover | Smallest set of skills directories that every detected agent reads in a scope. | default set, minimal set |
| skills directory | Directory from which an agent loads skills. | skills dir, agent directory, target dir, install dir |

## niksi releases

| term | meaning | avoid |
| --- | --- | --- |
| version | `niksi`'s semver number. | revision, build |
| release | Tagged commit and GitHub release with the binaries for one version. Every version goes to the `niksi-alpha` Homebrew formula. Stable versions also go to npm and the `niksi` formula. | publish, ship, cut |
| update notice | Two stderr lines after a successful run that name a newer release and how to get it. Fed by a release check that runs once a day, or on the next run after a failed request or an unwritten cache. | update prompt, upgrade nag, version warning |

## CI

| term | meaning | avoid |
| --- | --- | --- |
| action | The `osrim/niksi` GitHub Action. It installs `nik` and runs one action mode. | plugin, step |
| action mode | `install`, `update`, or `scan`: what the action runs. Distinct from the `link` or `copy` mode of an installed skill. | command, task |
