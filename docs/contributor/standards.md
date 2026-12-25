# Code standards

For contributors. Every change under `cli/` must pass the required checks below. Module boundaries are in [architecture.md](architecture.md).

## TypeScript

Keep strict mode and its current checks. Do not use `any` or weaken compiler options. Narrow `unknown`, keep type imports explicit, and include `.ts` in import paths. Target Bun and modern ECMAScript.

## Lint and format

Oxlint enforces correctness, suspicious-code, function-style, and async rules. Exported and local functions use arrow syntax. Source adapter classes may use methods. Oxfmt owns formatting.

Do not disable a rule unless the exception is required and explained in place.

## Functions and modules

- Keep functions at 100 lines or fewer, with at most five positional parameters.
- Split files by responsibility. Use kebab-case filenames.
- Use `index.ts` only for a real module, never as a barrel.
- Command files export only `run` and `help`. Keep help copy beside its command.
- Remove code your change makes unused.

## Comments

Always prefer self-documented code over comments. Comment only when the code cannot explain a constraint or a reason. Do not add file summaries, restated types, control-flow narration, typed JSDoc, or history notes. Remove stale comments you touch.

## Tests

Unit tests (`bun run test:unit`) import one `core/` or `ui/` module into the Bun process. Each such module has a sibling `<module>.test.ts`, except `test-*.ts` helpers. Commands have no unit tests. Spawn a process only when the process boundary is under test, as `test-color.ts` does.

Integration tests (`bun run test:integration`) spawn the CLI from `commands/<topic>.integration.test.ts`, one file per user flow. Use `cliRunner` for pipes and `terminalRunner` for a PTY from `test-cli.ts`. Both isolate the home, config, and data directories and turn color off. Answer a prompt when its text appears, never after a sleep. Sources are temporary directories and Git repositories, never the network.

`bun run test` runs both.

- Add unit tests for changed `core/` and `ui/` behavior. Network modules require tests.
- Add an integration case for a changed command flow, flag, or non-interactive error.
- Every exit code in [commands.md](../commands.md#exit-codes) except `130` has an integration case.
- Integration tests assert the exit code, files on disk, the lockfile, and the `list --json` shape. Match stderr only for exit `2`, or to check that a warning goes to stderr as [terminal-style.md](terminal-style.md#streams) requires.
- Assert against literals, worked examples, fixtures, or documented contracts. Do not copy implementation logic into assertions.
- Use temporary directories. Restore environment changes with `test-env.ts`. Capture output and fake a terminal with `test-output.ts`.
- A timing test compares a hostile input against a same-size input that takes the linear path, with `slowdown` from `test-timing.ts`, or allows several times its usual CI time. A CI runner can take 3 times as long as a laptop, so a tight fixed number of milliseconds fails there.
- Cover branches and failure paths. Do not chase a coverage number.
- On a laptop, keep `bun run test:unit` under 45 seconds and `bun run test:integration` under 2 minutes, so a CI runner at 3 times as long stays inside the 10-minute job timeout in `checks.yml`. Share one temporary directory and fixture repository per file.

## Required checks

Run from `cli/`:

```sh
bun run typecheck
bun run lint
bun run fmt:check
bun run test
```

CI runs the same checks. PR titles use a conventional commit type and a lowercase subject.

## Scan rules

The local scan may gain rules and widen existing ones. Every new or widened rule under `cli/src/core/scan/` meets this bar:

- It runs offline and is deterministic.
- It adds no runtime dependency.
- A rule that reads text takes a `TextFile` ([Scan](architecture.md#scan)), and never decodes, maps, or splits a text itself. When it needs a new view of the text, add it to `core/scan/skill-text.ts`. Its unit test passes a path and a text through `readText`.
- A text rule reads media bytes that decode as text, and skips symlink targets. To change either one, pass a `Reach` to `textRule`.
- A rule that reads raw bytes, such as `misleading-extension`, takes each `SkillFile` from `files`.
- A rule that judges prose is a `JudgedRule` ([Scan](architecture.md#scan)), and never lowers a severity, picks the strongest match, or words a finding itself. For each match it reports:
  - `index`, where the match starts, and `severity`, before a prohibition, a comment, or demoted prose lowers it
  - `command`, where the command starts that a prohibition would govern, such as `sudo` in "never run sudo dd …". `undefined` skips the prohibition check: when the rule ignores prohibitions, because the negation is the signal, or when the match spans several clauses, so no single command holds it.
  - `quote`, the text to show and the offset `at` of the match in it, so a long line still shows the match. With a `length`, the finding shows only the words around the match, with the match in bold. `phraseQuotes` makes such a quote.
- A rule that words its own detail and cuts a text does it with `worded` and `excerpt`, never with `slice`.
  - `compared`, when `update` compares another text than the quote
- A `JudgedRule` states whether a match in a comment drops one level (`comments`), and whether a line counts once or every match counts (`counts`). Add it to the table in `judged-finding.test.ts`.
- It has an explanation in `core/scan/rule-list.ts`: `help` says what the rule saw, and `hint` says when that is normal and what to check, as in "Normal in a cleanup step. Check which files it changes." Both hold for every pattern and every fixture of the rule, the `info` ones included. When one text cannot, the rule gets `KINDS`. They never state what a pattern cannot know, such as that a command runs. Severities stay in [security-scan.md](../security-scan.md). The hint fits one row of 80 columns. [rules.md](../rules.md) has a heading with the rule id and the same hint. `rule-list.test.ts` checks the form and the page.
- It ships with at least one fire case and one silent case in `cli/src/core/scan/fixtures/<rule>.ts`.
- `critical` needs strong evidence: code runs, data leaves the machine, content is hidden, or a documented combination of signals.
- A rule that reads prose starts at `warn`. It reaches `critical` only through a documented combination, hidden content, or the frontmatter `description`.
- A command in Markdown is code, not prose, and may reach `critical` like the same line in a script. A command is a code span or code block, a statement that starts with a command or follows a pipe, or a command name followed by an operand that looks like a path. A sentence that only names a command, such as "the mkfs command formats a disk", stays prose.
- An unfamiliar host alone is never a finding.
- Scan time grows linearly with the input, even on input written to stall the scan. A regex has no unbounded repetition that can backtrack across a long line, a loop matches each run of text once and never rescans it from every offset, and an input-sized array is never spread into a call's arguments.
- A rule may port a technique from another scanner, but copies rule text or data only under a license that allows it. Write niksi's own regex for a technique from a Semgrep rule.

A silent case states the highest severity it may produce. A case marked `known` pins a wrong result at today's severity. The change that fixes it updates the case and removes the mark. Probes that no rule catches yet go in `fixtures/unclaimed.ts`. The rule that catches a probe moves it into that rule's own fixture file.

No rule may report `critical` on the benign corpus in `cli/testdata/benign-skills/`.

A pattern rule may list `keywords`: literal strings that every match contains, ignoring case. A file without any keyword skips the rule, so a keyword list must never change a finding. The fixture test checks this on every fixture and the benign corpus.

A pattern rule whose severity depends on the text around a match is a `Judge` in `rules.ts`. It works in steps: read the file in the first, the line in the second, and only the match in the last, which runs once per match.

The fixture test repeats the first fire case of each rule and fails when the scan time grows faster than the input. Put a case first that matches again each time it repeats, or list the rule in `MATCH_ONCE`.

External audit services are an extra gate input, never a replacement for these rules.

## Supply chain

- Bun is pinned by `.bun-version`.
- Commit `bun.lock` and use frozen installs in CI.
- Pin GitHub Actions to full commit SHAs.
- Start workflows with `permissions: {}` and grant only what a job needs.
- Review `trustedDependencies` as executable third-party code.
- Add a dependency only when Bun, Node, and the current packages cannot cover the need.

## Repository hygiene

Do not commit `.DS_Store`, `cli/dist/`, or machine-local skill links. The project uses the MIT license.
