# niksi: install, review, and share agent skills

[![release](https://img.shields.io/github/v/release/osrim/niksi)](https://github.com/osrim/niksi/releases)
[![checks](https://github.com/osrim/niksi/actions/workflows/checks.yml/badge.svg)](https://github.com/osrim/niksi/actions/workflows/checks.yml)

`nik` lets you install skills from Git repositories and keeps them up to date. Each skill is stored once and symlinked into your favourite agents: Claude Code, Codex, Cursor, Gemini CLI, GitHub Copilot, OpenCode, Windsurf, Amp, Kiro, Cline, Qwen Code, and any agent that reads `.agents/skills`.

> Niksi is the Finnish word for "trick"

<img width="1200" height="820" alt="nik add mattpocock/skills tdd: pick the scope and agents, review the scan, add a dependency" src="https://github.com/user-attachments/assets/be850703-f8fc-4776-92da-11b95161c623" />

## What you get

- **Install only what you need:** `nik add owner/repo` lists the skills in a repository. Pick the ones you want and which agents can use them.
- **Choose a scope:** install skills in a specific project or globally.
- **See what you are installing:** before anything is written, `nik` scans every file, shows you what it found, and lets you read any file before you say yes.
- **Scan installed skills again:** `nik audit` runs the current rules over the skills on disk, offline. Run it after you upgrade niksi.
- **Keep skills up to date:** `nik update` fetches each source and shows you the diff. Approve it, or keep what you have.
- **Pin what should never change:** `nik add owner/repo@v1.2.0`. Everything else follows the latest stable tag, or the default branch.
- **Share skills with your team:** commit `niksi-lock.json`. It records the source, the commit, and a sha256 of the files. Your teammates get the exact files you reviewed by running `nik install`.
- **Pull in dependencies:** when a skill mentions another skill from the same source, `nik` offers to add it in the same run.
- **Use it in CI:** `nik install --yes` runs without a terminal and exits `0` only when every enabled skill is on disk with its recorded integrity. The [GitHub Action](docs/ci.md) restores skills, opens pull requests for skill updates, and scans skill repositories.
- **No account, no registry, no telemetry.**

## Install

The binary name for niksi is `nik`.

Try it without installing:

```sh
npx niksi add owner/repo
```

Install with npm:

```sh
npm install -g niksi
```

Or with Homebrew, on macOS or Linux:

```sh
brew install osrim/tap/niksi
```

Or download a binary from the [latest release](https://github.com/osrim/niksi/releases/latest) and put it on your `PATH`.

Homebrew installs shell completions for bash, zsh, and fish. For other installs, see [`nik completion`](docs/commands.md#completion).

### Requirements

- macOS or Linux. There is no Windows build yet.
- Git 2.30 or later on your `PATH`.

## Quick start

Add one skill from a repository:

```sh
nik add mattpocock/skills tdd
```

The skill mentions another skill in the same source, so `nik` offers to install that one as well. Both are now recorded in `niksi-lock.json`:

```console
$ nik list -g
◇  Installed skills (~/.config/niksi/niksi-lock.json)
│
│  mattpocock/skills
│    codebase-design  v1.2.3  universal, claude, kiro
│    tdd              v1.2.3  universal, claude, kiro
│
└  2 skills installed (global).
```

Later, check the source for changes. `nik` fetches, compares, and shows you the diff. Approve it or leave things as they are:

```sh
nik update
```

Working on a team? Install skills in your projects and commit `niksi-lock.json`. Your teammates get the same skills with one command:

```sh
nik install
```

`install` checks every file against the sha256 in the lockfile.

## Commands

| command                         | what it does                                                           |
| ------------------------------- | ---------------------------------------------------------------------- |
| `nik add <coordinate> [skills]` | Fetch a source, pick skills, review and scan them, write the lockfile. |
| `nik adopt [skills]`            | Record skills that `gh skill`, `npx skills`, or you put on disk.       |
| `nik install`                   | Match `niksi-lock.json`: restore, update, and remove skills.           |
| `nik update [skills]`           | Compare installed skills with upstream and review the diff.            |
| `nik update --check`            | Show which skills have upstream updates. `--json` for scripts.         |
| `nik remove [skills]`           | Remove installed skills and their lockfile entries.                    |
| `nik list`                      | Show installed skills. `--json` for scripts.                           |
| `nik audit`                     | Scan installed skills with the current rules.                          |
| `nik disable`, `nik enable`     | Disable and enable recorded skills. No new review.                     |
| `nik prune`                     | Delete unrecorded store entries.                                       |
| `nik completion <shell>`        | Print a completion script for bash, zsh, or fish.                      |
| `nik help [command]`            | Show help for `nik` or one command.                                    |

A coordinate is `owner/repo`, `owner/repo/path/to/skill`, `owner/repo@v1.2.0` to pin a ref, a forge URL, a Git URL, or a local directory. See [docs/commands.md](docs/commands.md) for more information.

## The scan

`add` and `update` scan each file before writing it. The rules catch downloaded code that runs, such as `curl` piped to a shell, decoded code that runs, shells wired to a remote host, disk wipes and recursive deletes, detached and silenced background processes, known exfiltration hosts, hooks in `SKILL.md` frontmatter, commands that run at load time, invisible Unicode and its escapes, hidden text, text pushed out of view, links whose text names another host, lookalike letters from other scripts, instructions fetched from a URL, reads of credential files such as `~/.ssh` and `~/.aws`, shipped tokens, private keys, and URL passwords, cron jobs and other persistence, package installs from a registry the skill picks, install scripts in bundled package manifests, requests to print a secret or hide an action, transfers of a full balance, text that is not UTF-8, and executables named as images or documents. Findings are `info`, `warn`, or `critical`. A critical finding stops the install until you approve it in a terminal. `nik audit` scans installed skills again with the current rules.

> [!IMPORTANT]
> `niksi` runs static checks. It does not run the skill, follow URLs, or understand intent. **A malicious skill can pass clean and a good one can have false positives.** Read more in [docs/security-scan.md](docs/security-scan.md). For what a finding means and what to check, see [docs/rules.md](docs/rules.md).

## What niksi does not do

- No registry, catalogue, or search.
- No skill authoring or evaluation.
- No sync of MCP servers, rules, or hooks.
- No telemetry.

## Compared with other installers

Checked against each tool's documentation on 2026-09-19. The lockfile, content integrity, and restore entries for `npx skills` were checked on 2026-12-25.

|                       | niksi                                     | `npx skills`                                                          | `gh skill`                               |
| --------------------- | ----------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------- |
| lockfile              | `niksi-lock.json` in the project          | `skills-lock.json` in the project                                     | none, provenance in SKILL.md frontmatter |
| content integrity     | sha256 of the files, checked on `install` | sha256 of the files, checked on `install`; tree SHA for global skills | tree SHA, for update detection           |
| pre-install scan      | local, offline, gates the write           | third-party web audits on skills.sh                                   | none                                     |
| restore from lockfile | `nik install`                             | `npx skills install`                                                  | none                                     |
| telemetry             | none                                      | on by default                                                         | none                                     |
| search                | none                                      | `find`                                                                | `search`                                 |

## Let your agent install skills

The niksi skill teaches your agent to install, update, and check skills with `nik`. Your agent shows you what the scan finds, and critical findings wait for you to approve them in your own terminal. Add the skill to a project:

```sh
nik add osrim/niksi niksi -p
```

The skill is in [`skills/niksi`](skills/niksi/SKILL.md). [`llms.txt`](llms.txt) gives agents links to every doc.

## Docs

- [Commands](docs/commands.md): every command, flag, and exit code, plus non-interactive use.
- [Configuration](docs/configuration.md): scope, agents, paths, environment variables, and the lockfile.
- [Lockfile format](docs/lockfile.md): every field of `niksi-lock.json`, how the integrity is computed, and how versions change.
- [Security scan](docs/security-scan.md): what the scan catches and what it cannot.
- [Scan rules](docs/rules.md): what each finding means, when it is normal, and what to check.
- [CI](docs/ci.md): the GitHub Action, its modes, and its exit codes.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Bug reports from Linux and from agents other than Claude Code help most right now.

## Reporting a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/osrim/niksi/security/advisories/new), not a public issue. Details in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
