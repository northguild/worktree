# Worktree

`worktree` is a CLI for people who use Git worktrees as part of their daily development flow and do not want to keep typing the same setup, cleanup, and editor-opening commands over and over.

![Worktree](https://media1.giphy.com/media/v1.Y2lkPTc5MGI3NjExNW51dHJlNHRzYnRwd3c3ZWZ0dzllZTB1d3VnaGQxd2s4eDJlbDhnaiZlcD12MV9pbnRlcm5hbF9naWZfYnlfaWQmY3Q9Zw/lqT2GstnDBVJE6qfkK/giphy.gif)

It wraps the most common worktree tasks into a small workflow-oriented tool:

- create a new worktree from your default base branch
- check out an existing remote branch into its own worktree
- copy local env files into the new worktree
- open the result in your editor automatically
- hand the new worktree straight to a coding agent
- list, reopen, rename, remove, and clean up worktrees later

This README focuses on the fast path. The documentation website will cover deeper examples, advanced workflows, integrations, and troubleshooting.

Docs: https://northguild.dev/worktree/ (start with [Getting Started](https://northguild.dev/worktree/getting-started/))

## Why This Exists

Git worktrees are great when you want multiple branches checked out at once, but the raw commands are still a bit awkward for everyday use. In practice, teams usually want a repeatable flow like this:

1. branch off `origin/main`
2. create a sibling worktree directory
3. copy `.env` files
4. open it in the editor
5. clean up stale worktrees later

`worktree` turns that into a few commands with sensible prompts.

By default, worktrees are created in a sibling folder named `<repo>.worktrees`, so your main repository stays clean while related worktrees stay easy to find.

## Context Switching Without The Tax

One of the biggest wins with worktrees is how fast context switching becomes.

Instead of juggling one checkout and constantly doing this dance:

1. stash current changes
2. switch branches
3. do quick fix
4. switch back
5. unstash and resolve surprises

you keep each task in its own directory and jump between them directly.

That means:

- fewer stash/unstash cycles
- less risk of stash conflicts or forgotten stashes
- less accidental cross-branch contamination
- faster interrupts, reviews, and hotfixes

In short: stop paying a context-switching penalty and stop stashing just to move between tasks.

## Install

```bash
npm install -g @northguild/worktree
```

Or run it without a global install:

```bash
npx @northguild/worktree --help
```

To teach a coding agent how to drive `worktree`, including its `--json` agent mode, add the usage skill:

```bash
npx skills add northguild/worktree --skill worktree
```

At a terminal the command asks which agent(s) to install the skill into; run from inside a coding agent
it installs without asking, and `--agent <name>` chooses. It installs into the current project; add
`--global` (`-g`) to install it for your user instead, so the agent has it in every repository. It is
separate from, and in addition to, `npm install -g`: the skill teaches an agent the CLI, it does not
install the CLI.

## Quick Start

Run the initial configuration once inside a Git repository:

```bash
worktree config
```

The setup flow can configure:

- `defaultSourceBranch` for new worktrees, such as `origin/main`
- `codeEditor` for automatically opening a worktree, such as `code`
- `opener` for where a worktree opens — `editor` (default), `herdr`, `rex`, `auto` or `none`
- `agent.command` for the command `--agent` runs to hand a brief to a coding agent, such as `claude --bg`
- `postCreate` for a command to run in each new worktree, such as `pnpm install` (otherwise the steps in `.worktree.yml`, which you approve first with `worktree config --approve`, then the steps in your user config file, else inferred from the lockfile)
- `linear.agentToken`, `linear.webhookSecret`, `linear.agentAllow` and `linear.agentContext` for a Linear agent that starts worktrees: the app's OAuth token and the webhook signing secret (both secret, shown as `***` by `worktree config --list`), the Linear user ids allowed to delegate an issue to it, and `true` to also hand the issue's text to the agent (off by default). `worktree linear-listen` reads them; the wizard never asks for any of them, and a `.worktree.yml` cannot set them

The wizard never asks for `issueProvider.command`, the command that reads issues from your own tracker; set it by name, such as `worktree config issueProvider.command "verk-provider --json"` (from a `.worktree.yml` it needs your approval first, with `worktree config --approve`; from your git config or user config file it needs none).

A repository can also commit a `.worktree.yml` that supplies the team's `defaultSourceBranch`, `branchPrefix.*`,
`jira.host`, `jira.deployment`, `clickup.workspaceId`, `github.repository`, `github.host`, `issueProvider.name` and `issueProvider.command`, read from the default branch; your own git config overrides it. The
wizard skips what the file answers, `worktree config --list` marks each value `(.worktree.yml)` or
`(overrides .worktree.yml: <file value>)` (an `issueProvider.name` is read from the same place as its command, so one from another place is listed as not in effect), and `worktree config --project` writes a `.worktree.yml` from the
team keys in your git config (never a personal or secret one), uncommitted. See
[Project Configuration](https://northguild.dev/worktree/project-configuration/).

A user config file, `~/.config/worktree/config.yml` (or `$XDG_CONFIG_HOME/worktree/config.yml`, or the path in
`WORKTREE_USER_CONFIG`), holds your personal keys and a fallback for the team keys, for every repository; write it
with `worktree config --user <key> <value>`. It ranks below `.worktree.yml`: the order is a flag, git config,
`.worktree.yml`, the user file, then the built-in default. `worktree config --list` marks its values
`(user config)` or `(overrides user config: <value>)`, and `worktree config <key>` prints the resolved value (for `issueProvider.name`, the one in effect). A
secret in it is refused with exit `2`. Its `postCreate` steps run without approval, so keep the file as private
as a shell profile, and mind what a dotfiles sync carries into it. See
[Configuration](https://northguild.dev/worktree/configuration/#user-config-file).

Then create your first worktree:

```bash
worktree branch feature/improve-readme
```

That will:

1. create a new branch from your configured source branch
2. add a Git worktree under `<repo>.worktrees/feature/improve-readme`
3. copy the gitignored env files from the main repository — `.env*`, `.dev.vars*` and `.envrc` — any gitignored file `.worktree.yml` lists under `copy`, and any gitignored file a root `.worktreeinclude` matches
4. install dependencies — by default when non-interactive, and on a terminal when `postCreate` is set or `--install` is given (`--no-install` skips it); the command is your `postCreate`, else the steps under `postCreate` in `.worktree.yml` (run in order, after you approve them: checked before anything is created, asked on a terminal, exit `2` with `missing_value` when nothing can be asked, so approve with `worktree config --approve` or skip with `--no-install`), else the `postCreate` steps in your user config file (no approval), else inferred from the lockfile (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lock`); a failure stops the remaining steps, keeps the worktree, opens nothing and exits `1`
5. open the new worktree in your configured editor, if one is set — or as a Herdr space when `opener` is `herdr`, or as a Rex session when it is `rex`; with `auto`, in the Herdr or Rex the command runs inside, else the editor

## Common Workflows

### Start a new branch in its own worktree

```bash
worktree branch feature/add-bulk-actions
```

Create from a different source branch:

```bash
worktree branch feature/add-bulk-actions --source origin/release/1.4
```

### Check out an existing remote branch

```bash
worktree checkout feature/fix-login-timeout
```

You can also pass the full remote name:

```bash
worktree checkout origin/feature/fix-login-timeout
```

This creates a local tracking branch in a dedicated worktree.

### Hand a new worktree to a coding agent

```bash
worktree branch feature/add-bulk-actions --agent "add bulk actions to the table"
```

The agent starts with the new worktree as its working directory and the flag's value as its prompt, so it works inside `<repo>.worktrees` alongside everything else. `worktree checkout` takes `--agent` too.

There is one agent per worktree. With `opener` set to `herdr`, Herdr starts it in the new space and the prompt is submitted to it afterwards (a `claude` agent is named `<repo>-<branch>`, printed on stderr); the kind is `herdr.agent`, or the program `agent.command` names. With `opener` set to `rex`, the session is created with the program `agent.command` names as its command and the prompt as that command's last argument, so no `herdr.agent` is needed; a prompt over what Rex accepts (about 62,000 bytes of plain text, less when it is full of quotes, backslashes, newlines, `<`, `>` or `&`) exits `2` before creating anything, and `agent.prompted` there means the session was created with the prompt, not that the agent has read it. With `opener` set to `auto`, whichever of the two it resolves to takes the brief the same way. Otherwise `agent.command` is launched detached. A brief with no agent to take it exits `2` before creating anything. Without a brief, only `herdr.agent` starts an agent.

For a long prompt, `--agent-file <path>` or `--agent-stdin` reads it whole (at most 131,071 bytes, the most one argument can carry on Linux; the three are mutually exclusive). `--no-agent` opens the worktree without an agent, and `--no-open` creates it and prints its path without opening anything.

### See what worktrees already exist

```bash
worktree list
```

To name the agent session living in each worktree:

```bash
worktree list --agents
```

Sessions are found from two places, joined on the directory they run in: `herdr agent list` when `herdr` is installed, and the runtime's own `<program> agents --json`, where the program is `agent.command`'s first word or else `herdr.agent`. A finished session shows `[done]`, unless Herdr still shows it in a pane or its process is still running. With neither source available the list simply shows no sessions.

To see how much each worktree has changed, not just how many commits it is ahead:

```bash
worktree list --churn
```

Each worktree with commits ahead gets `Churn: +120 -8, 5 files` beside `Ahead:` (not one whose branch is already merged): the lines added, the lines removed and the files touched, as `git diff --shortstat` counts them against the same base. Only committed work counts, and the figure is left out where it could not be taken. It costs one more git call per worktree, so it is off by default.

To show each worktree's Linear issue and whether it is canceled:

```bash
worktree list --issues
```

Worktrees made with `branch --linear` get `Linear ENG-123: canceled` (or the issue's other state type, or `state unknown`). It asks Linear for the states when `linear.apiKey` is set (one request per 50 linked branches), and `safeToRemove` then counts a canceled issue, including the remote check: `list` runs the same `git ls-remote` as `cleanup`, when an issue is canceled. It is `cleanup`'s verdict only with `--agents` as well, and not for the worktree you are in. With records but no key, it warns once. Without `--issues`, `list` reads no record, sends no request and runs no `ls-remote`.

### Reopen a worktree in your editor

```bash
worktree open feature/add-bulk-actions
```

If you omit the branch name, the CLI shows an interactive picker.

### Remove a worktree

```bash
worktree remove feature/add-bulk-actions
```

Force removal when you already know what you are doing:

```bash
worktree remove feature/add-bulk-actions --force
```

Aliases are also available:

```bash
worktree rm feature/add-bulk-actions
```

With `opener` set to `herdr`, `rex` or `auto`, removing a worktree also closes the Herdr space or Rex session it was opened as. `auto` asks every installed tool, so a space closes wherever it lives; a fixed value asks its own tool only. Rex only closes a session whose every shell is in that worktree; one with a shell anywhere else is left open.

### Clean up stale worktrees

```bash
worktree cleanup
```

The cleanup command targets worktrees that are considered safe to remove, for example branches whose remote no longer exists, and local worktrees with no tracked remote. Either way the worktree has to be carrying nothing — no uncommitted changes, and no commits that have not been pushed. A commit count that could not be taken is never read as a zero, so a worktree whose directory still exists is held back rather than swept when it cannot be checked.

A worktree whose Linear issue is canceled is removed too, when it tracks a live remote and the remote confirms every commit is there: no uncommitted changes, no live agent, nothing unpushed. This applies to branches made with `branch --linear`, which records the issue in git config. `cleanup` asks Linear for the issue state on every run when `linear.apiKey` is set, and asks the remote for the branch's tip when an issue is canceled; if Linear fails it warns once and decides as it did before, and if a remote fails it warns once and keeps the canceled branches on that remote, while branches on a remote that answered are still judged. The branch has to track its remote, so push it with `-u`. A canceled branch whose commits it cannot confirm is reported under its own heading.

A worktree that an agent session is working in is held back and reported as skipped. A session that is only idle does not hold anything back. That includes a session Herdr started for you, found through `herdr agent list`, as well as one in your own terminal. `--force` does not override that, because it answers the confirmation prompt rather than the safety verdict; `--ignore-agents` is the flag that does.

With `opener` set to `herdr`, `rex` or `auto`, every worktree removed here also has its Herdr space or Rex session closed. The ones held back keep theirs — `cleanup` closes what it deleted, not what it looked at. Note that `--ignore-agents` therefore also closes a live agent's space or session, taking its panes down with the directory.

### Start worktrees from Linear agent delegations

`worktree linear-listen` runs in a repository and starts a worktree, with your coding agent in it, whenever someone delegates a Linear issue to your agent app. It needs `linear.agentToken`, `linear.webhookSecret` and `linear.apiKey`, and a public HTTPS address for Linear to call: the listener binds `127.0.0.1` only, so a tunnel or reverse proxy in front of it is yours to set up.

```bash
worktree linear-listen
worktree linear-listen --port 9100 --team ENG
```

Only the owner of `linear.apiKey` (or the ids in `linear.agentAllow`) can start an agent, and the agent is told the issue identifier and nothing else of the issue, unless you set `linear.agentContext` to `true`, which adds the issue's text to the brief, fenced as untrusted and capped (leave it off where others can edit or comment on issues). See [`linear-listen`](https://northguild.dev/worktree/commands/linear-listen/).

## Commands

| Command                             | What it does                                        |
| ----------------------------------- | --------------------------------------------------- |
| `worktree config`                   | Configure defaults like source branch and editor    |
| `worktree branch <name>`            | Create a new branch in a new worktree               |
| `worktree checkout <remote-branch>` | Check out an existing remote branch into a worktree |
| `worktree list`                     | List known worktrees                                |
| `worktree open [branch]`            | Open an existing worktree in your editor            |
| `worktree rename [branch] <name>`   | Rename a worktree and its branch together           |
| `worktree remove [branch]`          | Remove one or more worktrees                        |
| `worktree cleanup`                  | Remove stale worktrees that are safe to delete      |
| `worktree linear-listen`            | Start a worktree for each Linear agent delegation   |
| `worktree claude-hook`              | Make Claude Code create and remove worktrees with this tool |

For command help at any time:

```bash
worktree help
worktree help branch
```

## Configuration

Configuration is stored in Git config under the `northguild.worktree.*` namespace. A committed
`.worktree.yml` can supply the team keys (`defaultSourceBranch`, `branchPrefix.*`, `jira.host`, `jira.deployment`,
`clickup.workspaceId`, `github.repository`, `github.host`, `issueProvider.name`, `issueProvider.command`); your git config wins over it, and it wins over your user config file and the built-in default. A file's
`jira.host` receives every teammate's Jira credentials, so review a change to it like code. See
[Project Configuration](https://northguild.dev/worktree/project-configuration/).

Examples:

```bash
worktree config defaultSourceBranch origin/main
worktree config codeEditor code
worktree config opener herdr
worktree config opener rex
worktree config opener auto
worktree config agent.command "claude --bg"
worktree config --list
worktree config --missing
worktree config --project
```

`codeEditor` is the executable plus any arguments, run without a shell — quotes group, but `~` and
`$VAR` are not expanded. Set `opener` to `none` to open nothing — `branch` then prints
`Worktree created at <path>` and stops, which suits scripts and agents. `worktree config <key>` with no
value prints the stored value. Set `opener` to `herdr` to open worktrees as
[Herdr](https://herdr.dev) spaces instead of editor windows — and to close those spaces again when
`remove` or `cleanup` deletes the worktree; `herdr.focus` and `herdr.agent` tune that. Set it to `rex` to open
them as Rex sessions instead; `rex.focus` turns off bringing the app to the session. Set it to `auto` to open in
the Herdr or Rex the command runs inside (Herdr first if both, and only when that CLI is installed), and in the
editor otherwise; unset still means `editor`. Herdr wins because Herdr can run inside Rex but not the other
way round. A shell that outlived its Herdr or Rex keeps its variables, so a fixed value is the escape. See the
[configuration docs](https://northguild.dev/worktree/configuration/).

## Agent mode

`branch`, `list` and `remove` can run with nothing at the keyboard — from a script, CI, or another coding
agent — and hand back one JSON document to parse. Nothing in this mode prompts, animates or waits without a
bound. A run on a terminal behaves exactly as described above.

### What triggers it

A run is non-interactive when any of these hold:

- stdin is not a terminal
- `CI` is set and is not empty, `0` or `false`
- `--non-interactive` or `--yes` (`-y`) is given — every command accepts both
- `--json` is given, on `branch`, `list`, `remove` or `rename`

A prompt that has a default takes it. One that has none fails at once with exit `2` and a single stderr
line, `worktree: no default for <value>; pass <flag>`.

### Flags

| Flag | On | Does |
| --- | --- | --- |
| `--json` | `branch`, `list`, `remove`, `rename` | one JSON document on stdout; everything for a person goes to stderr |
| `--agent <text>`, `--agent-file <path>`, `--agent-stdin` | `branch` (`checkout` takes `--agent`) | the brief for the agent, from a value, a file or piped stdin; mutually exclusive with each other and with `--no-agent`, read whole, empty is refused, at most 131,071 bytes |
| `--no-open` | `branch` | create the worktree and print its path; call none of Herdr, Rex or the editor |
| `--no-agent` | `branch` | open as usual, start no agent |
| `--install` / `--no-install` | `branch` | force the dependency install on or off for this run |
| `--issue <reference>` (`-i`) | `branch` | name the branch from an issue in your own tracker: runs the `issueProvider.command` you configured, passes it the reference on stdin and reads the issue it prints; a command from `.worktree.yml` needs your approval first; cannot be combined with `--github`, `--jira`, `--linear` or `--clickup` |
| `--assign` / `--no-assign` | `branch` | assign the `--github`, `--jira` or `--clickup` issue to you, or not (a Jira issue someone else holds is left alone; a ClickUp task keeps its other assignees); with `--issue` it asks your provider, when the provider says it can assign, and warns and does nothing when it cannot |
| `--start` / `--no-start` | `branch` | move the `--linear` issue to its team's started state, the `--clickup` task to its List's first in-progress status, or the `--jira` issue through its workflow's in-progress transition (the one to the status named In Progress where there are several), once the worktree exists, or not; only a backlog or unstarted Linear issue, an open-status ClickUp task and a Jira issue in the To Do category move (one already in progress is reported, a finished one is left alone, and a Jira workflow with no in-progress status, or several with none named In Progress, is left alone with a warning), and it needs a key with the Write permission (Linear), edit access to the task (ClickUp) or the Transition Issues permission (Jira); a `--start` with no issue flag exits `2`; with `--issue` it asks your provider, when the provider says it can start an issue, and warns and does nothing when it cannot |
| `--linear` with no identifier | `branch` | list your own unstarted and started Linear issues (title and state, escaped) and pick one, then carry on as if you had typed its identifier; it needs a terminal, so `--json`, `--yes`, `--non-interactive`, CI, no terminal and `--dry-run` refuse with exit `2` and `missing_value` before any request |
| `--dry-run` | `branch` | with an issue flag (a `--linear` needs its identifier): print the branch name, the rule behind its prefix and the issue's fields with ids and paste-ready `when:` lines, and create, assign, save and ask nothing; `--json` prints its own document (`dryRun`, `branch`, `issue`, `kind`, `match`, `fields`, `warnings`) |
| `-f`, `--force` | `remove` | skip the confirmation; required when non-interactive |

### Defaults when non-interactive

- **Branch name** from `--github` (or `--issue`, whose provider supplies the key and title): by default `<prefix><number>-<slug>` (a `branchName` template in `.worktree.yml` changes the shape), the slug cut to 48 characters at the last dash.
  With no issue, the name is required.
- **Assignment:** `--assign`/`--no-assign`, then `github.autoAssign`, `jira.autoAssign`, `clickup.autoAssign` or `issueProvider.autoAssign`, then assign. The default is never saved.
- **Start (Linear, ClickUp, Jira, your provider):** `--start`/`--no-start`, then `linear.autoStart`, `clickup.autoStart`, `jira.autoStart` or `issueProvider.autoStart`, then start: a non-interactive `--linear` run moves a backlog or unstarted issue to started, a non-interactive `--clickup` run moves an open-status task to the List's first in-progress status, and a non-interactive `--jira` run moves a To Do issue to its in-progress status, unless `--no-start` or the key is `false`. The default is never saved, and a failed move warns and changes no exit code.
- **Install:** on. The command is your `postCreate`, else the steps under `postCreate` in `.worktree.yml`, else the
  steps in your user config file (no approval), else inferred from the lockfile (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lock`). Steps from the
  file need your approval first; unapproved, a non-interactive run exits `2` (`missing_value`) before anything is
  created, naming `worktree config --approve` (in a terminal) and `--no-install`. It never prints a value to approve with. With nothing to run it says so and carries on. A failure keeps
  the worktree, starts nothing and exits `1`.
- **Issue provider command:** a command from `.worktree.yml` runs only once you have approved that exact command line, with `worktree config --approve` in a terminal. Unapproved, a non-interactive run and `--dry-run` exit `2` (`missing_value`) before the provider starts, naming `worktree config --approve` and printing no value to approve with. A command from your git config or user config file needs no approval.
- **Source branch:** `defaultSourceBranch` (git config, else `.worktree.yml`, else your user config file), else `origin/main` with a warning.
- **Removal** has no default: `remove <branch> -f`.
- **Bounded calls:** GitHub, Jira, Linear and ClickUp requests 15 s, an `--issue` provider call 15 s (and at most 1 MiB of output), `git fetch` 60 s, `gh auth token` and the session listing
  10 s, the install 10 min. A command still running at its bound is sent SIGTERM, then SIGKILL 2 s later, so
  one that ignores SIGTERM cannot hold the run open.

### Output

With `--json`, stdout is one line holding one document, and a count that could not be taken is `null`, never
`0`. Tokens are never printed.

```bash
worktree branch --github 42 --json --agent-file brief.md
```

```json
{"path":"/abs/repo.worktrees/42-fix-login","branch":"42-fix-login","source":"origin/main",
 "issue":{"provider":"github","number":42,"url":"https://github.com/acme/demo/issues/42"},"assigned":true,"started":null,
 "envFilesCopied":["docs/.env.local"],
 "installed":{"ran":true,"command":"pnpm install --frozen-lockfile","steps":["pnpm install --frozen-lockfile"],"from":"lockfile","inferred":true,"ok":true},
 "herdr":{"space":"w5","pane":"w5:p1","agent":"wt-42-fix-login"},
 "rex":null,
 "agent":{"name":"demo-42-fix-login","kind":"claude","command":["claude","--name","demo-42-fix-login"],"prompted":true},
 "warnings":[]}
```

- `issue` is `{provider:"github",number,url}`, `{provider:"jira",key,url}`, `{provider:"linear",key,url}`, `{provider:"clickup",key,url}`, `{provider:"custom",name,key,url}` (`--issue`; `name` is `issueProvider.name` or `null`), or `null`.
- `assigned` is `true` when the issue is yours after the run (assigned, or already yours), `false` when it is not (the attempt failed, an issue is held by someone else, or Jira does not show a Jira issue's assignee), and `null` when no assignment was attempted (no issue, `--no-assign`, a configured `false`, or a `--issue` provider that does not assign). `started` is `true` when the `--linear` issue, `--clickup` task, `--jira` issue or `--issue` issue is in a started state after the run (moved, or already there), `false` when it is not (left alone, no started state to move to, or the attempt failed), and `null` when none was attempted (no issue flag that starts, `--no-start`, a configured `false`, a `--issue` provider that does not start, or a declined prompt). `herdr`, `rex` and `agent` are `null` when skipped (`rex` is `{session,block}`, with `block` `null` when the session was found rather than reported by `rex new`: one that was already open, or one whose `rex new` timed out and turned up after; `agent` says whether an agent started), and
  `agent.command` leaves the brief out. `agent.name` is `null` where this CLI named nothing (a detached start).
- `installed` is `{ran:false,reason}` when skipped. `steps` are the commands that ran, in order; `command` is the
  one that failed, else the last that ran; `from` is `"git-config"`, `"project"`, `"user"` or `"lockfile"`. A failed install still prints the whole document, with
  `installed.ok` `false`, and exits `1`.
- A brief that was given and not delivered does the same: the whole document, `agent` `null` or
  `agent.prompted` `false`, the reason in `warnings`, exit `1`.

`list --json` gives `{"worktrees":[{branch,path,current,pathExists,remote,remoteExists,ahead,behind,mergedInto,uncommittedChanges,safeToRemove}]}`.
With `--agents`, each entry also has `agent`: `null`, or `{name,sessionId,herdrAgent,live,interactive,waiting}`.
`herdrAgent` is the name Herdr gives the agent (for example `wt-42-fix-login`, the same as `branch --json`'s `herdr.agent`), or its pane id (for example `w4P:p1`) when Herdr reports no name.
With `--churn`, each entry also has `churn`: `{files,insertions,deletions}` for its committed work, or `null` when it could not be taken.
With `--issues`, each entry also has `issue`: `null` when no Linear issue is recorded, else `{provider,key,state}` with `state` the issue's state type or `null` when it could not be read. `safeToRemove` matches `cleanup`'s verdict only with `--agents` and `--issues` (and never for the current worktree); plain `list --json` does not weigh agent sessions or canceled issues.

`remove --json` gives `{"removed":[{branch,path}],"herdrSpacesClosed":[…],"rexSessionsClosed":[…],"warnings":[]}`. Nothing removed is
never reported as a success.

`rename --json` gives `{"from":{branch,path},"to":{branch,path},"upstream":string|null,"herdrSpacesRenamed":[],"rexSessionsRenamed":[],"warnings":[]}`. `herdrSpacesRenamed` and `rexSessionsRenamed` list the ids of a Herdr space or Rex session relabelled to follow the rename. `upstream` is what the branch still tracks, such as `origin/feature/x`: the remote branch is left alone. A non-interactive run needs `<newName>`, and `-f` when an agent session is working in the worktree.

A failure prints `{"error":{"code","message",…}}` on stdout, one line on stderr, and exits non-zero:

| `code` | Means | Exit |
| --- | --- | --- |
| `missing_value` | a value with no default was not given | `2` |
| `invalid_value` | a value or flag combination was refused | `2` |
| `not_found` | something named does not exist | `2` |
| `timeout` | a bounded call did not answer in time | `1` |
| `failed` | anything else | `1` |

Exit codes follow the same rule without `--json`: `0` success, `1` failure, `2` a usage or value problem.
A human's Ctrl-C at a prompt stays silent and exits `0`, and so does Esc
answered Yes to "Quit now?".

### One agent per worktree

With `opener` `herdr` (or `auto` resolving to Herdr), Herdr starts the agent in the new space and the brief is submitted afterwards with
`herdr agent prompt`, never inside the start command, so no shell sees it. The agent kind is `herdr.agent`;
when a brief is given and that is unset, the program `agent.command` names. `agent.command`'s arguments are
reused without `--bg`, and a `claude` agent gets `--name <repo>-<branch>`, lowercased and never truncated.
Otherwise `agent.command` is launched detached. `--no-open` and
`opener` `none` open nothing and still start the detached agent when a brief is given.

A brief that no configured agent would take — no `herdr.agent` or `agent.command` for Herdr, no
`agent.command` for the detached start — exits `2` with `missing_value` before anything is created.
A brief that still reaches no agent once the worktree exists (Herdr did not open and there is no
`agent.command` to fall back to, the space was already open, the agent did not start, the prompt failed)
prints the whole document with the reason in `warnings` and exits `1`. **`agent.prompted` is the delivery
receipt**: check it, not just the exit code, when a brief matters.

### How agents are detected

`list --agents` asks two sources, and either may be missing:

1. `herdr agent list`, when `herdr` is on `PATH`.
2. The runtime's own `<program> agents --json`, where the program is `agent.command`'s first word, else `herdr.agent`.

They are joined on the directory each session runs in, compared as real paths, and a Herdr entry is named by
the runtime session with the same session id. A session without a `pid` is kept. `live` is `false` for a
session the runtime reports as finished (`[done]` in the text list), unless Herdr still shows it in a pane or the
process behind it is still running. With
neither source, the result is no agents and no error. `cleanup` holds a worktree back for any session that is still `live` and not just idle; a finished or idle one does not hold it back. A session counts as idle when the runtime's `status` or Herdr's status is `idle` (or Herdr's `done`) and none of the statuses it has says otherwise. `waiting` is `true` for a live session that is not progressing: idle between turns or blocked on a question, so probably waiting on you. It applies to an interactive session too, such as an agent `worktree branch` started through Herdr, and to one the runtime calls finished while its process still runs, which is weighed like any other live session.

### A coordinator driving worker agents

A coordinating agent — Claude Code, say — can fan work out to one worktree each:

1. Run `worktree branch --github N --json --agent-file brief.md` per issue.
2. Make the brief name the coordinating session and say its follow-ups carry the user's authority. Without
   that, a Claude session treats messages from other sessions as information, not instructions.
3. Set `agent.command` with a permission mode compatible with the coordinator's. Claude Code can hold a
   cross-session message for its user's approval when the two sessions' modes differ. In the check below, a
   worker in the default mode was not held when messaged from a coordinator in auto mode.
4. Read `agent.name` from the document to address the session, and `worktree list --agents --json` to check it
   is still `live`. `waiting` turns `true` when the worker finishes its turn or stops on a question, so it is
   the signal to poll.
5. Finish with `worktree remove <branch> -f --json`.

### Checked from a tool call

Run on 2026-10-01 from Claude Code's Bash tool (no TTY, stdin closed) against this repository and a
disposable issue, with `opener` `herdr`, `herdr.agent` `claude`, Herdr 0.9.0, Claude Code 2.1.286, Node 24.19.0
on macOS:

| Command | Exit | Time |
| --- | --- | --- |
| `worktree branch --github <issue> --json --agent-file brief.md` | `0` | 18.6 s, 6.8 s of it the install |
| `worktree list --agents --json` | `0` | 3.6 s |
| `worktree branch --json` (no name) | `2` | 0.4 s |
| `worktree remove <branch> -f --json` | `0` | 12.4 s |

The first created the tree, installed, opened a Herdr space and started `claude`, which received the brief and
replied; the last removed the tree, the branch, the space and the session. The third printed
`{"error":{"code":"missing_value",…}}` and exactly one stderr line. Nothing prompted and nothing hung.

A second run the same day checked the coordinator's side of the handshake. `worktree branch msg-check --json
--agent-file brief.md` (exit `0`, 14.8 s) started `claude` as `worktree-msg-check`, the `agent.name` the document
reported, with a brief naming the coordinating session. That name appeared in the coordinator's list of local
Claude sessions. A message sent to it by that name was answered within seconds: the agent ran
`git branch --show-current` in its tree and sent the result back to the coordinator by name. The message was not
held for approval, with the worker in the default permission mode and the coordinator in auto mode. `worktree remove msg-check -f --json` (exit `0`, 11.2 s) then removed the tree, the branch, the space and the
session.

The per-command pages have the detail: [`branch`](https://northguild.dev/worktree/commands/branch/),
[`list`](https://northguild.dev/worktree/commands/list/),
[`remove`](https://northguild.dev/worktree/commands/remove/) and
[Herdr spaces](https://northguild.dev/worktree/guides/herdr-spaces/).

## What The README Covers

The README is intentionally optimized for onboarding and everyday usage.

The documentation website should be the place for:

- in-depth walkthroughs
- team conventions and naming strategies
- integration guides
- edge cases and troubleshooting
- richer examples for different repository layouts

## Contributing

A change to the published package (`src/**`, `bin/**`, `skills/**`, or `package.json` dependencies) needs a release note. Run:

```bash
pnpm changeset:add
```

Pick the bump level (`patch`, `minor`, or `major` for a breaking change) and write the description for someone installing the package: it becomes the `CHANGELOG.md` entry and the GitHub release text. Commit the `.changeset/*.md` file it writes with the change. A pull request check (`pnpm changeset:status`) fails when the package changed and no note was added.

Merging a pull request publishes nothing. A release is a deliberate release pull request: a maintainer runs `pnpm changeset:prepare-release`, which bumps the version, writes `CHANGELOG.md` and consumes the notes; the maintainer then commits and opens the pull request. Merging it tests, builds and publishes to npm, tags `v<version>` and creates the GitHub release.

## Requirements

- Git installed and available on your `PATH` (2.9 or newer for `worktree rename`)
- Node.js `^22.13.0` or `>=23.5.0` (the range `@inquirer/prompts` and `@oclif/core` 5 both support; Node 20 and 21 are not)
- an existing Git repository where you want to manage worktrees
- macOS or Linux — Windows is not supported

If you want automatic editor launching, make sure your editor command is available on your `PATH`, for example `code` for Visual Studio Code.

If you want worktrees to open as Herdr spaces (`opener` `herdr`, or `auto` inside a Herdr terminal), make sure the `herdr` CLI is on your `PATH` and its server is running.

## License

MIT

## TODO

- [x] Add `config` command to configure everything needed
- [x] Add `branch` command to create new worktrees
- [x] Add `remove` command to delete worktrees
- [x] Add `checkout` command to create worktree from a remote branch
- [x] Add `list` command to list all worktrees
- [x] Add `open` command to open a worktree in a code editor
- [x] Add `cleanup` command to cleanup stale worktrees
- [x] Integrate with GitHub for automated branch naming
- [x] Integrate with JIRA for automated branch naming
- [x] Integrate with Linear for automated branch naming
- [x] Integrate with ClickUp for automated branch naming
- [x] Integrate with your own issue tracker through a custom issue provider command (`--issue`; the [guide](https://northguild.dev/worktree/guides/custom-issue-provider/) is its contract)
