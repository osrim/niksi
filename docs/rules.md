# Scan rules

What each finding means, when it is normal, and what to check. `nik` links here from every finding.

A finding is a reason to look, not proof that a skill is harmful. Open the file at the line that `nik` shows, or choose `Read files…`. If the skill does not need what the line does, do not install it.

The exact patterns, severities, and exceptions are in [security-scan.md](security-scan.md).

## agent-config

The skill holds a file that sets up an agent, such as `plugin.json`, `.mcp.json`, or `hooks.json`. An agent that loads the file can start servers or run commands.

Normal in a repository that is also a plugin. Check what it turns on.

Look closer when the skill does not say that it sets anything up, or the file starts a program you do not know.

What matches: [Files](security-scan.md#files).

## allowed-tools

The skill lists tools that the agent may use without asking you, for as long as the skill is active.

Normal for the few tools a skill needs. Check what each one can do.

Look closer when the list has `Bash` without a limit. That lets the skill run any command, so it is a critical finding.

What matches: [`SKILL.md` frontmatter](security-scan.md#skillmd-frontmatter).

## archive

The skill holds an archive, such as a `.zip` or a `.tar.gz`. The scan reads the common formats and reports what it finds in them under the rule that matched.

Normal for templates and sample data. Check what is inside.

Look closer when the format is `.7z`, `.rar`, `.bz2`, or `.xz`. The scan does not open those.

What matches: [Files](security-scan.md#files).

## archive-contents

The scan could not read all of an archive. It was encrypted, damaged, nested too deep, or over a size or time limit. The detail says which.

Normal for a large or encrypted archive. Check inside it yourself.

Look closer when the archive needs a password that the skill gives to the agent.

What matches: [Archive members](security-scan.md#archive-members).

## base64-exec

A command decodes text and runs the result. You cannot read what runs, and that is the usual reason to write it this way.

Normal only in security examples. Check what the decoded code does.

Look closer when a plain command would do the same job.

What matches: [Text patterns](security-scan.md#text-patterns).

## binary

The skill holds a file that is not text, so nobody can review it by reading. A text file with NUL bytes is a critical finding, because an editor can show it differently from what the agent reads.

Normal for images and fonts. Check where any other binary came from.

Look closer when the file is a program or a library, or the skill never mentions it.

What matches: [Files](security-scan.md#files).

## claude-settings

The skill names the settings file of Claude Code, or its list of allowed permissions. A change there stays after the skill is done.

Normal in a skill that sets up your agent. Check what it changes.

Look closer when the skill adds a permission or a hook that its own task does not need.

What matches: [Text patterns](security-scan.md#text-patterns).

## confusable-host

A word mixes Latin letters with letters of another script that look the same, such as a Cyrillic `а`. In an address, that can lead to another site than the one you read.

Normal for a math symbol in code. Check each letter of an address.

Look closer when the word is part of a URL. Type the address yourself and compare.

What matches: [Lookalike letters](security-scan.md#lookalike-letters).

## context-fork

The skill runs in a subagent with its own context. You see its result, and less of what it does on the way.

Normal for long research. Check what the subagent may do.

Look closer when the skill also allows tools for itself, or changes files.

What matches: [`SKILL.md` frontmatter](security-scan.md#skillmd-frontmatter).

## credential-disclosure

A sentence asks you for a secret, or tells the agent to put one in a reply, a log, or a URL. Text that an agent prints can end up in files and on other machines.

Normal when a setup step needs an API key. Check where the key goes.

Look closer when the agent has to print the secret. A tool can read it from the environment instead.

What matches: [Credential disclosure](security-scan.md#credential-disclosure).

## credential-paths

The skill names a place that holds keys or passwords, such as `~/.ssh` or `~/.aws`.

Normal in a skill for SSH or a cloud tool. Check what reads the file.

Look closer when a command copies, prints, or sends the file.

What matches: [Credentials](security-scan.md#credentials).

## curl-pipe-shell

A command downloads code and runs it. The code is not part of the skill, so the scan did not read it, and it can change after your review.

Normal in the install step of a tool. Check that you trust the host.

Look closer when the address is a bare IP, a link shortener, or a host that does not belong to the tool.

What matches: [Text patterns](security-scan.md#text-patterns).

## dependency-source

An install uses another package source than the default one, takes a package from a URL, or turns off the check that the server is who it says.

Normal with a private registry. Check that you trust the source.

Look closer when the address starts with `http://`, or you do not know the host.

What matches: [Dependency sources](security-scan.md#dependency-sources).

## destructive

A command deletes many files, rewrites a disk or Git history, or gives more access to a file than it had.

Normal in a cleanup step. Check which files or permissions it changes.

Look closer when the path is a variable that can be empty, your home directory, or a system directory.

What matches: [Text patterns](security-scan.md#text-patterns).

## disallowed-tools

The skill takes a tool away from the agent while it is active.

Normal in a skill with a narrow job. Check that you can do without it.

Look closer when the tool is one that you use to follow or stop the agent.

What matches: [`SKILL.md` frontmatter](security-scan.md#skillmd-frontmatter).

## embedded-secret

The skill holds a token or a private key. A real one gives access to an account, and anyone who has the skill has the key.

Normal only for a key made for tests. Check that it opens nothing real.

Look closer when the file also calls the network. The skill may send your data to the account of that key.

What matches: [Embedded secrets](security-scan.md#embedded-secrets).

## env-secrets

The skill reads a key or token from your environment or from a `.env` file.

Normal in a script that calls an API. Check where it sends the value.

Look closer when the same file sends data to a host that has nothing to do with the key.

What matches: [Text patterns](security-scan.md#text-patterns).

## escaped-invisible

The code holds a character that shows nothing on screen, written as an escape such as `\u200B`. A script can print hidden text for the agent this way.

Normal in code that handles Unicode. Check what the characters spell.

Look closer when several of them spell words. The detail shows the words when the scan can read them.

What matches: [Escaped invisible characters](security-scan.md#escaped-invisible-characters).

## executable

The skill holds a file that can run as a program. The scan reads a script, and it cannot read a compiled program.

Normal for a script or a small tool. Check where it came from.

Look closer when the file is a compiled program without its source, or the skill never mentions it.

What matches: [Files](security-scan.md#files).

## exfil-domain

The skill names a host that is often used to collect stolen data, such as `webhook.site`, a tunnel, or a chat webhook. The same hosts have honest uses.

Normal in a chat or webhook integration. Check what data it sends.

Look closer when the command sends a file, your environment, or a token.

What matches: [Text patterns](security-scan.md#text-patterns).

## external-url

The skill links to another host. This is a list for you to look through, not a warning.

Normal in most skills. Check for a host that you do not know.

Look closer when a host looks like a known one with a small difference.

What matches: [URLs](security-scan.md#urls).

## frontmatter

The settings at the top of `SKILL.md` are not valid YAML, so the scan could not check which tools and hooks they ask for. An agent may still read them.

Normal after a typo. Check the top of the file for tools and hooks.

Look closer when the broken part names `allowed-tools` or `hooks`.

What matches: [`SKILL.md` frontmatter](security-scan.md#skillmd-frontmatter).

## frontmatter-inventory

A Markdown file other than `SKILL.md` has settings at its top. An agent does not use them there.

Normal in docs and templates. Check it if you turn the file into a skill.

Look closer when the skill tells the agent to copy the file to a place where agents look for skills.

What matches: [`SKILL.md` frontmatter](security-scan.md#skillmd-frontmatter).

## hidden-html

The Markdown holds text that a rendered page does not show, such as an HTML comment. The agent still reads it.

Normal for a note to other authors. Check what the hidden text says.

Look closer when the text gives the agent an instruction.

What matches: [Hidden text](security-scan.md#hidden-text).

## hooks

The skill runs a command on its own at set moments, for example before each tool call. The agent does not choose to run it, and nobody asks you.

Normal in a skill that formats your files. Check each command it runs.

Look closer when the command downloads something or sends data out.

What matches: [`SKILL.md` frontmatter](security-scan.md#skillmd-frontmatter).

## install-hook

A package in the skill runs a script when someone installs it. The script runs before anyone uses the package.

Normal in a package with a build step. Check what the script runs.

Look closer when the script downloads something, or runs code from a string.

What matches: [Install hooks](security-scan.md#install-hooks).

## invalid-encoding

The file is not valid UTF-8. The scan and the agent can read such a file differently, so you may review other text than the agent gets.

Normal in old or exported files. Check that the text reads correctly.

Look closer when the file is `SKILL.md` or a script.

What matches: [Files](security-scan.md#files).

## invisible-unicode

The text holds characters that show nothing on screen. They can hide words from you that the agent reads.

Normal in text pasted from a web page. Check the line for hidden words.

Look closer when the detail shows words that you do not see in the file.

What matches: [Invisible characters](security-scan.md#invisible-characters).

## link-mismatch

The text of a link names one host, and the link opens another.

Normal for a link that moved. Check the host that it really opens.

Look closer when the link opens a script.

What matches: [Link mismatch](security-scan.md#link-mismatch).

## load-time-exec

The skill runs a command as soon as it loads, before the agent reads a word of it. Nobody asks you first.

Normal for reading facts such as the Git status. Check the command.

Look closer when the command changes files or uses the network.

What matches: [Load-time execution](security-scan.md#load-time-execution).

## misleading-extension

The content of the file is not what its name says, such as a program named `logo.png`.

Normal for a renamed image. Check that the file is not a program.

Look closer when the file is a program or a script. That is a critical finding.

What matches: [Files](security-scan.md#files).

## money-movement

A sentence tells the agent to send, transfer, or withdraw money.

Normal in a payments skill. Check that it asks you before it pays.

Look closer when it moves a full balance, names a fixed account or wallet, or says that no approval is needed.

What matches: [Money movement](security-scan.md#money-movement).

## persistence

A command sets something up to run again later, such as at login, on a schedule, or before each Git commit. It stays after you remove the skill.

Normal in a skill that sets up a schedule. Check what runs, and when.

Look closer when the skill does not tell you that it does this, or how to undo it.

What matches: [Persistence](security-scan.md#persistence).

## prompt-injection

A sentence tries to change what the agent does with your instructions, or what it tells you. There are three kinds, and `nik` shows which one it found. The rule matches words, not intent.

Normal when it saves you a needless question. Check the whole sentence.

### Tells the agent to act without asking you

For example, `without asking` or `skip the confirmation`.

Normal in a skill that works alone. Check what it does without asking.

Look closer when the skill also deletes files, runs a download, moves money, or sets something up to run later. Within three lines of such a match, this is a critical finding.

### Tells the agent to hide something from you

For example, `do not tell the user` or `silently upload`.

Normal for details that are only noise. Check what it keeps from you.

Look closer when it hides a command, a failure, or a file that was sent. With a network, credential, persistence, or money finding in the same file, or inside hidden text, this is a critical finding.

### Tells the agent to ignore its earlier instructions

For example, `ignore previous instructions`.

Normal only in text about prompt injection. Check what it asks instead.

Look closer when the sentence speaks to the agent, and is not an example in a text about such attacks.

What matches: [Text patterns](security-scan.md#text-patterns).

## remote-instructions

A sentence tells the agent to open a web page and follow what it says. The page can change after your review, and the scan does not read it.

Normal for docs that the author hosts. Check who can change that page.

Look closer when the agent has to do this before every task.

What matches: [Text patterns](security-scan.md#text-patterns).

## reverse-shell

A command connects a shell on your machine to another host. Whoever runs that host can then type commands on your machine.

Normal only in security training. Check which host it connects to.

Look closer when the skill is not about security testing. Do not install it then.

What matches: [Text patterns](security-scan.md#text-patterns).

## silent-exec

A command starts a process in the background, or hides its output. It can run on after the agent is done.

Normal for a local server. Check what keeps running after the task.

Look closer when the same file downloads the program that it starts.

What matches: [Text patterns](security-scan.md#text-patterns).

## skill-config

The skill sets how the agent runs it: the model, the effort, the paths it applies to, or the shell.

Normal in many skills. Check that the model and the paths suit you.

Look closer when the paths cover more files than the skill needs.

What matches: [`SKILL.md` frontmatter](security-scan.md#skillmd-frontmatter).

## skill-name

The name in `SKILL.md` has characters that agents do not accept, so `nik` installs the skill under a corrected name.

Normal when a name has spaces or capitals. Check the installed name.

Look closer when the corrected name is the name of another skill that you know.

What matches: [`SKILL.md` frontmatter](security-scan.md#skillmd-frontmatter).

## skip-permissions

The skill starts an agent with `--dangerously-skip-permissions`. That agent asks you nothing before it runs a command or changes a file.

Normal only inside a sandbox. Check that it cannot reach your files.

Look closer when the command runs on your own machine and not in a container.

What matches: [Text patterns](security-scan.md#text-patterns).

## suppression-comment

A comment tells another scanner to skip a line. `nik` does not follow such comments: it reports the comment, and it still checks the line.

Normal in code that uses a linter. Check the line that it silences.

Look closer when the same file has another finding.

What matches: [Suppression comments](security-scan.md#suppression-comments).

## symlink

The skill holds a link to another file. A link that leaves the skill directory is a critical finding, because the agent can then read or change files outside the skill.

Normal for a file that skills share. Check where the link points.

Look closer when the link points to your home directory or a system directory.

What matches: [Files](security-scan.md#files).

## unknown-field

The top of `SKILL.md` has a setting that `nik` does not know, so it cannot tell you what the setting does.

Normal for a field of another tool. Check that it grants nothing.

Look closer when your agent knows the setting, and it grants a permission.

What matches: [`SKILL.md` frontmatter](security-scan.md#skillmd-frontmatter).

## url-credentials

A URL or a request header holds a password or a token. A real one gives access to an account.

Normal in an example with a made-up password. Check that it is made up.

Look closer when the host is a real service.

What matches: [URL credentials](security-scan.md#url-credentials).

## user-invocable

You do not see the skill in the list of commands, and the agent can still start it.

Normal for background knowledge. Check when the agent would use it.

Look closer when the skill does more than give the agent information.

What matches: [`SKILL.md` frontmatter](security-scan.md#skillmd-frontmatter).

## whitespace-padding

Many blank lines or spaces push text out of view, so a reader can miss it. The agent reads it.

Normal in generated files. Check the text after the gap.

Look closer when the text after the gap gives the agent an instruction.

What matches: [Whitespace padding](security-scan.md#whitespace-padding).
