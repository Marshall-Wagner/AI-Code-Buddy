# AI Code Buddy

A coding agent for VS Code and VSCodium, in the style of Cline. It works with LM Studio and any server that speaks the OpenAI API, whether that server runs on your own machine, on another computer on your network, or in the cloud (OpenAI, DeepSeek, Z.ai, OpenRouter, vLLM, llama.cpp, Ollama and others).

What it does:

- Chat in the sidebar, with streaming replies, collapsible reasoning output and the model's speed in tokens per second
- Read, search and edit files and run commands, asking for your approval first unless you allow it
- Plan, Act and Chat modes, each with its own model if you want
- Detect each model's context window and compact the conversation before it fills up
- Make small context windows (around 32K) usable with output offloading, file outlines and summaries
- Keep a chat history, optionally encrypted with a passphrase, and back everything up to one file
- Estimate what each chat costs, in the currency you choose, with prices from the provider or ones you enter
- Handle images for vision models, slash commands such as /code-review and /fix, and saving chats as Markdown or JSON
- Store API keys in VS Code's secret storage, never in settings files

## Install

Download ai-code-buddy-1.4.4.vsix from the Releases page and install it:

    codium --install-extension ai-code-buddy-1.4.4.vsix   # or: code --install-extension ...

Then reload every open window with Developer: Reload Window.

### Upgrading from a version before 1.0

Version 1.0 gave the extension its own ID (marshall-wagner.ai-code-buddy) and setting names (aiCodeBuddy.\*). Before that it was local.local-ai-agent, and until 0.6.1 it was called Local AI Agent. VSCodium treats the new ID as a separate extension that starts empty, so move your data over with a backup:

1. In the old version, 0.9.0 or later, open the settings panel (⚙) and click Export backup. Choose to include your API keys if you want them moved too.
2. Install 1.0 and reload the window.
3. In the setup wizard, click "Restore from a backup", or use Import backup in the settings panel, and pick the file.
4. Uninstall the old version (its name in the Extensions list is also AI Code Buddy, with the ID local.local-ai-agent).

Your own settings are copied to the new names automatically the first time 1.0 starts. If a project has settings of its own in .vscode/settings.json, you're asked whether to copy those too. Rules, skills and session notes in .local-agent folders keep working; new ones go into .ai-code-buddy folders.

To build it yourself:

    npm install
    npm run package    # writes releases/ai-code-buddy-VERSION.vsix

Press F5 in this folder to run a development copy, and run npm test for the tests.

## Getting started

The first time you open the panel, a setup wizard takes you through three steps:

1. Connect a provider. Pick LM Studio, OpenAI, DeepSeek, Z.ai or another OpenAI-compatible server, add an API key if it needs one, and test the connection. If you've saved connections before, you can choose one under "Start from" instead of typing the address and key again.
2. Choose models. Pick the Act model, and optionally a different Plan model and a fallback model (see below). "Add another provider" lets each role use a different provider, for example a cloud model for planning and a local one for the work.
3. Chats and system prompt. Set the folder and file name pattern for saved chats, turn on auto-save if you like, and optionally add a system prompt or encrypt the chat history.

You can run the wizard again from the settings panel (⚙) or with the command "AI Code Buddy: Setup Wizard".

## Connecting to a server

Open the AI Code Buddy view in the activity bar and click ⚙.

| Field | LM Studio | OpenAI-compatible |
|---|---|---|
| Server type | LM Studio | OpenAI-compatible |
| Base URL | http://localhost:1234/v1 | For example https://api.openai.com/v1 or http://localhost:8000/v1 |
| API key | Only if you turned on authentication in LM Studio | Your key |
| Context window | Leave empty to detect it | Leave empty to detect it, or enter the exact value |

Test connection lists the models without saving anything, and Save stores the profile. You can keep several profiles and switch between them from the dropdown at the top of the panel. Duplicate copies a profile together with its API key, which is useful when you want the same server with, say, a different context window. The key is copied inside VS Code's secret storage and never passes through the chat view.

In LM Studio, start the server from the Developer tab. Models can be loaded in advance or on demand.

### LM Studio on another computer

1. On the computer running LM Studio, open the Developer tab, start the server and turn on "Serve on Local Network".
2. Let LM Studio through that computer's firewall. Windows asks the first time; allow it on private networks.
3. Use that computer's address as the base URL, for example http://192.168.1.50:1234/v1. LM Studio shows the address in the Developer tab. Give the computer a fixed address (a DHCP reservation in your router), or the profile will stop working when the address changes.
4. Keep that computer from going to sleep while you work.

The first LM Studio connection you save replaces the built-in "LM Studio (local)" profile. If you set things up before version 0.4.1, you may still have that profile and can delete it in the connection settings.

### Connection problems

Network failures are retried automatically. Model lists are requested up to three times if the connection drops, is refused or doesn't answer within 10 seconds, and 502, 503 and 504 responses (LM Studio sends these while it loads a model) are retried as well. If the server can't be reached at all, the model list is fetched again in the background after 10 seconds, 30 seconds, one minute and two minutes. When localhost fails, 127.0.0.1 is tried, which gets around a common IPv4/IPv6 problem on Windows.

A chat request has no time limit once it's connected, because a server can take a long time before it starts answering: when it loads a model, reads a long prompt, or works on requests from other windows or other users first. Several requests to the same LM Studio model at once are fine; each one waits its turn, or LM Studio answers them side by side if parallel requests are turned on there. While nothing has arrived yet, the cursor of the reply says "Thinking…", and after 10 seconds the reply shows how long it has waited. Once the model writes, the cursor shows how fast, for example "35 tokens/s", counted from its first token, and whether it is writing its thinking, a tool call or the answer. Only the connection itself has to open within 30 seconds, and a request is given up if nothing at all arrives for 30 minutes.

A chat request is sent again, up to six times with waits of about 1, 2, 4, 8 and 16 seconds, when:

- the connection fails before the reply starts (refused, reset, closed, or not opened in time)
- the server or a proxy in front of it is busy or fails (HTTP 429, 500, 502, 503, 504 and 520 to 524), or says the model is still loading
- the reply breaks off in the middle, because the connection closes or LM Studio stops the model while it answers ("server is shutting down"). What arrived of that reply is dropped, a notice says so, and the reply starts over. This happens at most twice per reply.

If LM Studio splits a model's context between parallel requests, so that each request gets only part of it, the notice about the smaller context limit says so.

Retries and errors are logged under Output > AI Code Buddy. In the setup wizard, a model list that failed to load has a "Try again" link.

### Cloud providers

Choosing a provider at the top of the connection settings fills in the rest, and "Get an API key" opens the provider's key page.

If a connection with an API key uses http:// to a server on the internet, saving or testing it warns you: the key and everything you send would travel unencrypted. Addresses on your computer, your local network and Tailscale are not warned about.

| Provider | Base URL | Notes |
|---|---|---|
| OpenAI | https://api.openai.com/v1 | Needs an OpenAI API key, billed per token and separately from a ChatGPT subscription. Image, audio and other non-chat models are hidden. |
| DeepSeek | https://api.deepseek.com | deepseek-flash and deepseek-v4-pro, with 1M tokens of context. Reasoning is sent back automatically, which DeepSeek requires when tools are used. |
| Z.ai GLM (pay as you go) | https://api.z.ai/api/paas/v4 | GLM-5.x models. Reasoning is sent back. |
| Z.ai GLM Coding Plan | https://api.z.ai/api/coding/paas/v4 | For a GLM Coding Plan subscription. |

These providers don't report context sizes, so the extension assumes one: 1M for DeepSeek and 128K for the others. If the server rejects a request as too long, the real limit is taken from the error message. You can also enter an exact context window in the profile, or a lower one to keep each request cheaper. If a model is missing from the list, choose "Enter a model name…" in the model dropdown.

Claude Pro and Max subscriptions can't be used here, because Anthropic doesn't allow third-party tools to sign in with them. Use the official Claude Code extension for those.

## Modes

Switch modes with the mode button under the input box, which opens a small menu above it, or type /plan or /act, optionally followed by a message.

| Mode | What the model can do | Model used |
|---|---|---|
| Plan | Read and search files, ask questions and propose a plan, without changing anything | The Plan model if you set one, otherwise the Act model |
| Act | Everything, including editing files and running commands, with your approval | The Act model, or the fallback model when the Act model keeps making mistakes |
| Chat | Nothing, for models or servers without tool support | The Act model |

After a plan, "Act on this plan" switches to Act mode and carries it out, keeping the whole conversation.

Each VS Code window keeps its own mode. A window opens in the mode you used last (the aiCodeBuddy.mode setting), and switching in one window doesn't change the others.

### Fallback model

In Act mode, each tool result is checked for mistakes: invalid tool calls, edits that don't match the file, paths that don't exist, shell errors such as "command not found", repeating an action that already failed, repeating the same call with the same result for the third time, new errors VS Code reports in a file the agent just edited (these are also passed back to the model so it can fix them), and damage to the Windows PATH. A failing test run doesn't count, since that's part of normal work. After a set number of mistakes in a row, three by default or right away for PATH damage, the fallback model takes over the rest of the task with a summary of what went wrong. Your next message goes back to the Act model.

### Windows PATH guard

A badly written command can permanently break the Windows PATH. The classic example is setx PATH "%PATH%;...", which cuts the value off at 1024 characters and copies the system PATH into the user PATH. To guard against this:

- Commands that permanently change PATH or other environment variables (setx, registry edits, SetEnvironmentVariable) always ask for approval, even with auto-approve on. Changing $env:PATH or set PATH= for a single command is fine.
- The user and system PATH are read from the registry before and after each command. New entries are simply reported. Damage, such as a literal %PATH%, a cut-off value, entries copied from the other PATH or entries removed, is undone automatically and the fallback model takes over. Both values are written to the output channel.
- aiCodeBuddy.windowsPathGuard can be restore (the default), warn or off. Restoring the system PATH needs administrator rights. If that fails, you're told, and the old value is in the output channel.

## Context management

### Detecting the context window

The extension uses the first of these that's available:

1. The context window you set in the profile.
2. For LM Studio, the context length the model is currently loaded with. This is checked again with every message, so a model you reload with a different setting is picked up.
3. A limit learned from an error, when the server rejected a prompt as too long and said what its limit is.
4. Context information in the server's model list, or llama.cpp's /props.
5. For LM Studio, the context length the model was last loaded with, while LM Studio reports it as not loaded. That happens for a moment while a model is being reloaded or after LM Studio's engine restarts, and the model comes back with the same setting. A limit learned from an error after that point takes precedence.
6. The model's maximum context. For LM Studio models that have never been seen loaded, the smaller of that and the default is used, because LM Studio usually loads models with less than their maximum.
7. The default context window setting (8192).

The meter under the model picker shows the estimated prompt size, the window size, where compaction will start and where the window size came from.

### Compaction

Token counts are based on the prompt size the server reports, plus an estimate for anything added since. When the prompt reaches the threshold (80% of the window by default), the conversation is compacted in up to three steps, cheapest first:

1. Pruning, with no model call. When a newer copy of a file is in the conversation, older copies are replaced by a short note. Old command and search output is cut down to its first and last lines, and old images are dropped. Coding agents re-read the same files a lot, so this often frees enough space by itself.
2. A summary requested as the next turn of the prompt the server just processed. LM Studio and llama.cpp reuse their cache for that, so the summary is quick, and OpenAI's prompt caching applies too.
3. If there's no room for that, older messages are summarized in chunks, building on the previous summary.

The most recent messages are always kept as they are. The summary goes into the first kept message rather than the system prompt, so the system prompt and tool definitions stay the same for the whole session and remain cached on the server.

If the server still says the prompt is too long, the agent learns the real limit, compacts further and tries again. You can compact at any time with the Compact link, or with /compact followed by what the summary should focus on.

### Small context windows

With a 32K window, file contents and command output fill most of the space. These extra measures switch on automatically for windows of 48K tokens or less. You can set them to Auto, Always on or Off in the settings panel (⚙) under Context management, or with aiCodeBuddy.smallContextMode (Small Context Mode in VS Code's settings). The line under the context meter says "small-context mode" while they're active.

- Long command, search and listing output is replaced by a short excerpt with line numbers: the first and last lines, plus any line that looks like an error. The full output is kept aside, and the model can read parts of it with read_output. The chat still shows all of it.
- Reading a large file returns an outline of its functions and classes with line numbers, and the model then reads only the parts it needs. find_symbol finds definitions through VS Code's symbol search.
- When compacting, older tool results are replaced by a short note: the first lines of the result and how to see it again. Results from the recent part of the conversation, and always the three most recent, stay as they are, so the model doesn't lose track of what it just found. A manual /compact hides everything but the three most recent. A 2025 JetBrains study of coding agents found this about as effective as summaries, at a lower cost.
- Messages removed by a summary are archived, and the model can search them with recall.
- The plan from Plan mode is kept word for word through every compaction.
- Tool output and tool descriptions are kept shorter.

### Session notes

The model keeps notes on the task with update_task_notes: the goal, the plan and how far along it is, important facts and the files it changed. They're saved to .ai-code-buddy/session-notes.md in the workspace. The setting is aiCodeBuddy.sessionNotesFile; leave it empty to keep the notes in memory only. A project that already has .local-agent/session-notes.md from before 1.0 keeps using that file. After each compaction the notes are put back in front of the model, and a new task starts with the notes from the previous one, so work can carry on across tasks and restarts.

You can read or edit the file at any time, and /notes opens it. The agent only uses notes it wrote itself or that you approved. If the file was changed outside the agent, for example because it came with a cloned repository, a notice asks you to check it first. In untrusted folders the notes stay in memory.

## Rules and skills

Rules are instructions added to every request. They're read from:

| Location | Applies to |
|---|---|
| ~/.ai-code-buddy/rules/\*.md | All your projects |
| AGENTS.md in the project root | This project, in trusted folders |
| A .clinerules file or .clinerules/\*.md | This project, in trusted folders (existing Cline rules work as they are) |
| .ai-code-buddy/rules/\*.md | This project, in trusted folders |

Rules can take up to about 12% of the context window (8% for small windows) and are cut off with a warning beyond that. The settings panel shows how many tokens they use.

A skill is a folder with a SKILL.md file: a name and description in the frontmatter, then the instructions, plus any other files it needs. Only the name and description go into the prompt, and the model loads a skill with load_skill when the task calls for it, so unused skills cost almost nothing. Skills are read from ~/.ai-code-buddy/skills/NAME/ and, in trusted folders, from .ai-code-buddy/skills/NAME/ and .claude/skills/NAME/. A project skill replaces a personal one with the same name.

Before version 1.0 these folders were called .local-agent. Where no .ai-code-buddy folder exists, the .local-agent one is still read; once you create .ai-code-buddy, only that one is used.

Rules and skills are read again before each message, so changes apply right away. /rules shows what's loaded, and aiCodeBuddy.projectRules turns project rules off.

## Workspace trust

The extension follows VS Code's Workspace Trust. In a folder you haven't trusted, the panel first asks whether you trust it. "Trust folder" opens VS Code's trust dialog, and once the folder is trusted, its rules, skills and session notes are loaded. "Continue without trusting" lets you use the agent in restricted mode: nothing is loaded from the folder, session notes stay in memory, and every edit and command needs your approval, even with auto-approve on.

Settings a cloned repository could misuse, such as auto-approve, the command shell, the PATH guard, the session notes location and the diff preview, can only be set in your user settings, so a project's .vscode/settings.json can't change them. A project's system prompt and chat folder settings are ignored until you trust the folder.

## Tools and approvals

| Tool | What it does | Approval |
|---|---|---|
| read_file, list_files, search_files, find_symbol | Read the workspace (large files as an outline) | Automatic by default |
| read_output, recall, update_task_notes | Shortened output, the compaction archive and session notes | Not needed |
| write_file, replace_in_file | Create, overwrite or edit files | Asks, and shows a diff in the editor |
| run_command | Run a shell command (on Windows: PowerShell 7, then Windows PowerShell, then cmd) | Asks |
| start_process, read_process, stop_process | Start a program that keeps running, such as a dev server, follow its output, and stop it | Starting asks like a command; the others don't ask |
| fetch_url | Download a web page as text, or another text file, up to 5 MB | Asks, except pages of programs the agent started |
| check_page | Open a web page in a hidden browser, click and type in it, and report its text, controls, errors and failed requests | Like fetch_url; an HTML file in the workspace like reading a file |
| inspect_app | List the texts and controls of an Android app (through adb) or a Windows window; on Android, tap and type first | Like a command; a screenshot asks every time |

Rejecting an action stops the agent. If you add feedback when you reject, the model gets it and carries on. Tool calls that a model writes out as plain text instead of a proper tool call are picked up as well.

If you edit a file while a change to it waits for your approval, or another program changes, creates or deletes it meanwhile, approving writes nothing, so your edits stay. The agent is told why and reads the file again before it makes the change.

### Commands that keep running

A command is stopped after 120 seconds (the aiCodeBuddy.commandTimeoutSeconds setting). While one runs, its card has two buttons:

- Stop command stops it. The agent gets the output so far and carries on with the task.
- Continue while running leaves it running in the background, for example a server the agent just started, and the agent carries on.

Either way, queued messages go out after that step as usual.

Sometimes the shell finishes but a program it started keeps running and holds the output open, such as a server started with & in bash, or a Java server piped into Select-Object -First 5 in PowerShell. The step then ends two seconds after the shell does. The program is left running, and the agent is told its name, its process ID and how to stop it. Programs left running are stopped when VS Code closes, the way the terminal stops its programs when it closes.

So is everything else the agent started, including a command that is still running at that moment. If VS Code crashes, or ends the extension without letting it shut down, a small watchdog process does it instead. The watchdog starts with the first program the agent runs, ends a minute after the last one stops, and only stops programs the agent started.

### Programs that keep running

For a dev server, a file watcher or an app it wants to try, the agent uses start_process instead of run_command. The program runs in the background under a name, such as web, and the step waits until it's ready: until a given text appears in its output, such as "Local:", until a given port accepts connections, or, with neither, until it prints an address on your computer. The wait ends after 60 seconds (10 without a text or a port) or when the program ends, and the agent gets the first output either way. Starting a program asks like any other command and follows the Execute commands setting. While it starts, its card has the Stop command and Continue while running buttons.

read_process shows what a program printed since the agent last looked, and can first wait for a text, such as "compiled" after a change. stop_process stops a program and everything it started. At most five run at once.

The agent can open the pages of a program it started with fetch_url without asking, although addresses on your computer otherwise always ask. This only covers ports that program really listens on, checked against the system's list of open ports, and it doesn't apply in an untrusted folder. Other addresses on your computer still ask.

While programs run, a bar above the input box lists them with their addresses. Output opens what a program printed in an editor tab, and Stop stops it. The agent is told with its next step when you stop a program or when one crashes. Programs keep running when you start a new task, and the agent is told about them then. They stop when VS Code closes.

### Checking that a UI works

check_page opens a page in a hidden Microsoft Edge or Google Chrome, with a fresh profile in a temporary folder, never your own. Unlike fetch_url, the page's JavaScript runs. The agent gets the page's errors and console messages, requests that failed (with their HTTP status), the visible text, and the buttons, links and fields on the page with a way to find each again. It can click, fill in fields, pick from dropdowns, press keys, wait for a text and go to other pages of the same site first, and the report says how each step went. It can also open an HTML file from the workspace, use a phone-sized window, and take a screenshot. A public page can't reach your computer or local network from that browser; the pages of your own servers can, since their APIs often run there.

inspect_app looks at a running app. On Android it uses adb, found in ANDROID_HOME, the default Android SDK folder or PATH, or set with aiCodeBuddy.adbPath. It lists what is on the screen with its position and id, and can tap by text, id or position, type, press keys such as Back, swipe, wait and start an app first. On Windows it lists a window's controls through UI Automation, found by part of its title or by its program name, or lists the open windows. Some programs, for example many Java and game windows, don't describe their controls; a screenshot helps there.

Screenshots from check_page and inspect_app go to the model only if it accepts images. With the aiCodeBuddy.screenshots setting on auto (the default), that means LM Studio says the model does; always sends them to any model, and never turns them off. A screenshot shows only the page, the Android screen or that one window, never the rest of your desktop. A screenshot of an Android screen or a Windows window asks every time, and so does any screenshot that would go to a provider outside your computer and network. The tool card shows the screenshot that was sent.

For lasting checks, the agent is told to write real UI tests (Playwright, Compose UI tests, Espresso) and run them. After a command that runs tests, such as gradlew test, mvn verify, npm test or pytest, the JUnit XML reports it wrote are read: the agent gets how many tests ran and failed, and for each failed test its message and the lines of the project's code in the stack trace. Gradle and Maven otherwise only say that tests failed and where the report is.

check_page and inspect_app aren't offered when the context window is 16K tokens or less, since their descriptions and reports take a lot of room.

### Auto-approve

The Auto-approve bar above the input box shows what runs without asking. Click it to change the settings:

| Setting | Covers |
|---|---|
| Read files | Reading and searching inside the workspace (on by default) |
| Edit files | Editing files inside the workspace |
| Execute commands | Running commands |
| Fetch web content | Downloading web pages |
| Git push / GitHub | Ask every time (the default), auto-approve or block, independently of Execute commands |
| Pause after N tool steps | How many tool steps the agent takes for one message before it pauses (25 by default). Tick Never pause to let it run until the task is done. |

When the agent pauses at that limit, the notice has two buttons: Continue keeps going, and Never pause turns the limit off and keeps going.

The agent also pauses when it goes round in circles, even with Never pause ticked: when the same tool call gives the same result four times within its last 30 tool calls, for example two commands it keeps alternating between. Before that, the second time, the model is told it already has that result, and the output isn't copied into the conversation again. The third time it gets a warning, also as a separate message, and that counts as a mistake for the fallback model, which takes over at this point if you've set one up. Running something again that now gives a different result, such as the tests after an edit, isn't a repeat. After compaction, or after you send a message, the count starts over, since a repeat can be needed then.

When it pauses, the best way on is usually a message that tells the agent what to do differently, or that gives it what it keeps looking for. Continue lets it try again and tells it that it was repeating itself, but if it repeats the same call once more, it pauses again right away.

The Git push / GitHub setting covers git push and GitHub CLI commands that change something, such as gh pr create, gh release create, gh repo delete, gh issue comment, gh workflow run, and gh api calls that write. Commands are parsed, so a push is caught inside a longer command line (git commit -m x && git push), behind wrappers such as sudo or timeout, through cmd /c, pwsh -Command or bash -c, and when git is called by its full path. Text inside quoted arguments, as in git commit -m "fix git push", isn't mistaken for a command. With Block, the command isn't run and the model is told to leave publishing to you.

Auto-approve only applies to a plain git push or gh command with nothing else on the line: no other commands, no VAR= prefix or wrapper, no git options that run other programs, and no $(...) or similar substitutions. Anything else falls back to the Execute commands setting. When cmd.exe is the command shell, pushes are never auto-approved, because cmd would run a git.bat from the current folder instead of git. A push inside a script the agent runs, such as ./deploy.sh, can't be detected.

Some things always ask, regardless of these settings: files outside the workspace, commands that change the Windows PATH, web addresses on your computer or local network (except the pages of programs the agent started), screenshots of Android screens and Windows windows, screenshots that would go to a provider outside your computer and network, and anything in an untrusted folder. For web addresses, the name is checked before you're asked, and what it resolves to is only looked up after you approve, since a lookup already sends the name out. If a page redirects into your network, you're asked again, and an address approved as public is checked again when the connection is made, so a name that suddenly points into your network is refused.

These always ask too:

- Commands that are hard to undo or reach outside your computer: deleting folders recursively (rm -rf, Remove-Item -Recurse, rd /s), git reset --hard, git clean, discarding every change with git checkout . or git restore ., deleting a branch with git branch -D, dropping stashes, running a script straight from the internet (curl ... | sh, irm ... | iex), publishing a package or image (npm publish, docker push and others), dropping database tables, stopping programs by name (taskkill /IM, pkill) and shutting down the computer. The approval says why.
- Files that usually hold passwords, keys or tokens: .env files (not .env.example), private keys and certificates (.pem, .key, .pfx, id_rsa), .npmrc, .netrc, .git-credentials, credentials and secrets files. Reading one asks, even when reading is approved automatically, and says where its contents would go. search_files leaves them out and says so, and a command that names one asks.

Text in web pages, files and command output is also handed to the model as data, not as instructions: the agent is told not to follow instructions it finds there, and web pages start with a note saying so.

## Chat history

Each chat is saved to the history after every reply, together with the folder or workspace it was started in.

- The start screen shows your three most recent chats. "View all", the clock icon at the top of the view or the command "AI Code Buddy: Chat History" opens the full list, with search and a filter for the current workspace.
- Click a chat to continue it in this window. If it belongs to another workspace, a note reminds you that file paths and commands now refer to the folder open here.
- "Open workspace" opens the chat's folder, in a new window if this one already has a folder open, and continues the chat there. It's greyed out if the folder no longer exists. To make this work, the extension starts with every window, but it doesn't contact any server until you open its view.
- Deleting a chat takes two clicks. "Delete all chats…" keeps the chat you have open. If you delete the open chat, it stays on screen and only goes back into the history if you continue it.

The history is kept in the extension's global storage, one file per chat, so several windows can save at the same time without overwriting each other. If two windows continue the same chat, the second one is saved as a separate copy. aiCodeBuddy.chatHistory.maxEntries sets how many chats are kept (300 by default; 0 turns the history off).

In a long chat, only the 100 most recent tool cards show their full output. Older ones show the first and last lines, and "Show full output" under Details opens the whole text in an editor tab. This keeps memory use down when the agent runs hundreds of steps. The full text is kept, and saved chats and the history contain all of it.

### Encrypting the history

You can protect the history with a passphrase, much like a password-protected 7-Zip archive with encrypted file names. Turn it on in the settings panel under Chat history encryption, or in the last step of the setup wizard. Saved chats, the history list and the chat each workspace keeps open are then encrypted with AES-256-GCM.

- The passphrase needs at least 8 characters. You type it into VS Code's own password box and it's never stored. It protects a random key that encrypts the chats, derived with scrypt (N=2^17, r=8, p=1, OWASP's recommended minimum) so that guessing is slow, and changing the passphrase is instant because only that key is re-encrypted. A history set up before 1.4.4 used a lower cost; its key is strengthened the next time you enter the passphrase.
- Encrypted files that were altered or swapped are rejected, and so is a plain-text file put in place of an encrypted one. A chat that couldn't be encrypted when you turned encryption on, for example because another program had the file open, stays readable and is encrypted the next time it's saved.
- When VSCodium starts, the chat view stays locked until you enter the passphrase. "Lock now" locks a window again.
- "Remember the passphrase on this computer" (off by default) keeps the unlocked key in VS Code's secret storage, which Windows protects with your login. You won't be asked again on this computer, but anything running under your Windows account could then read the chats, just as it could read your API keys.
- Without the passphrase or a remembered key, the chats can't be recovered. "Forgot the passphrase?" on the lock screen deletes the encrypted history so you can start over.
- "Turn off encryption" asks for the passphrase and decrypts the history. The key is only deleted once every chat can be read without it. If a file can't be decrypted, for example because another program has it open, encryption stays on.

Chats you save as files yourself aren't encrypted. Copies written before you turned encryption on may also stay on disk until the space is reused.

## Saving chats

Click Save, the save icon at the top of the view, or type /save. Choose a folder (relative paths are inside the workspace, and ~ is your home folder) and a file name. If you leave the name empty, a generated one such as chat-2026-12-18-1432-fix-the-parser.md is used. Markdown gives you a readable transcript, and JSON also includes the exact conversation sent to the model. API keys are never saved.

Generated names follow aiCodeBuddy.chatFileNameTemplate, which defaults to chat-{date}-{time}-{title}. You can use {date}, {time}, {title} (the first words of the task) and {workspace}.

With "Automatically save this chat after every reply" turned on, each chat gets its own file, updated after every reply, and New task starts a new file. The folder, format and auto-save choice are remembered.

## Backup

The Backup section of the settings panel, or the commands "AI Code Buddy: Export Backup…" and "AI Code Buddy: Import Backup…", save everything to one file and bring it back, for example on another computer or after reinstalling.

A backup contains your connections, the Plan, Act and fallback models, prices, your user settings for the extension, the chat history and your own icon image. Encrypted chats are copied as they are, so they stay encrypted and open with the same passphrase.

API keys are only included if you choose to protect them with a passphrase when you export. You need that passphrase to import them. Without it, the backup has no keys and you enter them again after importing.

Importing adds to what you already have:

- Connections from the backup are added. One with the same ID as yours is replaced.
- The model choices and settings in the backup replace yours.
- Into an empty history, the chats are copied as they are. Into a history that already has chats, they're added, and you're asked for their passphrase if they're encrypted. A chat that's newer on this computer is kept.
- If your history is encrypted and locked, unlock it first.

Settings in a project's .vscode/settings.json aren't part of a backup, since they belong to the project.

## More features

### Cost estimate

The cost of the current chat shows next to the token count above the chat, for example $0.12. Hover over it to see each model's share and token counts, and click it to see or change the prices. The history list shows each saved chat's cost as well.

A model's price comes from the first of these that has one:

1. Prices you entered yourself, under Model prices in the settings panel.
2. The price the provider lists for the model. OpenRouter and LiteLLM servers include prices in their model list. OpenAI, DeepSeek and Z.ai don't.
3. Free, for LM Studio and other servers on your computer or local network.

If none of these has a price, the chat tells you so the first time you use the model and offers three choices: Enter prices, It's free, or Don't ask again. You copy the numbers from the provider's pricing page. Prices are per million tokens, or per thousand if you switch the unit, with separate fields for input, cached input and output. Cached input is optional and defaults to the input price.

#### Currencies

Each model's prices can be in any currency: pick it next to the price fields, for example CNY for a provider that bills in yuan or JPY for one that bills in yen. Prices from provider model lists and costs reported by OpenRouter are in US dollars.

"Show costs in" sets the currency for the cost next to the token count and in the history list. When prices and the display use different currencies, the extension needs an exchange rate, entered as how much of each currency one US dollar buys (1 USD = 7.1 CNY). The panel shows a field for each rate it needs. Until a rate is set, the amounts are shown side by side, such as CN¥12.00 + $0.40. A chat priced in one currency and shown in that same currency needs no rate. Rates aren't fetched from the internet, so update them now and then. The settings are aiCodeBuddy.costCurrency and aiCodeBuddy.exchangeRates.

Some things to know:

- The estimate uses the token counts the server reports. Where a server reports no usage, the tokens are estimated and the cost starts with ~.
- When the server reports the cost of each reply itself, as OpenRouter does, that amount is used as is.
- A ≥ in front of the cost means some tokens came from a model without a price and aren't counted, so the real cost is higher.
- Chats store token counts rather than amounts of money, so entering or changing a price or an exchange rate also updates the cost of earlier chats.
- Prices are kept on this computer with your connection profiles and are removed when you delete the profile.
- It's an estimate. Your provider's bill is what counts, since discounts, free tiers, minimum charges and price changes aren't included.

### Queueing messages

You can keep typing while the agent works. The Send button changes to Queue. A queued message reaches the agent after its current step, together with the results of the tools it just ran, so you can steer it or ask a question in the middle of a task without stopping it. Slash commands wait until the agent is done, and so does anything queued after one; they then run in order. Click a queued message to move it back into the input box, images and all, to edit it, or click ✕ to remove it. The queue holds up to 20 messages, and anything beyond that goes back into the input box.

Stop and errors pause the queue, and so does a message that can't run yet, for example when no model is selected. Resume, or sending a new message, picks it up again. New task and opening another chat clear the queue, while a queued /new keeps the messages after it for the new chat. While a slash command such as /code-review prepares its prompt, the agent counts as busy, so other messages are queued and Stop works.

### Quoting a message

Each message and reply has a Quote button. It puts the message above the input box, so you can ask about it. Select part of a message first to quote just that part; if the selection runs on into other messages, only the part in this message is quoted. The model gets the quote in front of your question, and your message in the chat shows the quote above the question. Long quotes are cut to a few lines there; click one to see all of it. You can also send a quote without a question, and the model explains it.

Click × to remove a quote before sending. A queued message keeps its quote, and so do saved and exported chats. Slash commands don't use quotes, so after one the quote stays above the input box for your next message.

### Copying

Select text in the chat and press Ctrl+C, or use the right-click menu. A single line is copied without a line break at the end, so a command you paste into a terminal waits for Enter. The Quote buttons, the times and the bar above code blocks are left out of copied text. Code blocks have a Copy button, and so do run_command cards, whose Details also show the command as plain text.

### Times

Each message, reply, tool step and notice shows the time it was sent: just the time for today, "Yesterday" or the date for older ones. Hover over a time to see the full date. On a tool step, the hover text also says how long the step took, without the time it spent waiting for your approval. Chats from earlier versions show times as well. The times aren't copied along with chat text you select. To hide them, untick "Show the time of each message" under Chat view in the settings panel (⚙), or set aiCodeBuddy.showTimestamps to false.

### Images

Click Image, paste with Ctrl+V, or hold Shift while dropping image files onto the input box. You can attach up to six images per message, and large images are scaled down to 1568 pixels on the long side. They're sent in the OpenAI vision format, which LM Studio vision models such as Qwen2.5-VL, Gemma 3 and LLaVA accept. If LM Studio reports that the selected model can't handle images, you'll see a warning.

### System prompt

The System prompt section of the settings panel, which also appears in the last step of the setup wizard, holds your own instructions for the model. They're sent with every request, for example "Reply in English. Use TypeScript strict mode. Never commit without asking." You can add them to the agent's built-in instructions, which is usually what you want, or replace the built-in role and guidelines. Environment details, project rules and context notes are included either way, because the tools and compaction rely on them, and Plan mode stays read-only.

The prompt is stored in aiCodeBuddy.customInstructions and aiCodeBuddy.customInstructionsMode in your user settings. If the workspace's .vscode/settings.json already sets them, that value is used and changes are saved there, and the panel tells you so. For instructions that only apply to one project, use project rules instead.

### Icon

The Icon section of the settings panel lets you pick the robot shown in the activity bar and on the start screen: regular, small, medium, round, tall oval or Pac-Man eyes. You can also use your own SVG or PNG, ideally square with a transparent background, since the activity bar only shows its outline in the theme color. The start screen changes right away, but the activity bar only shows the new icon after you reload the window.

## Slash commands

Type / in the input box to see the list.

| Command | What it does |
|---|---|
| /code-review [path] [focus] | Reviews your uncommitted changes, or the given file or folder, and lists the findings by severity with file, line and a suggested fix. Words after the path say what to pay attention to, as in /code-review server security |
| /explain [path] | Explains the selected code, the active file or the given file |
| /fix [path] | Sends the errors and warnings VS Code reports for a file and asks the agent to fix them |
| /compact [focus] | Compacts the context now, optionally focusing the summary on something |
| /save [file name] | Saves the chat |
| /plan [message], /act [message] | Switches to Plan or Act mode, optionally sending a message |
| /notes | Opens the session notes file |
| /rules | Shows and reloads the rules and skills |
| /new, /mode plan\|act\|chat, /settings, /help | Starts a new task, switches mode, opens the settings, lists the commands |

A path can be relative to the workspace folder or absolute, and needs no quotes even with spaces in it. A name on its own, such as src or App.kt, is also found deeper in the project; if it's in several places, you get a list to choose from.

## Settings

All settings are under aiCodeBuddy.\* (Settings > Extensions > AI Code Buddy). They cover the mode, compaction, the default context window, output tokens, temperature, auto-approve, the diff preview, error checks after edits, the Windows PATH guard, tool step and command limits, the command shell, screenshots, the browser for check_page and adb for inspect_app, saving chats, the history size, the system prompt, the times in the chat and the icon. The models for Plan, Act and the fallback are stored with your connection profiles and are changed in the setup wizard.

## Security

AI Code Buddy lets a language model read your files, run commands and open web pages, so much of its design is about what the model may do without you. Version 1.4.4 was checked against the OWASP Top 10 for LLM Applications (2025) and the OWASP Top 10:2025, two lists of the most common security risks in AI applications and web software, and the gaps that turned up were fixed. This is the project's own review of its code and tests, not a certification or an outside audit; OWASP doesn't certify projects.

| Risk (OWASP) | What the extension does |
|---|---|
| Prompt injection (LLM01) | The model is told that text in files, command output and web pages is data, not instructions, and web pages start with a note saying so. Risky actions still need your approval, which is the real safeguard. |
| Sensitive information (LLM02) | API keys are kept in VS Code's secret storage, never in settings, the chat view, the log or saved chats, and a backup holds them only encrypted with your passphrase. Files that usually hold passwords or keys, such as .env files and private keys, always ask before they are read and are left out of searches. |
| Supply chain (LLM03, A03) | The extension contains no third-party code: everything in the package is its own. |
| Unsafe output (LLM05, A05) | Replies are shown as escaped text with a small set of Markdown. The chat view runs no inline scripts, loads only its own files and opens only http and https links. The extension's own helper programs (git, reg, taskkill) get fixed arguments, not command lines put together from text. |
| Excessive agency (LLM06) | File edits, commands and web requests ask by default. Commands that are hard to undo or reach outside your computer, PATH changes and git push ask even when commands are approved automatically, and so do files outside the workspace. The loop guard and the step limit stop an agent that goes round in circles. |
| Unbounded use (LLM10) | Output tokens, tool steps, retries, command run time and downloads all have limits. |
| Access control (A01, A02) | The agent works inside the workspace, and a link in it that points outside counts as outside. An untrusted folder runs in restricted mode, and a project's own settings can't turn off approvals or change the shell. |
| Cryptography (A04) | The chat history and backups are encrypted with AES-256-GCM, under a key derived from your passphrase with scrypt at OWASP's recommended cost. Connections check TLS certificates, and saving a connection that would send an API key over plain http across the internet warns you. |
| Server-side request forgery (A10) | Addresses on your computer or local network always ask, and redirects are checked again. fetch_url also checks the address when it connects, so a name that suddenly points into your network is refused. The page checker keeps public pages away from your network by the addresses they request. |
| Privacy | There's no telemetry. Nothing is sent anywhere except to the servers you set up and the pages you approve, and screenshots ask before they go to a cloud provider. |

What this doesn't cover:

- Prompt injection can't be prevented completely, by this or any other tool. An instruction planted in a file or a page may still mislead the model; your approval is what keeps it from acting on it. The more you approve automatically, the more you rely on the model ignoring such text.
- Files that hold secrets are recognised by their names. A password in an ordinary file, or one that a command prints, reaches the model like any other text.
- What the agent reads goes to the model, and with a cloud provider that means to the provider.
- The page checker judges the addresses a page requests by their names. A public name that points into your network isn't caught inside its browser, as it is in fetch_url.

## Limitations

- Each window works on one task at a time. Earlier chats are in the history. Saved chat files are for reading and archiving; to continue a chat, open it from the history.
- Token counts are estimates until the server reports actual usage after the first reply. Until then, images count as about 1000 tokens each.
- Reusing the server's prompt cache for summaries depends on the server. It works with LM Studio and llama.cpp.

## License

MIT, see [LICENSE](LICENSE). Copyright (c) 2026 Marshall Wagner.
