---
name: denest
description: Draw a map of one flow of this code on a local canvas (steps, ifs, loops and the data between them), and handle what the developer sends back from it. Not for plain questions about the code. Use when the developer asks to map, draw, show, visualize or plan a flow, when a message carries a DeNest canvas request, or when they say a map is wrong.
---

# DeNest

DeNest draws a small map of **one flow** from the code, on this computer. The developer opens it step by step, edits it and sends it back to you. Run its commands with Bash from the project folder:

`node "${CLAUDE_PLUGIN_ROOT}/bin/denest.mjs" <command>` (written `denest` below)

If it says setup is needed, ask the developer before running `denest setup`: it downloads three packages from npm, once.

## Make a map
Only when the developer wants to **see or plan** a flow. Run `denest map "<what>"` and name the function, `Class.method`, file or route if you know it. Reply with the link and one or two sentences from what it printed, and say what it lists as not seen. If it started at the wrong place, run it again with one of the other starts it lists. `denest redraw` draws a map again after the code changed; `denest read` prints it; `--level sub:<block>` prints the inside of one block.

**Never draw, add or describe a block the map does not have.** The map comes from the code. Where it could not tell what a call runs, and that matters, use `denest correct`.

Maps show code names. If the developer asks for plain names: `denest name n3="Encode the prompt" n5="Remove noise"`.

## Handle a request from the canvas
Requests arrive with the developer's next message (or run `denest requests`).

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
