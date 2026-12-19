# Local AI Agent

A Cline-style coding agent for VS Code / VSCodium that talks to **LM Studio** and any **OpenAI-compatible** server
(OpenAI, vLLM, llama.cpp, Ollama, OpenRouter, LiteLLM, ...).

- Sidebar chat with streaming replies and collapsible "thinking" output
- Model discovery from the server, with loaded/maximum context shown per model
- **Automatic context-window detection** and **tiered automatic context compaction** (see below)
- API keys entered in the UI and stored in VS Code's SecretStorage (OS keychain), never in settings files
- Workspace tools with approvals: read, list, search, write, edit files and run commands, with a diff preview for edits
- **Images** for vision models (attach, paste or drop)
- **Slash commands**: `/code-review`, `/compact`, `/explain`, `/fix`, `/save`, ...
- **Chat history** like Cline's: recent chats on the start screen, a searchable history, and **Open workspace** for the folder a chat ran in
- **Save chats** to a folder of your choice (Markdown or JSON) with your own file name pattern, manually or automatically after every reply
- Cline-style **auto-approve** panel, including web fetching and a separate choice for **git push / GitHub** changes
- Optional **system prompt**, and a choice of **robot icons** (or your own image)

## Install

The newest build and its release notes are in the `releases` folder:

```bash
codium --install-extension releases/local-ai-agent-0.6.1.vsix   # or: code --install-extension ...
```

Then reload every open window (**Developer: Reload Window**). To build it yourself:

```bash
npm install
npm run package          # builds releases/local-ai-agent-<version>.vsix
```

To develop, open this folder and press **F5** ("Run Extension"). `npm test` runs the test suite.

## Workspace trust

The extension uses VS Code's **Workspace Trust**. In a folder you have not trusted, the panel shows *"Do you trust the files in this
folder?"* before anything else:

- **Trust folder** opens VS Code's trust dialog. Once trusted, project rules, skills and session notes are loaded.
- **Continue without trusting** lets you use the agent in **restricted mode**: nothing is loaded from the folder automatically, the
  session notes stay in memory, and every file edit and command needs your approval even if auto-approve is on.

Settings that a cloned repository could abuse (auto-approve, command shell, PATH guard, session notes location, diff preview) can only be
set in your **user** settings; values in a project's `.vscode/settings.json` are ignored. Custom instructions and the chat folder from a
project's settings are ignored until the folder is trusted.

## Rules and skills

**Rules** are instructions added to every request. They are read from:

| Where | Scope |
|---|---|
| `~/.local-agent/rules/*.md` | all your projects (always loaded) |
| `AGENTS.md` in the project root | this project (trusted folders) |
| `.clinerules` (file) or `.clinerules/*.md` (folder): your existing Cline rules keep working | this project (trusted folders) |
| `.local-agent/rules/*.md` | this project (trusted folders) |

Rules are limited to ~12% of the context window (~8% for small windows) and cut off with a warning beyond that; the settings panel shows
their size in tokens. **Skills** are folders with a `SKILL.md` (frontmatter `name` and `description`, then the instructions, plus any
extra files). Only the name and description go into the prompt; the model loads a skill with `load_skill` when it fits the task, so
skills cost almost nothing until used. They are read from `~/.local-agent/skills/<name>/` (always) and, in trusted folders,
`.local-agent/skills/<name>/` and `.claude/skills/<name>/` (a project skill overrides a personal one with the same name).

Rules and skills are re-read at the start of every message, so edits apply immediately. `/rules` lists what is loaded; turn project
rules off with `localAgent.projectRules`.

## First start: setup wizard

The first time the panel opens, a setup wizard asks you to:

1. **Connect a provider**: pick LM Studio, OpenAI, DeepSeek, Z.ai or another OpenAI-compatible server, paste an API key if needed,
   and test the connection. **Start from** lists the connections you saved before: pick one to reuse its address and API key
   instead of typing them again.
2. **Choose models**: the **Act** model, optionally a different **Plan** model, and optionally a **fallback** model (see below).
   "+ Add another provider" lets each role use a different provider, e.g. plan with a cloud model and act with a local one.
3. **Chats and system prompt**: the folder for saved chats, the file name pattern (see *Saving chats*), the format, auto-save, and an
   optional **system prompt**.

Reopen it any time: ⚙ → *Plan / Act / Fallback models…* or *Run the setup wizard*, or the command **Local AI Agent: Setup Wizard**.

## Reusing a connection

Each connection profile keeps its address and API key, so there is nothing to type twice:

- One profile can serve several models: pick a different model for Plan, Act and the fallback from the same provider in the wizard.
- In the wizard, **Start from** reuses a saved connection.
- In ⚙ → Connection, **Duplicate** makes a new profile with the same address and API key (e.g. with a different context window or
  reasoning setting). The key is copied inside VS Code's secret storage; the chat view never sees it.

## System prompt

⚙ → **System prompt** (also in the last step of the setup wizard) holds your own instructions for the model, sent with every request,
e.g. "Reply in English. Use TypeScript strict mode. Never commit without asking." Choose how they are used:

- **Add to the agent's built-in instructions** (recommended): the agent keeps its own guidelines and follows yours as well.
- **Replace the built-in role and guidelines**: your text becomes the role. Environment details, project rules and context-management
  notes are still included, because the tools and compaction depend on them; Plan mode stays read-only.

Stored in `localAgent.customInstructions` and `localAgent.customInstructionsMode`, in your user settings, unless this workspace's
`.vscode/settings.json` already sets them: then that value is the one in use, the panel says so, and changes are saved there. Project
rules (`AGENTS.md`, `.clinerules`) are the place for instructions that belong to one project.

## Icon

⚙ → **Icon** chooses the robot in the activity bar and on the start screen: regular, small, medium, round, tall oval or Pac-Man eyes,
or **Custom image…** for your own SVG or PNG (square, transparent background; the activity bar shows only its shape, in the theme's
colour). VS Code reads the activity-bar icon when the window loads, so a new icon appears there after **Developer: Reload Window**; the
start screen changes at once. The extension rewrites its own `media/icon.svg` for this and restores your choice after updates.

## Plan, Act and Chat modes

Switch with the selector under the input box, or type `/plan` or `/act` (optionally followed by a message).

| Mode | What the model can do | Model used |
|---|---|---|
| **Plan** | Read, list and search files; ask questions; propose a numbered plan. It cannot edit files or run commands. | The Plan model (if "separate Plan model" is on), otherwise the Act model |
| **Act** | Everything: edit files and run commands (with your approval). | The Act model; the fallback model takes over when it keeps making mistakes |
| **Chat** | No tools, for servers or models without tool support. | The Act model |

After a plan, click **Act on this plan** to switch to Act mode and carry it out with the Act model; the whole conversation (including
the plan) is kept. The model dropdown in the header always shows the model of the current mode.

## Mistake detection and the fallback model (Act mode)

While the Act model works, every tool result is checked for mistakes:

- malformed tool arguments or a tool name that does not exist
- `replace_in_file` text that does not match the file, and paths that do not exist (typos)
- shell errors such as "is not recognized", `&&` in Windows PowerShell 5, syntax errors, "command not found"
- repeating the same failing action
- **new errors** VS Code reports in a file right after the agent edited it (these are also sent back to the model so it can fix them)
- damage to the Windows PATH (see below)

Ordinary failures that are part of the work, such as a failing test run, do not count. After the configured number of mistakes in a row
(default 3, or immediately for PATH damage), the **fallback model** takes over the rest of the task: it gets a summary of what went wrong
and is asked to check the files, fix the problems, and finish. The next message goes back to the Act model.

## Windows PATH guard

The agent's commands could permanently break your PATH (the classic cause is `setx PATH "%PATH%;..."`, which cuts the value at 1024
characters and copies the system PATH into the user PATH). To prevent that:

- Commands that permanently change PATH or other environment variables (`setx`, registry edits, `SetEnvironmentVariable`,
  `Set-ItemProperty ...Environment`) **always ask for approval**, even with auto-approve on, and show a warning.
  Changing `$env:PATH` / `set PATH=` for the current command only is fine and is not flagged.
- Before and after every command, the user and system PATH are read from the registry and compared. Harmless additions (an installer
  adding its folder) are only reported. **Damage** (a literal `%PATH%`, truncation at 1024 characters, entries copied from the other PATH,
  several entries removed, the value emptied) is **restored automatically** from the snapshot, the model is told not to touch PATH, and the
  fallback model takes over. The before/after values are written to the *Local AI Agent* output channel.
- Setting `localAgent.windowsPathGuard`: `restore` (default), `warn` (detect only) or `off`.
  Restoring the *system* PATH needs administrator rights; if that fails you are told and the old value is in the output channel.

## Connect to a server

Open the **Local AI Agent** icon in the activity bar, then click **⚙**:

| Field | LM Studio | OpenAI-compatible |
|---|---|---|
| Server type | LM Studio | OpenAI-compatible |
| Base URL | `http://localhost:1234/v1` | e.g. `https://api.openai.com/v1`, `http://localhost:8000/v1` |
| API key | Only if authentication is enabled in LM Studio | Your key |
| Context window | Leave empty (auto) | Leave empty (auto) or enter the exact value |

**Test connection** lists the models without saving. **Save** stores the profile; you can keep several profiles and switch
between them in the dropdown. The key can also be set with the command **Local AI Agent: Set API Key for Active Profile**.

In LM Studio, start the server in the Developer tab. Models can be loaded beforehand or loaded on demand (JIT).

### LM Studio on another computer

1. On the computer running LM Studio: **Developer** tab → **Start Server**, and turn on **Serve on Local Network** in the server settings.
2. Allow LM Studio through that computer's firewall (Windows asks the first time; choose **Private networks**).
3. Here, use that computer's address as the base URL, e.g. `http://192.168.1.50:1234/v1`. The address is shown in LM Studio's
   Developer tab. Give that computer a fixed address (a DHCP reservation in your router), or the profile stops working when it changes.
4. Keep the other computer from going to sleep while you work.

The first LM Studio connection you save replaces the built-in **LM Studio (local)** entry, so no profile points at a server that does
not exist. If you saved one before version 0.4.1, delete the leftover **LM Studio (local)** profile in the connection settings.

### Connection problems

The extension retries network failures by itself:

- Model lists are requested up to 3 times when the connection drops, is refused, or does not answer within 10 seconds. HTTP 502/503/504
  (for example while LM Studio is loading a model) are retried as well.
- A chat request whose connection drops before the server answers is sent again (up to 3 attempts); a notice in the chat says so. Once
  the answer has started streaming, nothing is sent again.
- When the server could not be reached at all, the model list is fetched again in the background after 10 s, 30 s, 1 min and 2 min.
- If `localhost` fails, `127.0.0.1` is tried (a common Windows IPv6/IPv4 mix-up).

Every retry and failure is written to **Output → Local AI Agent**; check there when something looks wrong. In the setup wizard, a model
picker that could not load its list shows **Try again**.

### Cloud providers (presets)

Pick a **Provider** at the top of the connection settings to fill everything in; the **Get an API key** link opens the provider's key page.

| Preset | Base URL | Notes |
|---|---|---|
| OpenAI (ChatGPT models via the API) | `https://api.openai.com/v1` | Needs an OpenAI API key; billed per token, separately from ChatGPT Plus/Pro. Image, audio, realtime and other non-chat models are hidden from the model list. |
| DeepSeek | `https://api.deepseek.com` | `deepseek-flash`, `deepseek-v4-pro` (1M-token context). Reasoning is sent back automatically, as DeepSeek requires when tools are used. |
| Z.ai GLM (pay-as-you-go API) | `https://api.z.ai/api/paas/v4` | GLM-5.x models; reasoning is sent back (preserved thinking). |
| Z.ai GLM Coding Plan | `https://api.z.ai/api/coding/paas/v4` | Uses a GLM Coding Plan subscription, which Z.ai supports in coding tools such as Cline. |

These providers' model lists do not report context sizes, so the preset assumes one (1M for DeepSeek, 128K otherwise); if the server
reports an overflow, the real limit is learned automatically. Enter an exact **Context window** in the profile to override it, or a
lower one to cap the cost of each request. If a model you want is missing from the list, choose **Enter a model name…** in the model
dropdown. If any other server rejects a request because `reasoning_content` was not sent back, the extension switches it on and retries.

Claude: Anthropic does not allow third-party tools to use Claude Pro/Max subscription logins; use the official Claude Code extension
for your subscription.

## How the context window is detected

In order of priority:

1. The **Context window** value in the profile, if you set one.
2. **LM Studio**: the context length the model is *currently loaded with* (`/api/v1/models` → `loaded_instances[].config.context_length`,
   falling back to `/api/v0/models`). This is re-checked at every message, so reloading a model with a different context in LM Studio is picked up.
3. A limit **learned from an error**: when the server rejects a request because the prompt is too long, the limit in the error message
   (e.g. "maximum context length is 8192", "context length of only 4096", `n_ctx`) is remembered for that model.
4. Context fields in the server's `/models` list (`context_length`, `max_model_len`, `context_window`, ...) or llama.cpp's `/props`.
5. The model's maximum context. For LM Studio models that are not loaded yet, the smaller of the maximum and the default is used,
   because LM Studio usually loads models with less than their maximum.
6. The **Default Context Window** setting (8192).

The meter under the model picker shows the estimated prompt size, the window, the compaction threshold mark and where the window came from.

## How compaction works

Token usage is anchored on the real `prompt_tokens` the server reports (requested with `stream_options.include_usage`) plus an estimate for
anything added since. The estimate is calibrated against the server's numbers.

Before every request, if the prompt reaches the threshold (default **80%**, and never later than the window minus room for the reply),
the conversation is compacted in up to three tiers, cheapest first:

1. **Pruning, no model call.** When a newer complete copy of a file is in the conversation (a full `read_file` or a `write_file`),
   earlier copies are replaced by a one-line note; old command, search and listing output keeps only its start and end; images in
   older messages are dropped. Coding agents re-read the same files constantly, so this alone often frees enough room. If the prompt
   drops below 70% of the threshold, compaction stops here.
2. **In-context summary (prompt-cache reuse).** The summary is requested as the next turn of the *exact* prompt the server just processed
   (same system prompt, tools and messages). LM Studio and llama.cpp reuse their KV cache for that prefix, so only the summary is
   generated instead of re-reading most of the window; the OpenAI API applies prompt-caching discounts the same way.
3. **Transcript summary.** If there is no room for tier 2 (or after an overflow error), older messages are rendered as a transcript and
   summarized in chunks; the previous summary is folded in incrementally rather than re-summarizing everything.

The most recent messages that fit in about half of the remaining budget are always kept verbatim (a tool call is never separated from its
result). The summary and your original request are placed at the start of the first kept message, **not** in the system prompt, so the system
prompt and tool definitions stay byte-identical for the whole session and remain cached by the server even after compaction.

If the server still reports an overflow, the agent learns the real limit, compacts more aggressively and retries (up to twice). If the model
cannot write a summary, a basic summary (your requests and the list of tool calls) is used. Compact at any time with the **Compact** link or
`/compact [what to focus on]`.

## Small context windows, e.g. 32K (experimental)

At 32K tokens most of the context goes to file contents and command output, not conversation. Besides compaction, these techniques
keep that from piling up. They switch on automatically for windows of 48K tokens or less (`localAgent.smallContextMode`: `auto`,
`on`, `off`); the new tools are available in every mode.

- **Output offloading (`read_output`)**: long command, search and listing output is replaced by a short, line-numbered excerpt
  (for commands: the first lines, the last lines, and every line that looks like an error or warning). The full text is kept outside
  the context with an id; the model fetches line ranges or regex matches with `read_output`. The chat still shows the full output.
- **Outlines instead of whole files**: reading a large, structured file returns its outline (functions, classes with line numbers,
  from the language extension or by pattern) plus the first lines; the model then reads only the ranges it needs. `read_file` also has
  an `outline` option, and `find_symbol` finds definitions through VS Code's symbol search.
- **Observation masking**: when compacting, every tool result except the three most recent is replaced by a one-line note (re-read the
  file, or `read_output <id>` for command output). A 2025 study of coding agents (JetBrains, "The Complexity Trap") found this simple
  technique about as effective as model-written summaries at lower cost; here it runs before any summary is requested.
- **Archive and `recall`**: messages removed by a summary are archived; the model can search them by keywords with `recall`, so
  compaction no longer loses details permanently.
- **Pinned plan**: the plan from Plan mode is kept word for word in the summary block through every compaction.
- **Tighter budgets**: tool output is limited to ~12% of the window (25% otherwise) and tool descriptions are shortened.

## Session notes file

The model keeps notes about the task with `update_task_notes` (goal, plan steps and their status, key facts, files changed). They are
saved to **`.local-agent/session-notes.md`** in the workspace (setting `localAgent.sessionNotesFile`; empty = in memory only), and:

- after **every compaction** the agent re-reads the file and puts the notes back in front of the model: pinned in the summary block,
  or re-added after a pruning-only compaction when they are no longer visible (or you changed the file);
- if the model has not written notes yet, the first compaction reminds it to;
- a **new task starts with the notes of the previous session** (marked as possibly outdated), so work can continue across tasks and
  VS Code restarts.

You can read or edit the file at any time (`/notes` opens it). The agent only uses notes it wrote itself or that you approved: it keeps
a fingerprint of them in VS Code's storage (not in the folder). If the file was changed outside the agent, or came with a cloned
repository, a notice asks you to check it and click **Use these notes**; until then it is ignored. In untrusted folders the notes are
kept in memory only.

## Images

Click **Image**, paste with **Ctrl+V**, or hold **Shift** while dropping image files on the input box. Up to 6 images per message;
large images are scaled down to 1568 px on the long side before sending (vision models downscale anyway). Images are sent in the OpenAI
vision format (`image_url` content parts), which LM Studio vision models (Qwen2.5-VL, Gemma 3, LLaVA, ...) accept. If LM Studio says the
selected model has no vision support, a warning is shown.

## Queueing messages

You can keep typing while the agent works: **Send** turns into **Queue** (Enter works too), and the message waits in a list above the
input box. Queued messages run in order as soon as the agent is done, each as a normal message (slash commands included; a queued
`/new` starts a new chat for the messages after it). Click a queued message to move it back into the input box, images included, and
edit it, or ✕ to remove it; a message that cannot be queued (more than 20) also goes back into the input box. **Stop** and errors pause
the queue, so it does not keep sending after you stepped in or into a server that is down; so does a message that cannot run yet (no
model selected, history locked). **Resume** (or sending a new message) continues it. **New task** and opening another chat clear it.
While a slash command such as `/code-review` prepares its prompt, the agent counts as busy: messages sent meanwhile are queued and
**Stop** works.

## Copying

Select any text in the chat and press **Ctrl+C** (or use the right-click menu). A single line is copied without its line break, so a
command pasted into a terminal waits for Enter instead of running at once. Code blocks have a **Copy** button, and `run_command` cards
have one for the command; their *Details* show the command as plain text (the arguments below it are JSON, with escaped quotes).

## Slash commands

Type `/` in the input box for a menu (arrow keys and Tab/Enter to pick).

| Command | What it does |
|---|---|
| `/code-review [path or focus]` | Reviews your uncommitted changes (`git diff HEAD` plus untracked files), or the given file/folder. Findings are ranked by severity with file:line and a fix. |
| `/explain [path]` | Explains the selected code, the active file, or the given file. |
| `/fix [path]` | Sends the errors and warnings VS Code reports for the active (or given) file and asks the agent to fix them. |
| `/compact [focus]` | Compacts the context now; optional text tells the summary what to focus on. |
| `/save [file name]` | Saves the chat to the chat folder. |
| `/plan [message]`, `/act [message]` | Switch to Plan or Act mode, optionally sending a message. |
| `/notes` | Open the session notes file. |
| `/rules` | Show (and reload) the loaded rules and skills. |
| `/new`, `/mode plan\|act\|chat`, `/settings`, `/help` | New task, switch mode, open connection settings, list commands. |

## Chat history

Every chat is kept in the history automatically after each reply, together with the folder or `.code-workspace` it ran in. You do not
need to save anything for this.

- The start screen ("What can I do for you?") lists the three most recent chats; **View all** (or the clock icon in the view's title
  bar, or the command **Local AI Agent: Chat History**) opens the full history with search and an *Only chats from this workspace* filter.
- Click a chat to open it in this window and continue where it left off. A chat from another workspace shows a note, because file paths
  and commands now refer to the folder open here. A chat stays filed under the workspace it was started in.
- **Open workspace** opens the chat's folder or workspace (in a new window when this one already has a folder open) and resumes the chat
  there, with the chat view shown. It is greyed out when that folder no longer exists. (For this the extension starts with every window;
  it does not contact any AI server until you open its view.)
- **Delete** asks for a second click; **Delete all chats…** keeps the chat that is open. Deleting the open chat keeps it on screen, and it
  only comes back to the history if you continue it.

Chats are stored in the extension's global storage on this computer: one small index file and one session file per chat, so several
VS Code windows never overwrite each other's history. If two windows continue the same chat, the second one is saved as a separate copy
with its own auto-save file. `localAgent.chatHistory.maxEntries` (default 300; 0 = off) limits how many chats are kept.

### Encrypting the history with a passphrase

⚙ → **Chat history encryption** → **Encrypt with a passphrase…** (or the checkbox in the last step of the setup wizard) works like a
password-protected 7-Zip archive with "encrypt file names": every saved chat, the history list (titles, workspaces) and the chat each
workspace keeps open are encrypted with AES-256-GCM, and only your passphrase opens them.

- The passphrase (at least 8 characters) is typed into VS Code's own password box and never stored. It unlocks a random 256-bit key
  that encrypts the chats; the key is derived from the passphrase with scrypt, so guessing is slow. Changing the passphrase is instant
  (only that key is re-protected). Every file is authenticated: an edited or swapped file, or a plain-text file put in place of an
  encrypted one, is refused, not shown. (A chat that could not be encrypted when you turned encryption on, for example because another
  program held the file, stays readable and is encrypted the next time it is saved.)
- When VSCodium starts, the chat view shows a lock screen until you **Unlock…**. **Lock now** locks this window again.
- **Remember the passphrase on this computer** (off by default) keeps the unlocked key in VS Code's secret storage, which Windows
  protects with your login (DPAPI), so you are not asked again on this PC. Convenient, but then anything running as your Windows user
  could open the chats, as it could open your API keys.
- **There is no recovery**: without the passphrase (or a remembered key) the chats cannot be decrypted by anyone. **Forgot the
  passphrase?** on the lock screen deletes the encrypted history so you can start over.
- **Turn off encryption…** asks for the passphrase and stores the chats as plain text again. The key is only deleted once every chat is
  readable without it: if a file cannot be decrypted (in use by another program or window), encryption stays on and nothing is lost.
  Other open windows switch to plain text while this runs.
- Not covered: chats you save as files (Save, auto-save), which stay readable on purpose; and copies VSCodium or Windows wrote before
  encryption was turned on (overwritten files can linger on disk until the space is reused).

## Saving chats

Click **Save** (or the save icon in the view's title bar, or `/save`). Choose the folder (**Browse…** or type a path: relative paths are
inside the workspace, `~` is your home folder) and a file name; leave the name empty to use the generated one shown in the box, e.g.
`chat-2026-12-18-1432-fix-the-parser.md`. **Markdown** is a readable transcript (tool calls and thinking in collapsible sections);
**JSON** also contains the exact conversation sent to the model. API keys are never written.

Generated names follow `localAgent.chatFileNameTemplate` (default `chat-{date}-{time}-{title}`; also set in the setup wizard).
Placeholders: `{date}` (2026-12-18), `{time}` (1432), `{title}` (first words of the task), `{workspace}` (folder name).

Tick **Automatically save this chat after every reply** to auto-save: each chat session gets its own file in the folder, updated after
every reply; **New task** starts a new file. If you save manually while auto-save is on, later replies keep updating the file you chose.
The folder, format and auto-save switch are remembered (`localAgent.chatSaveFolder`, `localAgent.chatSaveFormat`, `localAgent.autoSaveChat`).

## Tools and approvals

| Tool | What it does | Approval |
|---|---|---|
| `read_file`, `list_files`, `search_files`, `find_symbol` | Read-only access to the workspace (outlines for large files) | Auto-approved by default |
| `read_output`, `recall`, `update_task_notes` | Shortened outputs, the compaction archive, and the session notes | No approval needed |
| `write_file`, `replace_in_file` | Create/overwrite files, exact-text edits | Asks, with a diff in the editor |
| `run_command` | Runs a shell command (PowerShell 7 → Windows PowerShell → cmd on Windows) | Asks |
| `fetch_url` | Downloads a web page (HTML becomes text with links) or other text, up to 5 MB, for docs and issues | Asks |

### Auto-approve

The **Auto-approve** bar above the input box shows what runs without asking; click it to change:

| Switch | Covers |
|---|---|
| Read files | `read_file`, `list_files`, `search_files`, `find_symbol` inside the workspace (on by default) |
| Edit files | `write_file`, `replace_in_file` inside the workspace |
| Execute commands | `run_command` |
| Fetch web content | `fetch_url` |
| Git push / GitHub | **Ask every time** (default), **Auto-approve** or **Block**, whatever *Execute commands* says |

*Git push / GitHub* covers `git push` and GitHub CLI commands that publish or change things: `gh pr create/merge/close/comment/…`,
`gh release create/upload/delete`, `gh repo create/delete/…`, `gh issue create/comment/…`, `gh workflow run`, and `gh api` with a writing
method or fields (GraphQL only for mutations). The command line is parsed, so pushes are found inside chains (`git commit -m x && git push`),
behind shell keywords and wrappers (`if …; then git push; fi`, `sudo -u me git push`, `timeout 60 git push`), by full path
(`"C:\Program Files\Git\cmd\git.exe" push`), in `"$(…)"`, and through `cmd /c`, `pwsh -Command`, `bash -c` and `iex`, while words inside
quoted arguments (`git commit -m "fix git push"`) are not mistaken for commands. With **Block** the command is not run and the model is
told to leave publishing to you.

**Auto-approve** only covers a plain push: the whole command line is one `git push …` or `gh …` call, with the program written as just
`git` or `gh`, no `VAR=` prefix or wrapper, no git options that run other programs (`-c`, `--exec-path`, `--receive-pack`, `--exec`)
and no command substitution (`$(…)`, `${…}`, backticks, `@(…)`), even inside quotes. Anything else, such as `rm -rf src && git push`,
`./git push` or `npx git push`, follows *Execute commands*. With cmd.exe as the command shell nothing is auto-approved this way, because
cmd runs a `git.bat` from the current folder before the real git. Pushes made inside scripts the agent runs (e.g. `./deploy.sh`) cannot be
recognized.

Always asked, whatever the switches say: files outside the workspace, commands that change the Windows PATH, web addresses on this computer
or your local network (so a web page cannot make the agent probe your LAN), and everything in an untrusted folder. For web addresses the
check covers the name (including `localhost.` and LAN names) before asking, then, only after you approved, what the name resolves to (a
look-up already sends the name out, so it never happens for a fetch you reject), and every redirect: a public page that redirects into
your network asks again. Time spent deciding does not count against the 20-second limit of each request.

Rejecting an action stops the agent; rejecting with feedback passes the feedback to the model and lets it continue. **Chat** mode sends no
tools, for models or servers without tool support. Tool calls that a model writes as text (`<tool_call>{...}</tool_call>`) are recovered
automatically.

## Settings

All settings are under `localAgent.*` (Settings → Extensions → Local AI Agent): mode (plan/act/chat), compaction on/off and threshold,
default context window, max output tokens, temperature, auto-approval (including web fetching and git push), diff preview, checking for new
errors after edits, the Windows PATH guard, max tool steps per message, command timeout, command shell, chat saving and file name pattern,
chat history size, the system prompt, and the icon. The Plan/Act/fallback model choices are stored with your connection profiles (change
them in the setup wizard).

## Limitations

- One active task per window; earlier chats are in the chat history. Saved chat *files* are for reading and archiving; continue a chat
  from the history instead.
- Token counts are estimated between server responses (images count as ~1000 tokens each until the server's usage numbers calibrate the estimate),
  so the meter is approximate until the first reply of a task.
- Prompt-cache reuse (compaction tier 2) depends on the server; it works with LM Studio and llama.cpp's default prompt caching.

## License

MIT, see [LICENSE](LICENSE). Copyright (c) 2026 Marshall Wagner.
