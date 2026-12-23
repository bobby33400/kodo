# How KODO works inside

For developers. It explains what happens between typing a message and the answer, which file does what, and what to watch out for when changing something. How to *use* KODO is in the [README](README.md) and [INSTALL.md](INSTALL.md).

KODO is TypeScript that runs directly in Node (from 22.18), without a build step during development. The package holds compiled JavaScript and runs from Node 20.3; `bin/kodo.js` chooses, and tells older versions of Node what is missing. It has three dependencies: the two official SDKs (`@anthropic-ai/sdk`, `openai`) and `zod` for checking tool input.

## The big picture

```
 you type                                                          the model's server
    │                                                                      ▲
    ▼                                                                      │
 tui.ts / index.ts ──► app.ts ──► agent.ts ──► agent/requests.ts ──► providers/*
 (interface)           (session)  (the loop)   (policy, data flow)   (translation)
    ▲                                │
    │                                ▼
    └────── ui.ts ◄──────── agent/run-tools.ts ──► tools.ts, exec.ts
            (output)        (ask, then do)         (files, commands)
```

- The **interface** shows things and collects input. There are two: full screen (`tui.ts`) and line by line (`classicRepl` in `index.ts`).
- **`App`** is one session: it tells messages, `/` commands and `!` commands apart and loads attachments. It does not know which interface is in front of it.
- **`Agent`** holds the conversation and runs the loop.
- **Providers** translate between KODO and one kind of server.

## From message to answer

1. **Input.** `tui/keys.ts` handles each key. Enter calls `Tui.submit()`, which passes the text to `App.handleInput()`.
2. **Preparing.** `App.send()` loads what `@file` mentions refer to (`files.ts`) and calls `Agent.run()`.
3. **The loop** (`Agent.work()`), up to 100 rounds:
   1. `ask()` sends the whole conversation. `agent/requests.ts` checks the admin policy, shows where the data goes, and calls the provider.
   2. `agent/stream.ts` shows the answer while it arrives.
   3. `handle()` keeps the answer. If it contains tool calls, `agent/run-tools.ts` carries them out: check the input, ask the user (`agent/approvals.ts`), do it, show the result.
   4. The results become the next message, together with anything the user typed meanwhile. Back to 1.
4. **Done** when the model answers without a tool call. Then the checks run (`/check`); a failed one goes back to the model.

Everything is aborted through one `AbortSignal` per message (Esc or Ctrl+C).

## Which file does what

| Area | Files |
|---|---|
| Start, options | `index.ts` |
| Session | `app.ts`, `session.ts` (storing), `commands.ts` (all `/` commands), `setup.ts`, `doctor.ts`, `version.ts` |
| Agent | `agent.ts` (conversation, loop), `agent/*` (see the list at the top of `agent.ts`) |
| Tools | `tools.ts` (definitions), `limited.ts` (time limit), `exec.ts` (commands), `git.ts`, `temp.ts` (temporary folders), `diff.ts`, `format.ts`, `skills.ts` |
| Models | `providers/*`; `resolve.ts` decides which one |
| YouTrack | `youtrack.ts` (reading), `youtrack-setup.ts`, `ticket-id.ts` (IDs and links) |
| Security | `policy.ts` (admin allowlist), `permissions.ts` + `command-families.ts` (command rules), `safety.ts` (project boundary, secret files), `dataflow.ts` (what went where) |
| Full screen | `tui.ts` (state, what happens), `tui/*` (see the list at the top of `tui.ts`), `transcript.ts` + `blocks.ts` (the conversation as rows) |
| Output | `ui.ts` (all printing), `markdown.ts`, `highlight.ts`, `theme.ts`, `text.ts` (width, wrapping) |
| Settings, language | `config.ts`, `prefs.ts`, `i18n.ts`, `en.ts` |

## Ideas that hold it together

**Output goes to a sink.** Code calls `out()`, `toolLine()` and so on from `ui.ts` and never writes to the terminal itself. In full screen the sink is the `Transcript`, which stores lines and blocks and lays them out when drawn. That is why a table can adapt when the window changes.

**The full screen is drawn as a whole, but only changes are sent.** `Tui.render()` puts together all rows; `tui/terminal.ts` compares them with what is on screen. Anything that changes state calls `scheduleRender()`.

**Keys go through layers.** `tui/keys.ts` has a list of layers; the first one that uses a key takes it. If a key does something unexpected, look at the order.

**The steps on the right have two sources.** One is the task list the model keeps (`agent/tasks.ts`), the other is what KODO has counted itself (`agent/progress.ts`), for models that keep no list. `currentSteps()` in `tui/steps.ts` chooses: the list as long as it belongs to the current message, otherwise the count.

**The sidebar never loses its lower end.** `tui/sidebar.ts` builds all sections; if they do not fit, details are left out one after the other in the order of `CUTS`. The current step goes last.

**Messages are replaced, never changed.** The conversation is kept in Anthropic's format, also for OpenAI servers. Messages and their parts are never modified in place: `/rewind` keeps old lists, and the data-flow log recognizes parts by identity.

**Everything the user sees exists in two languages.** Texts are written in German as tr`…`; `en.ts` has the English version under the same key. A test fails if one is missing or unused. What the *model* reads is English.

## Security rules that must stay true

Please keep these in mind for every change. Most of them are covered by tests.

1. **Two places talk to a server.** `agent/requests.ts` is the only one that talks to a model during a session. It checks the policy and logs the data flow. The setup assistant is the one exception: it tests the server that was entered, with a fixed text and none of the user's data. `YouTrack.get()` in `youtrack.ts` is the only one that talks to YouTrack: always a GET, only to the configured address, checked against the policy and logged. The model names a ticket, never an address.
2. **The admin policy cannot get lost.** `policyExists()` takes only "there is nothing" for no policy. If it is there but unreadable, broken or not protected, KODO does not start.
3. **No redirects and no fallback.** HTTP goes through `directFetch`/`guardedFetch` in `policy.ts`. If a model is unreachable, KODO stops; it never switches to another one.
4. **Enter alone approves nothing.** An empty answer is asked again, and keys pressed before anyone can have seen the question do not count (`stillTyping()` in `tui/keys.ts`).
5. **`deny` rules and secret files hold even with `--yolo`, and `*` in an `allow` rule does not stand for just anything.** What it covers must stay inside the project, name no secret file and, for the programs in `command-families.ts`, use only options listed there as harmless. Never add an option that loads code or a config file, starts a program, or writes to a path. Arguments can be as dangerous as commands: `git diff /dev/null ~/.ssh/id_rsa` prints a key.
6. **Paths go through `resolveInside()`**, which also follows links, so nothing outside the project is touched.
7. **A project cannot give itself rights.** `kodo.json` may suggest checks and a model, but not providers, permissions, formatters or a YouTrack.
8. **Sub-agents only read.** Their tools are `SUB_TOOLS`; never add one that changes something. The admin can forbid them with `allowAgents`: `agentsOn()` decides whether the model gets them at all, and `Requests.send()` refuses their requests as a second gate.
9. **Nothing from outside controls the terminal.** Texts, names and commands from files or the model go through `clean()` or `cleanLine()`, which make control characters visible. As a safety net, `out()`, the `Transcript` and `Terminal.draw()` let only KODO's own color codes through (`onlyColors()` in `safety.ts`). `outRaw()` is for the Markdown renderer only.
10. **A folder's own Git settings start no programs.** Filters and hooks in a `.git` that came with a ZIP file would run as soon as Git reads a file. Always call Git through `git()` in `git.ts`, which switches them off. `/commit` names hooks before it asks.
11. **Tickets are read when the user names them, otherwise after a question.** Only what the user has typed counts (`Agent.turns`), not what a file or another ticket mentions. Projects the admin has not listed are refused before anything is sent, and their titles are left out of links and searches.
12. **Nothing is stored by default:** no conversations, no input history, no telemetry. Copies that are needed for a moment go into a `tempFolder()` (`temp.ts`), which is removed even if the window is closed in the middle of something.

## When things go wrong

- **Requests:** the SDKs try overloaded servers again; `Agent.recover()` handles broken streams and full contexts; `Watch` in `agent/requests.ts` notices silent servers.
- **Tools** never throw: whatever goes wrong becomes a result the model can react to (`ToolRunner.run()`).
- **Patterns written by the model** run through `limited()`, because one bad regular expression would freeze everything. KODO's own text functions must take time in proportion to the text; `failures.test.ts` checks that.
- **Faults in KODO:** one in a key is shown and the conversation goes on (`Tui.onKey()`); anything else ends in `crashed()` in `index.ts`, which gives the terminal back first.

## Common changes

**A new command:** add an entry to `COMMANDS` in `commands.ts` and put its name into a topic in `topics()`. The menu picks it up by itself.

**A new tool:** define it with `tool({…})` in `tools.ts` and add it to `ALL_TOOLS`. If it changes something, set `mutating: true` and handle its approval in `ToolRunner.perform()`.

**A new key:** add it to the fitting layer in `tui/keys.ts` and to `keys()` in `commands.ts`, which feeds `/help`.

**A new section in the sidebar:** add it to `build()` in `tui/sidebar.ts` and decide with an entry in `CUTS` when it gives way.

**A new text:** write it as tr`…` in German and add the English version to `en.ts`.

**A new kind of server:** implement `Provider` from `providers/types.ts` and create it in `providers/resolve.ts`.

## Tests

```bash
npm test                # everything
npx tsc --noEmit        # types
node --test test/keys.test.ts
test/linux.sh           # everything on Linux with Node 20, 22 and 24, in Docker
```

`linux.sh` also installs the finished package the way a colleague does and tries to get around a real policy in `/etc/kodo`.

None of them contacts a real model. Tests must not depend on the speed of the computer: turn the clock with `t.mock.timers`, or wait with `until()`. `test/helpers.ts` has a provider that plays back a script, and a temporary project folder.

| File | What it covers |
|---|---|
| `safety.test.ts`, `git-safety.test.ts`, `terminal-safety.test.ts`, `policy-test.sh` | the security rules above |
| `features.test.ts`, `interaction.test.ts`, `small.test.ts` | commands and the agent's behavior |
| `agents.test.ts`, `skills.test.ts` | sub-agents, skills |
| `youtrack.test.ts` | tickets: what is read, who may read what, policy, setup |
| `rules.test.ts` | what runs without a question, with a long list of tricks |
| `failures.test.ts` | servers, patterns, files, settings and KODO itself failing |
| `comfort.test.ts` | "always", live output, parallel reading, `/doctor` |
| `keys.test.ts`, `select.test.ts`, `screen.test.ts` | full screen: keys, mouse, every window size |
| `steps.test.ts` | task list, progress, sidebar, `/yolo`, readable colors in every theme |
| `ui.test.ts` | wrapping, tables, translations, help |

## Known limits

- `setup.ts` (`runSetup`), `index.ts` (`main`) and `providers/openai.ts` (`complete`) are still long functions. They run from top to bottom and are commented, but would be the next ones to split.
- There is no automatic code formatter for KODO's own code.
- Tested on macOS (Node 20, 22, 24 and 26) and on Linux. Windows only works through WSL, and nobody has tried that yet.
