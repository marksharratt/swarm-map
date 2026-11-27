# swarm-map

A live map of a Claude Code session, drawn in a pane beside the chat. It shows what Claude is doing as it happens: which tools it reaches for, how full its context is, and what each subagent is up to, with its own context use and estimated cost. The visual style is inspired by [lot-map](https://github.com/alexeyw/lot-map).

The mod targets the Claude desktop app only. On any other surface the pane shows a one-line note saying the map draws in the desktop app.

## The map

- **Claude disc.** The central disc shows the model name and the context percentage. The arc around it fills clockwise with context use: ash under 70%, amber from 70 to 89%, red from 90%. Hover for tokens used, window size and the estimated session cost.
- **Nine stations.** Files, Search, Shell, Web, MCP, Agents, Skills, Memory and Plan sit on a ring around the disc. Each shows its call count. Memory covers `CLAUDE.md`, `MEMORY.md` and Claude's memory folders. Shell commands that are network tools (such as `curl`, `gh` or `git push`) count under Web.
- **Pulses.** Each tool call sends a pulse out to its station and an answer back: grey for success, red for an error. A station that is running glows and shows a count when several calls overlap. Spokes thicken with use.
- **Error badges.** A failed call puts a red badge with the error count on its station for a few seconds.
- **Subagents.** Each subagent is its own node in a band under the Agents station, with a context arc, its token count and its estimated cost. Nested agents are tethered to their parent. Hover a node for its type, model, status, context, cost and current activity. A node pulses red when it may fill its window within two minutes at its current rate, and a toast and a log line warn once.

At most 18 agents are drawn, with a note for any more.

## Simple view and Detailed view

A button at the top right switches between the two.

- **Simple view.** The map, one row per agent (status, description, tag, tokens, estimated cost, elapsed time, context bar and its current activity) and a short event log.
- **Detailed view.** Adds the route Claude has taken between stations in the last minute, a per-station summary, and for each agent a token trend, model, effort, input, output and cache tokens, and tool count. It also adds a session panel (context breakdown by category and rate limits), a list of files touched with read and edit counts, and a longer log with filters.

Click an agent's name to open its transcript. In the Detailed view, **Log** beside an agent filters the event log to that agent. The log can also be filtered to All, Main or Errors.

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
- `/swarm-map simple` opens it in the Simple view.
- `/swarm-map detailed` opens it in the Detailed view.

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
