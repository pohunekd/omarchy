<p align="center">
  <img src="assets/pohunek-app.png" width="96" alt="pohunek logo: a farmhand with a whip on a cream plate, a terminal prompt in the corner" />
</p>

<h1 align="center">pohunek for Omarchy</h1>

<p align="center">
  <b>Every coding agent on every machine, one keypress away in your Omarchy bar.</b><br/>
  Who is working, who is stuck waiting for you, and a real terminal on any of them in one click.
</p>

<p align="center">
  <a href="https://github.com/pohunekd/omarchy/actions/workflows/ci.yml"><img src="https://github.com/pohunekd/omarchy/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license" /></a>
  <a href="https://omarchy.org"><img src="https://img.shields.io/badge/Omarchy-bar%20widget-c9a063" alt="Omarchy bar widget" /></a>
  <a href="https://pohunek.dev"><img src="https://img.shields.io/badge/pohunek-0.41-8a6a45" alt="pohunek 0.41" /></a>
  <img src="https://img.shields.io/badge/agents-Claude%20Code%20·%20Codex%20·%20Hermes%20·%20Pi-a3a46e" alt="Claude Code, Codex, Hermes, Pi" />
</p>

<p align="center">
  <img src="docs/demo.gif" width="440" alt="The panel cycling through the session list, a row's actions, the new session form, the By state view and the help page" />
</p>

```bash
omarchy plugin add https://github.com/pohunekd/omarchy --enable
```

That is the whole install. No pohunek on the machine yet? The panel's
**Get started** card offers **Set up pohunek**: it fetches the latest release,
verifies it, shows everything it will change, asks once, and then starts an
onboard manager that walks you through your projects, groups, agent profiles
and hooks, one proposal at a time, or in automatic mode applies the items you
grant. **Undo onboarding** in Help reverses what it added. When the agent sits
on a dialog before its first request, the tool names the dialog and where to
answer it; the usual one is the agent CLI asking whether it may trust the
folder it starts in.

## Requirements

| Needs | For | Notes |
|---|---|---|
| [Omarchy](https://omarchy.org) with the Quattro shell | the plugin host | Quickshell is part of the Omarchy shell; the plugin ships no copy of it |
| `python3` | `fetch.py`, the session snapshot | standard library only, nothing to `pip install` |
| the [`pohunek`](https://pohunek.dev) CLI and its daemon | every session, on this machine and on any host you follow | the widget is a client and owns no session state; **Set up pohunek** in the panel (`tools/onboard`) or `tools/install-pohunek` installs it with a checksum and attestation check; onboarding needs pohunek 0.42.0 or newer, automatic mode and removing profiles in Undo 0.43.0 or newer |

Optional, each used by one feature only: `gh` (verifies the build attestation
while installing pohunek), `herdr` (the machine list behind **Install there**
and `tools/distribute`), NetBird or Tailscale (hosts on other machines), `gum`
(prompts in the tools). Nothing else is downloaded at runtime.

## Remove

```bash
omarchy plugin remove pohunek.sessions
```

This disables the widget and deletes the plugin folder (it asks first; add
`--yes` to skip the question). The plugin never changes anything outside that
folder, apart from the one state file below. The tools write elsewhere only when
you run them. **Undo onboarding** in the panel's Help (`tools/onboard --undo`)
reverses in one step what the recorded onboarding run provably added (see
"Safe by design" for what it can prove): it lists every item, asks once, and
names what it keeps. The rest is undone by hand:

| Written by | Where | Undo |
|---|---|---|
| the widget itself (view, collapsed sections, your groups, recent projects) | `~/.local/state/omarchy/pohunek-layout.json`; `omarchy plugin remove` leaves it behind | delete the file |
| **Add these shortcuts to Hyprland** / `tools/add-shortcuts` | `~/.config/hypr/bindings.lua` (a `.bak.<time>` copy is kept) | delete the `-- pohunek` comment and the two `o.bind` lines after it |
| **Set up network** / `tools/setup-network` | `~/.config/pohunek/overlays.toml`; the NetBird or Tailscale client (AUR `netbird-bin` with a system service, or Omarchy's tailscale service); a joined overlay network | restore your overlay choice; leave the network with `netbird down` or `sudo tailscale down`; remove the client with your package manager or `omarchy` if you do not use it otherwise |
| **Roll out** / `tools/distribute` | on each target machine over SSH: this plugin, pohunek, and `overlays.toml` | remove them there the same way |
| **Install pohunek** / `tools/install-pohunek`, **Set up pohunek** / `tools/onboard` | the pohunek daemon and CLI (a user service, through `pohunek setup`); only when you answer yes, pohunek's agent hooks in `~/.claude` and `~/.codex` | pohunek is a separate program: remove it and its hooks as [pohunek.dev](https://pohunek.dev) describes (`pohunek integration --help` and `pohunek integration doctor` show what is installed) |
| **Get started** / `tools/onboard` | the onboarding record `~/.local/state/omarchy/pohunek-onboarding.json` (mode 0600: run id, your choices, project ids, profile names with file digests, hook and skill state, session groups, agent CLI versions, and what the run changed, recorded when the onboard session ends while the tool's window is still open; no secrets, no session content) | delete the file; the card then offers onboarding again. Delete it only after **Undo onboarding**: Undo reads it |
| **Undo onboarding** / `tools/onboard --undo` | the one-step path for the rows below that the recorded run provably added: projects, profiles it created (unless edited since), session groups it set (unless changed since), hooks and agent skills it installed (hooks whose removal would also take a skill that was there before are kept); agent CLI updates are listed, never reverted | it asks once (without a terminal only with `--yes`); everything it keeps is listed with its command; the assistant package and `pohunek service uninstall` are offered after it, both defaulting to no |
| the onboard agent, with your yes (guided) or the grant `projects` (automatic) | registered projects (`pohunek project add`); the repositories themselves are never changed | `pohunek project rm <id>` (it never deletes a repository) |
| the onboard agent, with your yes (guided) or the grant `profiles` (automatic, after it asked you) | created host agent profiles | `pohunek plugin profile rm <name> --digest <file_digest from pohunek plugin profile list --all --json>` (pohunek 0.43.0 or newer) |
| **Get started** / `tools/onboard`, automatic mode | the `pohunek-onboard` agent profile it launches the onboard session with (written through `pohunek plugin profile create`; no `[env]`, no home) | `pohunek plugin profile rm pohunek-onboard --digest <file_digest>`; it is replaced, at its digest, on the next automatic run |
| **Get started** / `tools/onboard`, when `pohunek setup` cannot install it | the assistant package `pohunek.context.assistant`, verified against its `SHA256SUMS`, the core release notes and, with `gh` signed in, its build attestation | `pohunek plugin uninstall pohunek.context.assistant --yes` (refused while a session uses it) |
| **Get started** / `tools/onboard`, per agent home you tick | pohunek's hooks in that agent home (all homes start unticked) | `pohunek integration uninstall --agent <agent>`, with `--profile <name>` for a profile's home |
| **Get started** / `tools/onboard`, per agent home you tick the skill for (pohunek 0.42.0 or newer) | the pohunek agent skill (`pohunek integration install --agent <agent> --skill`, with that home's hooks): `<skills dir>/pohunek/SKILL.md` with its ownership marker; Codex's is shared by every Codex home | `pohunek integration uninstall --agent <agent> --skill` (add `--profile <name>` for a Claude profile's home); it keeps a skill you edited |

---

## Why

You run Claude Code in one terminal, Codex on the build box, another agent on
the laptop. One of them has been waiting ten minutes for you to approve a
command and you have no idea which. [pohunek](https://pohunek.dev) keeps every
agent session alive in a durable terminal on its own machine and knows when one
needs you. This widget puts all of it in the bar you already look at:

- **🟠 Needs you, first.** Sessions blocked on an approval or a question sit on
  top of every view, from every host, oldest wait first. The bar icon turns amber
  and counts them. A desktop notification pops up; **click it and you are in that
  session's terminal.**
- **🖥 Every machine, one list.** This machine, your other Omarchy machines and
  any pohunek daemon on your **NetBird** or **Tailscale** network, side by side,
  each row with its host chip. A machine that drops off keeps its rows, dimmed.
- **⌨ A real terminal, one click away.** Enter or a click attaches
  (`pohunek attach`); `Ctrl+]` detaches and the agent keeps working. A folded
  manager opens in place instead; `←` on a sub-session folds its manager
  and lands the cursor on it, `←` on an open parent folds it.
- **🗂 Your groups, everywhere.** Groups live in the session's
  `companion.group` metadata, so they are the same groups the pohunek desktop and
  Android companions show. Sessions a manager spawned fold under it with
  a count and open in place; everything waiting for you stays in its own
  row in Needs you, with its sub-session count. While a search query is
  set the fold is off (Android parity), so every hit stays a top-level
  row in its own section. A sub-session whose manager is gone stays a
  top-level row. In both My groups and By state a worker folds under its
  manager wherever the manager is listed, whatever section either of
  them is in: a section that only the fold emptied is dropped, except
  Inbox and your own groups, which keep their header and a 0 count.
  A header counts the rows it shows; right-click removal only offers a
  group with no sessions of its own. A group whose only sessions
  wait in Needs you stays dropped unless it is Inbox or one of
  your own groups. A folded parent carries
  the worst state of its hidden rows: its dot and fold marker cue when
  a worker under it broke.
- **🚀 New sessions without the CLI.** Pick a host, a project and an agent (with
  fuzzy search when the lists get long), write the first prompt, Ctrl+Enter.
  When the agent sits on a dialog (for example a folder-trust question) pohunek
  0.44 refuses the prompt and removes the new session; the panel keeps your
  prompt and offers **Start without the prompt and open it**. Answer the dialog
  in the terminal, then pick **Send saved prompt** in the session's actions.
  Nothing is sent on its own.
- **🧭 A Get started card that comes back.** If the onboard session was lost or
  failed before it finished, the card returns with **Resume** and **Run
  onboarding again**; **Not now** hides it.

## A tour

| | | |
|:-:|:-:|:-:|
| <img src="docs/list.png" width="260" alt="My groups view" /> | <img src="docs/state.png" width="260" alt="By state view" /> | <img src="docs/actions.png" width="260" alt="Row actions sheet" /> |
| **My groups.** Needs you on top, then Inbox and your own groups. Each row: state, agent, project, Work link (`GH PR #1412`), branch, host. A manager's workers fold under it with a count and open in place; Needs you never folds. | **By state.** Needs you, Working, Idle, Runtime problem. Ended sessions stay hidden until you pick them. | **Actions** (⋮, right click or →): open terminal, details, rename, new session here, move to group, open link, diff, stop, remove, resume. |
| <img src="docs/new.png" width="260" alt="New session form" /> | <img src="docs/help.png" width="260" alt="Help page" /> | <img src="docs/hosts.png" width="260" alt="Hosts page" /> |
| **New session.** Host, project, agent, name, branch (a fresh worktree), first prompt. Long lists turn into a fuzzy search select. | **Help** (`?`). Every key in the panel and, most importantly, the ones inside an attached terminal. | **Hosts.** Every pohunek daemon you can reach, the network that carries them, and your Omarchy machines that do not run pohunek yet. |

### Managers

When `hofmistr` can open the board's owner socket, the panel lists the
board's open questions and attention items in a **Managers** section below the
sessions' Needs you. A question with a single choice, a confirm or a single-line
text is answered in place. Answer opens `tools/hofmistr-answer` in Omarchy's floating
terminal: it shows the exact JSON that will be sent and asks once before
`hofmistr answer` writes. A question's board page opens with `xdg-open`, and
**Open board** (or `b`) opens the board itself. A long question body is marked
as clipped in the answer page, and a refused answer is shown with the board's
own message in the terminal. A question holding a field or a choice option this
build cannot read is answered on the board rather than with half a form.

| | |
|:-:|:-:|
| <img src="docs/managers.png" width="260" alt="Managers section listing the board's questions and attention items" /> | <img src="docs/managers-answer.png" width="260" alt="Answer page for a question with a choice, a confirm and a text field" /> |
| **Managers.** The board's questions and attention items, each with its kind and the manager that raised it; a row the panel can fill answers in place, a row it cannot is answered on the board. | **Answer.** Every field the board declared, the board's recommendation preselected, and the option's note; **Answer** stays off until the form fits, and **Open on board** is always there. |

A short answer travels to the terminal as one hex word. A long answer does not:
the panel hands the JSON to `tools/hofmistr-answer --prepare` on stdin, the tool
writes it to a 0600 temporary file, and the terminal reads it with `--file`
before piping it to `hofmistr answer --values -`. The board's text answer limit
is 20,000 characters; at up to 4 UTF-8 bytes each that is 80,000 bytes, or
160,000 hex characters, and Linux refuses one argument at 131,072 bytes. The
hex path therefore stops at 65,536 hex (32,768 bytes; a 4,000-byte answer is
8,000 hex). That is an argv limit, not a panel bug: the file path is what lets
a longer board-legal answer through, and the tool removes the file after it
reads it.

The board address and the owner socket stay inside `hofmistr`; the widget never
reads or stores them. Without `hofmistr`, or when the CLI reports the owner
socket as another user's, the section is absent. When the board cannot
be reached at all, the last list stays visible, dimmed and with its age, and
answering is switched off; beside the age the header keeps the CLI's own reason,
and the board read is given the CLI's own budget, so a busy board is not
mistaken for an absent one. The board has its own read process, so a slow board
never holds back the session list, and a failed read or a read whose rows all
failed validation keeps the header with its reason and the count of dropped
rows: a broken board never looks like a board with nothing pending.

The section calls two owner verbs of the CLI:

```bash
hofmistr needs --json                              # {"ok":{"url":"http://127.0.0.1:8791","items":[...]}}
hofmistr answer --question <q-id> --values - --json  # the answer JSON object on stdin
```

`hofmistrCommand` points the section at another binary; `tools/demo-hofmistr`
serves synthetic board data for screenshots and trials.

### The bar icon

<img src="docs/bar.png" width="300" alt="The bar with the pohunek icon: a cream plate with a cut-out prompt whose cursor is amber, and the number 2" />

The pohunek plate with its `>_` prompt cut out. Only the cursor carries the state:

| Cursor | Means |
|---|---|
| 🟠 amber | a session needs you (the number beside it says how many) |
| 🔴 red | a runtime problem (a worker conflict; open Details) |
| 🟢 green | agents are working |
| cut out | all quiet |

Click opens the panel. **Middle click jumps straight into the session that has
waited longest for you.** Right click refreshes every host.

## Controls

### Omarchy

| Keys | Does |
|---|---|
| <kbd>Super</kbd> <kbd>Alt</kbd> <kbd>P</kbd> | open the pohunek panel |
| <kbd>Super</kbd> <kbd>Shift</kbd> <kbd>Alt</kbd> <kbd>P</kbd> | start a new session |

Add both with one click: **Help → Add these shortcuts to Hyprland**, or run
`tools/add-shortcuts`. It refuses keys that are already taken, backs up
`bindings.lua` and checks Hyprland for config errors.

### Inside an attached terminal

These are pohunek's keys, not the agent's. Most people never find them, so here
they are:

| Keys | Does |
|---|---|
| <kbd>Ctrl</kbd> <kbd>]</kbd> | **detach**: close the terminal, the agent keeps running |
| <kbd>Ctrl</kbd> <kbd>\\</kbd> | **session menu** over the agent screen |
| &nbsp;&nbsp;then <kbd>k</kbd> <kbd>y</kbd> | kill the session |
| &nbsp;&nbsp;then <kbd>t</kbd> <kbd>y</kbd> | terminate and delete it, worktree included |
| &nbsp;&nbsp;then <kbd>d</kbd> | detach |
| &nbsp;&nbsp;then <kbd>n</kbd> | new session in the same worktree |
| &nbsp;&nbsp;then <kbd>r</kbd> | rename |

### In the panel

| Keys | Does | | Keys | Does |
|---|---|---|---|---|
| <kbd>↑</kbd> <kbd>↓</kbd> | move | | <kbd>/</kbd> | search every host |
| <kbd>Enter</kbd> | attach, or fold a group | | <kbd>s</kbd> <kbd>p</kbd> | State / Project filter |
| <kbd>→</kbd> <kbd>←</kbd> | row actions, fold a manager back | | <kbd>v</kbd> | My groups ⇄ By state |
| <kbd>n</kbd> | new session | | <kbd>c</kbd> | clear filters |
| <kbd>i</kbd> <kbd>d</kbd> <kbd>o</kbd> | details, diff, open Work link | | <kbd>H</kbd> | hosts |
| <kbd>e</kbd> <kbd>g</kbd> | rename, move to group | | <kbd>r</kbd> | refresh |
| <kbd>b</kbd> | open the board | | <kbd>?</kbd> | help |
| <kbd>Esc</kbd> | back, close | | | |

Everything works with the mouse as well.

## Your machines: NetBird and Tailscale

pohunek has no server and no cloud. Each machine runs its own daemon, and the
machines talk directly over your **overlay network**: **NetBird** (pohunek's
default) or **Tailscale** (built into Omarchy, with its own bar widget and
Taildrop). Your agents never leave machines you own.

```mermaid
flowchart LR
  bar["Omarchy bar<br/>pohunek widget"] -->|unix socket| ws["workstation<br/>pohunekd"]
  bar -->|NetBird / Tailscale| bb["buildbox<br/>pohunekd"]
  bar -->|NetBird / Tailscale| lt["laptop<br/>pohunekd"]
  ws --- c1["claude · codex"]
  bb --- c2["codex · claude"]
  lt --- c3["claude"]
```

| | NetBird | Tailscale |
|---|---|---|
| pohunek | default, nothing to configure | `providers = ["tailscale"]` in `~/.config/pohunek/overlays.toml` |
| Omarchy | AUR `netbird-bin` | `omarchy install service tailscale` (+ bar widget, Taildrop) |
| Self-hosted | NetBird management server | Headscale |
| Join | `netbird up --management-url …` | `sudo tailscale up` |

**Set it up in one go:** Hosts → **Set up network** (or `tools/setup-network`)
asks NetBird or Tailscale, installs the client, joins the network, writes
`overlays.toml` and restarts the daemon. Live sessions keep running.

### Roll it out to every machine

Omarchy keeps your machines in the **herdr** registry (`herdr machine add`),
the same list Omarchy's theme sync uses. The Hosts page lists the ones that do
not run pohunek yet, each with **Install there**. Or from a terminal:

```bash
tools/distribute               # every enabled herdr machine
tools/distribute laptop me@box # or these SSH targets
```

On each machine, over SSH, it copies your overlay choice, installs or updates
this widget, and installs pohunek. Joining the network needs a login there, so
it tells you where to run `tools/setup-network`. New hosts show up in the bar by
themselves: the widget re-probes the network every ten minutes.

## Configuration

`omarchy bar set pohunek.sessions <key> <value>`:

| Key | Default | |
|---|---|---|
| `refreshIntervalSec` | `5` | polling interval (2 s while the panel is open) |
| `discover` | `true` | follow every pohunek daemon found on the overlay |
| `hosts` | `""` | extra hosts, comma separated |
| `idleThresholdSec` | `300` | an idle agent counts as Idle only after this |
| `desktopNotifications` | `true` | notify when a session needs you |
| `command` | `pohunek` | the pohunek CLI |
| `hofmistrCommand` | `hofmistr` | the hofmistr CLI for the Managers section |

Already using the pohunek desktop companion? Its `~/.config/pohunek/companion.toml`
`[[hosts]]` and `tray.idle_threshold_secs` are read too.

IPC for your own bindings: `omarchy-shell pohunek.sessions toggle | newSession | page <list|state|help|hosts|new|actions> | refresh | status | needs`.

## Safe by design

- **Reads first.** The list comes from `pohunek session list --json` and
  `notifications list --unread --json`; nothing changes a session until you
  pick an action, and stop/remove ask first.
- **Plain text only.** Session names, prompts and notification text are untrusted:
  bounded, stripped of control and bidi characters, never rendered as markup.
- **No shell strings.** Every command is an argv array. Only ids matching the
  pohunek session-id shape and validated SSH targets ever reach one; the
  notification click uses Omarchy's `--exec`, never a string.
- **Verified installs.** `tools/install-pohunek` checks the release SHA-256 and,
  when `gh` is signed in, its GitHub build attestation, then hands over to the
  release's own installer, which verifies its MANIFEST. Agent hooks are offered,
  never installed silently.
- **The board goes through hofmistr.** The Managers section reads
  `hofmistr needs --json` and answers through `tools/hofmistr-answer`; the
  board address and the owner socket stay in the CLI. Board text is inert, ids
  and the loopback URL are checked, and the answer reaches the terminal as hex,
  never as shell text.
- **Onboarding asks once.** `tools/onboard` shows the `pohunek setup --dry-run`
  plan, the agent homes for hooks (all unticked) and the assistant package it
  would install when setup cannot (checked against `SHA256SUMS`, the digest in
  the core release notes and, when `gh` is signed in, its build attestation),
  then asks once; nothing is written before that yes. It never uses `sudo` and
  never changes your network.
- **What the guided onboard session is told, and what enforces it.** Its
  fixed request tells it to read pohunek metadata only (projects, sessions,
  profiles and hooks; agent history paths only with your consent), never
  transcripts or credentials, to act on this machine only, and to ask you in
  the conversation before each change. That is an instruction, not a control:
  the session runs with your agent's default profile, so in guided mode its
  commands are held back only by your agent's own permission prompts. The tool
  itself writes nothing before your one yes; beyond what `pohunek setup`
  applies, it adds only the onboarding record, the agent skills you ticked and,
  when setup cannot, the verified assistant package.
- **Automatic mode applies only what you grant.** It needs pohunek 0.43.0 or
  newer and Claude or Codex. The terminal lists the grant items (register
  projects, group ungrouped sessions, migrate profiles, hooks for a profile
  created in the run, the agent CLI's own update), each on and each can be
  turned off, and confirms them once with the rest. The session then runs under
  the `pohunek-onboard` profile that the tool writes for this run from the
  onboarding guide's table: under Claude, an allowlist of the read-only pohunek
  commands, read access to the knowledge bundle and the launch snapshot, and the
  commands of the granted items (marking onboarding done always asks you), a deny list of the guide's
  floor, and the default permission mode, so the rest asks first; under
  Codex, which has no per-profile allowlist, pohunek commands ask for your
  approval. Your own permission settings still apply on top: a command that
  your Claude allow rules allow runs without a prompt unless one of the
  profile's deny rules matches it (check them with `/permissions`), and a
  command that your Codex command rules (`rules/` in your Codex home) allow
  runs without a prompt. The profile has no `[env]` and no home of its own,
  never a bypass flag. A new profile and new hook files are confirmed with you in every
  mode. The floor holds in every mode and under every grant: no transcripts,
  history files, credentials or profile secrets, no writes into a repository,
  no `sudo`, no setup, service, package or removal commands, and nothing on
  another host. The deny rules match command text, which Claude Code documents
  as no security boundary, so the floor is also part of the session's
  instructions.
- **Undo removes only what it can prove the run added.** The tool's window
  stays open after the launch until the onboard session ends, and then records
  what changed between the snapshot taken before setup and that moment, from
  pohunek's own `--json` answers. That includes anything you changed yourself
  while the session ran. With that record, Undo removes the projects the run
  registered (unregistered, never deleted), the profiles it created through
  `pohunek plugin profile rm` at the digest they had when the session ended (one
  edited since is kept and named), the session groups that still hold the value
  onboarding set, and the hooks and skills it installed. If the window was
  closed before the session ended, nothing after the snapshot can be told
  apart from your own later changes, so Undo removes only manual projects
  registered before the session ended and the `pohunek-onboard` profile at the
  digest this tool wrote, and lists everything else as kept with its command.
  It never removes a project, profile, group, hooks or skill the snapshot shows
  from before the run; a skill counts by where it lives, so a Codex home the
  run created does not make the skill every Codex home shares its own. Core cannot remove hooks without the Pohunek agent skill of the same
  home (for Codex, the skill every Codex home shares), so hooks whose removal
  would take a skill that onboarding did not add are kept and named. It
  refuses while the onboard session runs, and a retry after a failed step does
  not repeat the steps that worked. If the window never saw the onboard session
  running, it records nothing and Undo works as if it was closed early.

## Troubleshooting

| You see | Try |
|---|---|
| dimmed icon, "not installed" | panel → **Set up pohunek** |
| dimmed icon, "not reachable" | panel → **Run pohunek doctor**, or `pohunek service status` |
| a host is missing | Hosts → **Set up network**; every machine must use the same overlay |
| a host's rows are dimmed | it dropped off the network; its last rows stay until it is back |
| an idle agent shows Working | it is idle for less than `idleThresholdSec`, or has subagents running |
| the onboarding window says the session waits on a dialog | answer it in the terminal that opened, or later with `pohunek attach <id>` (`pohunek session screen <id>` shows it); the held request is sent once you do. When pohunek removed the session (an agent it does not keep), start the agent once in `~/.local/share/pohunek/assistant` to answer the folder-trust question, then run onboarding again |

## Development

```bash
git clone https://github.com/pohunekd/omarchy ~/.config/omarchy/plugins/pohunek.sessions
omarchy bar set pohunek.sessions command ~/.config/omarchy/plugins/pohunek.sessions/tools/demo-pohunek   # synthetic sessions
node tests/model.test.js       # every decision: owner states, groups, filters, fuzzy search
python3 tests/qml_check.py     # loads the real widget offscreen in Quickshell, 54 checks
python3 -I tests/onboard_test.py  # tools/onboard scenarios against tools/demo-pohunek
omarchy restart shell          # pick up QML changes
scripts/gates                  # every check CI runs, one exit code per gate
```

Contributors and agents start at [AGENTS.md](AGENTS.md); releases are described
in [docs/releasing.md](docs/releasing.md).

| File | Role |
|---|---|
| `fetch.py` | asks every host at once, keeps only what is rendered |
| `Model.js` | every decision, pure and tested |
| `Service.qml` | polling, actions through the pohunek CLI |
| `Panel.qml` | the bar icon and the panel |
| `tools/` | onboarding, install, network, distribute, shortcuts, demo |
| `i18n/` | English and Czech; add a language with one JSON file |

## Credits

Built on [pohunek](https://github.com/zajca/pohunek) and modelled on its
[desktop and Android companions](https://pohunek.dev/surfaces/), for
[Omarchy](https://omarchy.org). MIT licensed; the logo comes from the pohunek
project (see `assets/NOTICE`).
