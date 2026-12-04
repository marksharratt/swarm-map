# swarm-map

A live map of a Claude Code session, drawn in a pane beside the chat. It shows what Claude is doing as it happens: which tools it reaches for, how full its context is, and what each subagent is up to, with its own context use and estimated cost. The visual style is inspired by [lot-map](https://github.com/alexeyw/lot-map).

![The swarm map with three subagents running and one finished](docs/map.svg)

*The Map view's map, drawn by the mod's own code from demo data. It follows the light or dark setting.*

The mod targets the Claude desktop app only. On any other surface the pane shows a one-line note saying the map draws in the desktop app.

## Install

In the Claude desktop app:

1. Open **Settings**, then **Plugins**.
2. Choose **Add**, then **Add marketplace**, and pick or paste `marksharratt/swarm-map`.
3. Install **swarm-map** from that marketplace's plugin list.
4. Start a new Code session. The Swarm map pane opens when a session starts, or run `/swarm-map`.

The search box at the top of the Plugins page only searches the plugin directory, so it will not find swarm-map.

From the message box of a Code session, or the `claude` command line, one command does the same:

```text
/plugin install swarm-map --marketplace marksharratt/swarm-map
```

This works in one step on Claude Code 2.1.275 or later. On an older version, add the marketplace first with `/plugin marketplace add marksharratt/swarm-map`, then run `/plugin install swarm-map@swarm-map`.

## The map

- **Claude disc.** The central disc shows the model name and the context percentage. The arc around it fills clockwise with context use: ash under 70%, amber from 70 to 89%, red from 90%.
- **Nine stations.** Files, Search, Shell, Web, MCP, Agents, Skills, Memory and Plan sit on a ring around the disc. Each shows its call count once it has been used; a station not yet used this session fades back. Memory covers `CLAUDE.md`, `MEMORY.md` and Claude's memory folders. Shell commands that are network tools (such as `curl`, `gh` or `git push`) count under Web.
- **Route.** Curved lines link the stations Claude moved between, newest brightest. Each leg fades out 40 to 60 seconds after its call, so an idle map shows none.
- **Pulses.** Each tool call sends a pulse out to its station and an answer back: grey for success, red for an error. A station that is running glows and shows a count when several calls overlap. Spokes thicken with use.
- **Error badges.** A failed call puts a red badge with the error count on its station for a few seconds.
- **Subagents.** Each subagent is its own node in a band beside the ring, with a context arc, its token count and its estimated cost. Nested agents are tethered to their parent. A node pulses red when it is past half full and may fill its window within two minutes at its current rate, and a toast and a log line warn once. Finished agents fade and leave the map after a minute.

The map fits the pane. In a tall pane the agents sit in rows below the ring; in a wide pane they sit in columns beside it. The ring takes the rest of the space, and a bigger pane draws a somewhat bigger map. If there are more agents than fit, a "+N more" note shows how many are hidden.

### Node details

The Map view has no pop-ups. Under the map, a row of buttons picks a node: **Claude**, the stations used so far, and the agents on the map (up to eight). The details box below shows what a pop-up used to:

- **Claude disc:** model, context tokens, estimated session cost, what fills the context, and rate limits.
- **A station:** its call count and its latest calls, with the agent that made each. **Files** also lists the files touched with read and edit counts; **Agents** lists every agent of the session.
- **An agent:** its task, tag, type, model and effort, status and elapsed time, tokens and cost, input, output and cache tokens, what it is doing now, which stations it used, and its latest calls.

It starts on Claude, stays open and live across redraws, and the chosen node has a dashed amber ring on the map. If the chosen node is no longer known, the box falls back to Claude.

The Details view keeps hover pop-ups with the same lines. Each update redraws the map, which closes a hovered pop-up. An agent in the band below the ring opens its pop-up above itself, so it does not cover its neighbours.

The map is drawn in a frame that runs no script, so clicking a node does nothing. Use the buttons below the map instead. To open an agent's transcript, use its name in the Details view.

## Map view and Details view

Two buttons at the top right, **Map** and **Details**, switch between them; the current view is highlighted. In a narrow pane they move to their own line under the status.

- **Map view.** The map alone, at most about as tall as it is wide, under a one-line header: what is running, context and estimated cost. Buttons under the map pick a node, and a details box shows its figures.
- **Details view.** A shorter map with a tick on each agent for each station it used. Below it: a per-station summary, one row per agent (status, task, tag, tokens, cost, elapsed time, context bar, current activity, token trend, model, effort, input, output and cache tokens, and tool count), a session panel (context breakdown and rate limits), the files touched, and the event log with filters.

When the desktop app minimises the pane to a widget, it shows the Claude disc and the number of active agents.

Click an agent's name to open its transcript. In the Details view, **Log** beside an agent filters the event log to that agent. The log can also be filtered to All, Main or Errors.

## The event log

| Marker | Meaning |
| --- | --- |
| `●` | A call is running |
| `·` | A call finished |
| `✕` | A call, agent or turn failed |
| `+` | An agent started |
| `▸` | A turn ended |
| `◆` | The model changed |
| `◇` | The context was compacted |
| `!` | A warning, such as an agent filling its window fast |

Each row shows the agent tag (for subagents), a label, the duration, and where known the tokens and estimated cost it added. Finished calls to the same station from the same loop fold into one row with a count, such as `Read src/app.ts +3`.

## Commands

- `/swarm-map` opens the pane.
- `/swarm-map map` opens it in the Map view (`simple` also works).
- `/swarm-map details` opens it in the Details view (`detailed` also works).

The pane also opens when a session starts. The chosen view, whether set by command or by the button, is remembered across sessions.

## Data and privacy

The mod stores labels only, never content. Files appear as the last two parts of their path, web calls as the host, shell calls as the model's own description of the command, and agents by their short description. Prompts, command lines and tool output are never stored. Nothing leaves your machine, and the mod makes no network requests.

Costs are estimates built from Claude Code's own figures. They are not a bill, and a model with no known price is flagged as such.

## Data sources

- Tool calls, as they start and finish.
- Agent spawn and report events.
- `$.agent.list()`, polled every 2 seconds, for each agent's tokens, cost and status.
- Session usage measurements, for the context figure, cost and rate limits.

## Install for development

The mod lives in the session mods folder, which loads it and reloads it as you edit. To try it in another session, point Claude Code at the folder:

```text
claude --plugin-dir <path to swarm-map>
```

## Checks

```text
claude plugin validate <path to swarm-map>
claude plugin test <path to swarm-map>
```

## Licence

MIT. See [LICENSE](LICENSE).
