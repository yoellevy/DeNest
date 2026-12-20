# Contributing

Issues and pull requests are welcome. DeNest is meant to stay small: one flow at a time, only the relevant parts, never a huge graph.

## Run it

```
git clone https://github.com/yoellevy/DeNest
cd DeNest
npm ci
npm test
```

To try your copy in a project, start Claude Code there with `claude --plugin-dir <path to your copy>`.

## Where things are

| Folder | What |
|---|---|
| `src/read` | Reads code, also from another branch, into facts: functions, calls, ifs, loops, data. Never keeps code or strings |
| `src/map` | Links calls, picks the flow, builds and places the map, redraws and corrects it |
| `src/canvas` | The page, in plain JavaScript with no build step |
| `src/server` | The local server, the saved maps, the page and the exported file |
| `bin`, `hooks`, `skills` | The commands, the hook that hands over canvas requests, and what the agent is told |

## Rules

- **Nothing leaves the computer.** `tests/local.test.mjs` fails if code contacts anything but `127.0.0.1`.
- **Blocks come from the code.** An agent may name, describe and group them (`denest refine`), nothing more. Only maps of instructions (`denest draft`) are proposed by the agent, and each block must quote the file. Nothing is drawn to fill a gap; the map says what it could not see.
- No AI calls and no API keys.
- A change to what maps show comes with a test that has a small piece of code in it.
- Keep the credits in `NOTICE`, `src/read/graphify.NOTICE` and `src/read/acorn.LICENSE`.
