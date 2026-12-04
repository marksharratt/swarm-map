# swarm-map

A Claude Code mod that draws a live map of the session in a pane beside the chat: tool stations around a central Claude disc, each subagent as its own node with its context use and estimated cost, and a running event log. It runs in the Claude desktop app only.

![The swarm map with three subagents running and one finished](swarm-map/docs/map.svg)

This repository is a plugin marketplace with one plugin. In the Claude desktop app:

1. Open **Settings**, then **Plugins**.
2. Choose **Add**, then **Add marketplace**, and pick or paste `marksharratt/swarm-map`.
3. Install **swarm-map** from that marketplace's plugin list.
4. Start a new Code session. The Swarm map pane opens when a session starts, or run `/swarm-map`.

The search box at the top of the Plugins page only searches the plugin directory, so it will not find swarm-map.

From the message box of a Code session, or the `claude` command line, one command does the same:

```text
/plugin install swarm-map --marketplace marksharratt/swarm-map
```

On Claude Code older than 2.1.275, add the marketplace first with `/plugin marketplace add marksharratt/swarm-map`, then run `/plugin install swarm-map@swarm-map`.

See [swarm-map/README.md](swarm-map/README.md) for what the map shows, the Map and Details views, and how its data is handled.

## Licence

MIT. See [LICENSE](LICENSE).
