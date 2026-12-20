---
name: denest
description: Draw a map of one flow on a local canvas (steps, ifs, loops and the data between them), from code or from the instructions of a skill, prompt, agent or plugin, and handle what the developer sends back from it. Not for plain questions about the code. Use when the developer asks to map, draw, show, visualize or plan a flow, when a message carries a DeNest canvas request, or when they say a map is wrong.
---

# DeNest

DeNest draws a small map of **one flow** from the code, on this computer. The developer opens it step by step, edits it and sends it back to you. Run its commands with Bash from the project folder:

`node "${CLAUDE_PLUGIN_ROOT}/bin/denest.mjs" <command>` (written `denest` below)

If that path still starts with a variable name, your agent did not fill it in: the plugin folder is two folders above this file. Use its full path.

If it says setup is needed, ask the developer before running `denest setup`: it downloads three packages from npm, once.

## Make a map
Only when the developer wants to **see or plan** a flow. Run `denest map "<what>"` and name the function, `Class.method`, file or route if you know it. After refining it (below), reply with the link and one or two sentences from the map, and say what it lists as not seen. If it started at the wrong place, run it again with one of the other starts it lists. `denest redraw` draws a map again after the code changed; `denest read` prints it; `--level sub:<block>` prints the inside of one block.

**Never draw, add or describe a block the map does not have.** The map comes from the code. Where it could not tell what a call runs, and that matters, use `denest correct`.

## Then make it readable
The new map shows code names. Before you give the link, improve it once with `denest refine`, so a person who does not know the code can follow it. Do the same for the inside of a block when the developer asks about it (`denest read --level sub:<block>`).

1. Start from what `denest map` printed: steps, data and `path:line`. That is usually enough for most blocks.
2. For a block you cannot explain from its name, look it up with Graphify when the project has `graphify-out/graph.json` (`graphify explain|callees|outline NAME`), and read only the lines it or the map points to. Without Graphify, read just the lines at the block's `path:line`. Do not read whole files.
3. Send the wording:

```
denest refine <<'EOF'
{"title": "Making an image from a prompt",
 "blocks": {"n31": {"name": "Remove the noise", "desc": "Turns noise into an image step by step, guided by the prompt."},
            "g12_3": {"name": "If there is a negative prompt"}},
 "data": {"caption_embs": "prompt as numbers"},
 "sections": [{"name": "Understand the prompt", "desc": "Turns the text into numbers.", "blocks": ["n28", "n29"]}],
 "side": ["n35", "n36"]}
EOF
```

- **Names**: what the step does for the reader, 2 to 4 words and at most 24 characters, in the developer's language. `desc`: one sentence. Frames (`g…`: loops, ifs, paths) take names too: "For each photo", "If shrinking is on". A block with a condition of its own (`[if shrink]`) takes `when` for it: `"when": "if shrinking is on"`.
- **Data**: short words for the names on the arrows, where the code name says little.
- **Sections** merge steps that serve one purpose into one block that opens. Aim for 3 to 7 blocks on a level; leave a small level alone. A section stays fully inside or around a loop or path, and inputs and results stay outside.
- **Side details** (`side`): blocks a newcomer does not need for the story, such as settings, progress bars, logging and small options. They are hidden behind "side details" until the developer opens them. Never put a step there that makes or changes the result.
- **Only wording and grouping.** You cannot add steps, ifs or arrows here. Say only what the code shows; leave a name as it is when you are not sure. If a step or if is missing, tell the developer, or use `denest correct`.

Names the developer gave are kept. All of it stays when the map is drawn again; after `denest done` or `redraw`, name only what is new. `denest name n3="…"` gives a function a name on every map.

## Map a skill, a prompt or an agent's instructions
An agent's loop written in code is mapped with `denest map` like any other code. A flow written in prose (`SKILL.md`, a prompt or agent file, `hooks.json`, a workflow in YAML) cannot be read exactly, so you read it and DeNest checks you. Read the whole file, then:

```
denest draft <<'EOF'
{"title": "Reviewing a change",
 "blocks": [
  {"id": "read_diff", "name": "Read the change", "desc": "Looks at what is different.", "at": "skills/review/SKILL.md:12", "quote": "Read the diff"},
  {"id": "fix", "name": "Fix the tests", "at": "skills/review/SKILL.md:14", "quote": "fix the failing tests", "when": "if tests fail", "runs": "scripts/check.py"},
  {"id": "report", "name": "Report", "kind": "result", "at": "skills/review/SKILL.md:20-22", "quote": "write a short report"}],
 "arrows": [{"from": "read_diff", "to": "fix", "label": "changed files"}, {"from": "fix", "to": "report"}],
 "frames": [{"kind": "loop", "name": "Until the tests pass", "at": "skills/review/SKILL.md:15", "quote": "repeat until they pass", "blocks": ["fix"]}]}
EOF
```

- **Only what the file says.** Each block and frame quotes words that stand at its line; DeNest refuses others. If the file does not say what happens next, do not guess an arrow's meaning: tell the developer it is unclear. That is often the most useful thing the map shows.
- One flow, 4 to 12 blocks. Frames: `loop`, `branch` (either/or, around one `path` each), `together`, `try`. A loop is a frame, not an arrow back.
- `runs` names the script or function of this project a step starts. The block then opens into the exact map of that code.
- Give good names at once; `denest refine` is for sections and side details if there are many blocks.
- Tell the developer it is your reading of the file, and that an agent following it may still choose otherwise.

A canvas request on such a map asks to change the instructions. Edit the file, then run `denest draft --request <id> --note "…"` with the whole flow again, keeping the ids of steps that stay. After other edits use `--map <map>`; `denest redraw` only checks that the quotes are still there.

## Handle a request from the canvas
In Claude Code they arrive with the developer's next message. In other agents, run `denest requests` at the developer's next message after you gave them a map, or when they say they sent something.

1. **A change to the code**: added steps, arrows, things marked to remove, notes. This is what the developer wants the code to do. Read the places it lists, then change the code. If it is unclear or a bad idea, ask first and leave the request open.
2. Check your change as you normally would.
3. Only when your edits are saved, on its own and not alongside them: `denest done <request> --note "<one sentence the developer sees>"`. This draws the map again from the new code. Compare it with what was asked and say plainly if something is missing. If no code needs to change, add `--unchanged` and say why. Sketched blocks go away: the map shows the code as it is now.

**A question about the map** asks for a fact, not for code. Read the code at the call it names, then use `denest correct --request <id> …`, or `denest done <id> --note "<why the map is right>"`.

## Correct a map
`denest correct --block n4 --runs Fast --evidence app/settings.py:3` says what a call really runs. DeNest checks the name at that line, keeps the correction for later maps and draws the map again. For a dictionary of choices repeat `--runs key=Class`. Add `--said "<their words>"` when it comes from the developer. Then tell them in one sentence what DeNest understood, and ask whether it is right.

## Questions about the code: Graphify, not DeNest
For where something is, who calls it or what a change affects, use [Graphify](https://github.com/Graphify-Labs/graphify) when the project has it (`graphify-out/graph.json`), unless the developer asks otherwise: `graphify def|callers|callees|affected|outline NAME`, `graphify query "<question>"`. Exit code 3 means the name is ambiguous: choose from the list it prints. Do not draw a map just to answer a question.

DeNest works without Graphify. It uses Graphify's graph only for **calls-only** maps of languages it does not read itself (Go, Java, Rust and others); when that is needed and missing, it prints how to add it. Ask the developer before installing anything. Always build with no AI: set `GRAPHIFY_BACKEND=none`, then `graphify extract . --code-only` the first time and `graphify update .` after code changes. Never connect its hosted service. On a calls-only map say so, and do not fill in steps, ifs or loops yourself.

## Keep in mind
- Maps are files in `.denest/` in the project. Before adding `.denest/` to the project's `.gitignore`, ask.
- Everything stays on this computer, apart from what you read yourself.
