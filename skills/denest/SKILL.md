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
Only when the developer wants to **see or plan** a flow. Run `denest map "<what>" --open` and name the function, `Class.method`, file or route if you know it. The map opens at once and fills in while you work; a bar on the page tells the developer that you are still checking and to wait. Then:

1. **Say at once, in one line**, that the map is open with its link, and that you are checking it. Always give the link whole: the part after `#` is its key, and without it the page does not open.
2. Compare it with the code and fix it (below), in as few commands as you can.
3. Explain it with `denest refine` in two or three goes, the main path first, so the page fills while they look. Explain only the top level; do the inside of a block when they ask about it.
4. Finish with `denest check --ok --note "<what you compared>"`. **This is what ends "still being checked" on the page**, so never leave it out.
5. Reply with one or two sentences from the map, and what is still not known. If it started at the wrong place, run it again with one of the other starts it lists. `denest redraw` draws a map again after the code changed; `denest read` prints it; `--level sub:<block>` prints the inside of one block.

## Compare every map with the code
DeNest reads code by rules, and rules miss things. **You are the check: never show a map you have not compared with its code.** The developer cannot see the code here, so a wrong arrow misleads them.

1. `denest map` ends with a check: the lines to read (`server.py:11-24`), what looks broken (`!`) and what it could not tell (`?`). Read those lines, and the function behind any step you are unsure of.
2. Follow the code from the first line to every way out: each return or yield, each error, each early exit. Ask of the map:
   - Does it start where the flow starts, and reach every end?
   - Is every step that matters there, in the right order, under the right condition?
   - Does each arrow carry what the code really hands over? Is any arrow there that the code does not have?
   - Is anything "not known" that you can find out by reading?
3. Put right what is wrong, all of it in one or two commands, as each draws the map again:
   - **What a call runs** (`not known`, `not certain`): `denest correct --block n4 --runs Class.method --evidence path:line`. Several at once, which is much quicker: `denest correct --file -` with `[{"block": "n4", "runs": ["Class.method"], "evidence": ["path:line"]}, …]` on standard input.
   - **A missing, wrong or false step or arrow**: `denest fix`. Each fix quotes the line that shows it; DeNest refuses one whose words are not there.

```
denest fix <<'EOF'
{"add": [{"id": "refuse", "name": "Refuse the call", "brief": "Too many calls are open", "desc": "Ends the call with RESOURCE_EXHAUSTED when the limit is reached. Nothing after it runs.", "when": "if the server is full", "at": "server.py:17", "quote": "context.abort("}],
 "connect": [{"from": "n4", "to": "refuse", "at": "server.py:16", "quote": "if self.active >= self.limit"}, {"from": "n7", "to": "n9", "data": "text", "at": "server.py:22", "quote": "yield from call.run"}],
 "remove": [{"from": "n5", "to": "n6", "data": "context", "why": "abort ends the call, so nothing reaches n6", "at": "server.py:17", "quote": "context.abort("}]}
EOF
```

   `"kind"` is step, input, result or error; `"frame": "g4"` puts a step inside a loop or path; `"level": "sub:n3"` fixes the inside of a block. An arrow without `"data"` means "then". `{"block": "n8", "why": …}` removes a step.
4. It agrees with the code when nothing is left to fix. Say so with `denest check --ok` at the very end, after the explanations.

Do the same for the inside of a block before you explain it (`denest check --level sub:<block>`). **Fix what the code shows, never what you suppose.** If you cannot tell from the code, leave it and tell the developer.

## Then make it readable
The new map shows code names. Explain it with `denest refine`, so a person who does not know the code can follow it. Do the same for the inside of a block when the developer asks about it (`denest read --level sub:<block>`).

1. Start from the code you read for the check.
2. For a block you cannot explain from its name, look it up with Graphify when the project has `graphify-out/graph.json` (`graphify explain|callees|outline NAME`), and read the function at the block's `path:line`, and what it calls when that decides what the step means.
3. Send the wording:

```
denest refine <<'EOF'
{"title": "Making an image from a prompt",
 "blocks": {"n31": {"name": "Remove the noise", "brief": "20 rounds, each a little less noise", "desc": "Takes random noise and the prompt as numbers. In each of 20 rounds the model guesses the noise and takes a part of it away, pulled toward the prompt. Gives a small, clean picture that still has to be enlarged. This is the slow part of the flow."},
            "g12_3": {"name": "If there is a negative prompt"}},
 "data": {"caption_embs": "prompt as numbers"},
 "sections": [{"name": "Understand the prompt", "brief": "Text becomes numbers", "desc": "Turns the text into numbers.", "blocks": ["n28", "n29"]}],
 "side": ["n35", "n36"]}
EOF
```

- **Names**: say what the step achieves in this flow, 2 to 5 words and at most 32 characters, in the developer's language. "Check audio settings", not "Check the settings"; "Transcribe each chunk", not "Run the call". A name that would fit any program is too vague.
- **`brief`**: the line under the name, at most 90 characters: the one fact that makes the step clear (the rule, the limit, the outcome). It must add to the name, not repeat it. Give one to every step.
- **`desc`**: the reader does not see the code, so explain what they would have learned from it, in 2 to 5 short sentences: what comes in; what happens, with the real rules, limits and numbers; what comes out and who uses it; what happens when it fails or is skipped. Say why it is there if the code shows it. Only what you read in the code.
- Frames (`g…`: loops, ifs, paths) take names too: "For each photo", "If shrinking is on". A block with a condition of its own (`[if shrink]`) takes `when` for it: `"when": "if shrinking is on"`.
- **Data**: short words for the names on the arrows, where the code name says little.
- **Sections** merge steps that serve one purpose into one block that opens, with a `brief` of at most 36 characters. Aim for 3 to 7 blocks on a level; leave a small level alone. A section stays fully inside or around a loop or path, and inputs and results stay outside.
- **Side details** (`side`): blocks a newcomer does not need for the story, such as settings, progress bars, logging and small options. They are hidden behind "side details" until the developer opens them. Never put a step there that makes or changes the result.
- **Only wording and grouping here.** A step, if or arrow that is missing or wrong is for `denest fix`.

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
3. Only when your edits are saved, on its own and not alongside them: `denest done <request> --note "<one sentence the developer sees>"`. This draws the map again from the new code. Compare it with the code and with what was asked, as above, explain the new steps, and say plainly if something is missing. If no code needs to change, add `--unchanged` and say why. Sketched blocks go away: the map shows the code as it is now.

**A question about the map** asks for a fact, not for code. Read the code at the call it names, then use `denest correct --request <id> …`, or `denest done <id> --note "<why the map is right>"`.

## Correct a map
`denest correct --block n4 --runs Fast --evidence app/settings.py:3` says what a call really runs. DeNest checks the name at that line, keeps the correction for later maps and draws the map again. For a dictionary of choices repeat `--runs key=Class`. Add `--said "<their words>"` when it comes from the developer. Then tell them in one sentence what DeNest understood, and ask whether it is right.

## Questions about the code: Graphify, not DeNest
For where something is, who calls it or what a change affects, use [Graphify](https://github.com/Graphify-Labs/graphify) when the project has it (`graphify-out/graph.json`), unless the developer asks otherwise: `graphify def|callers|callees|affected|outline NAME`, `graphify query "<question>"`. Exit code 3 means the name is ambiguous: choose from the list it prints. Do not draw a map just to answer a question.

DeNest works without Graphify. It uses Graphify's graph only for **calls-only** maps of languages it does not read itself (Go, Java, Rust and others); when that is needed and missing, it prints how to add it. Ask the developer before installing anything. Always build with no AI: set `GRAPHIFY_BACKEND=none`, then `graphify extract . --code-only` the first time and `graphify update .` after code changes. Never connect its hosted service. On a calls-only map say so, and do not fill in steps, ifs or loops yourself.

## Keep in mind
- Maps are files in `.denest/` in the project. Before adding `.denest/` to the project's `.gitignore`, ask.
- Everything stays on this computer, apart from what you read yourself.
