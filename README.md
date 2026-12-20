# DeNest

See one flow of your code as a small map, change the map, and let your coding agent change the code.

![A map of an AI agent: on each turn it asks the model, checks each tool call, runs or refuses it, and trims the history](docs/map.png)

You ask Claude Code for a map of something, such as "map how an order is placed". DeNest draws it from the code: a few blocks for the steps, with the ifs and loops around them and the data between them. The map opens within seconds and says **Still being checked** while your agent compares it with the code and explains each step; wait for that to go away before you rely on it. You open it block by block. When you want a change, you add a step, connect it, mark something to remove or write a note, and press **Send**. (When you only change how the map looks, the button says **Save**.) Claude gets it with your next message, changes the code, and the map is drawn again from the new code.

- **The code draws the map; your agent checks and explains it.** Steps, ifs, loops and arrows come from the code. Your agent then compares the map with the code, explains each step in plain words, and fixes what is wrong or missing. Every fix must quote the line of code that shows it, and the map marks it as the agent's. What nobody could tell, the map says.
- **Local.** The map is a page on your own computer. No account, no server elsewhere, no telemetry, no API key.
- **Nothing is sent anywhere beyond your coding agent.** The agent sends what it reads to its own provider, as it always does.
- **Maps are files** in `.denest/` in your project. Sharing one is your choice: `denest export` makes a single HTML file that opens anywhere.

## Install

You need Node 20 or later, and Python 3 if you want maps of Python code.

**Claude Code**

```
/plugin marketplace add yoellevy/DeNest
/plugin install denest@denest
```

<details><summary><b>Codex</b></summary>

```
codex plugin marketplace add yoellevy/DeNest
```

Then open `/plugins` in Codex, choose DeNest and install it.

</details>
<details><summary><b>Cursor</b></summary>

```
git clone https://github.com/yoellevy/DeNest "$HOME/.cursor/plugins/local/denest"
```

Then restart Cursor.

</details>
<details><summary><b>Antigravity</b></summary>

```
agy plugin install https://github.com/yoellevy/DeNest
```

</details>
<details><summary><b>Another agent</b></summary>

Give it this prompt:

```
Install DeNest for me: https://github.com/yoellevy/DeNest
1. Clone it to a permanent folder and run "npm install --omit=dev" there.
2. Read skills/denest/SKILL.md and skills/compare/SKILL.md. They run bin/denest.mjs from that folder.
3. Add both skills to your own setup, in your own format, so you can use them in every project. Write the full path of bin/denest.mjs.
4. Run "node <folder>/bin/denest.mjs help" to check it, then tell me how to ask for a map.
```

</details>

In Claude Code, what you send from the map reaches the agent with your next message. In the others, say "take care of what I sent".

Start a new session and ask for a map. Installing also gets three packages from npm ([@babel/parser](https://www.npmjs.com/package/@babel/parser), [elkjs](https://www.npmjs.com/package/elkjs), [zod](https://www.npmjs.com/package/zod)). If they are missing, DeNest says so and your agent asks before getting them.

DeNest is **not** on npm. The npm package called `denest` is someone else's: do not install it.

**If you had the earlier, hosted DeNest plugin,** remove it first. It has the same name, and it sends the structure of your code to a server:

```
/plugin uninstall denest@denest
/plugin marketplace remove denest
```

## Use

Say it in your own words:

- "Map how a job is queued and run." Naming a function, file or route helps.
- "Show me what `SanaPipeline.forward` does."
- "Please take care of what I sent", after pressing Send. Any message works.
- "The map is wrong here: this runs `FastHead`." Claude checks that in the code, and DeNest remembers it for later maps.

On the canvas, double-click a block to open it, and press **Fit** to see the whole map again. Settings and other small things wait behind "side details". **Logic** shows the steps and the data between them, **Flow** what happens in order, and **Calls** who calls whom. Earlier versions are in the menu under History.

Claude runs the commands for you. To see them, ask it for `denest help`.

## Compare two branches

Ask "what does my branch change in this flow?" or run `/denest:compare`. DeNest draws the same flow from both branches as one map: added steps in green, deleted in red, modified in yellow, and it lists what changed outside the flow. It reads the other branch without switching to it or touching your files. Press **Close comparison** to go back to your map. It works for Python, JavaScript and TypeScript in a git repository.

## Which code it reads

| Language | Map |
|---|---|
| Python, JavaScript, TypeScript, React | Full: steps, ifs, loops, data |
| Godot GDScript | Partly |
| Skills, prompts, agent and plugin files (Markdown, JSON, YAML) | Read by Claude, checked against the file |
| Go, Java, Rust, C#, Ruby and others | Calls only, with Graphify |

**For people who build agents, skills and plugins:** an agent's loop in code is mapped like any other code. A flow written as instructions, such as a `SKILL.md`, is read by Claude instead. Every block must quote the line it comes from, and DeNest refuses it if the words are not there. The order and arrows are Claude's reading, so these maps look different and say so. A step that runs a script opens into the exact map of that script. Ask, for example, "map the flow of my review skill".

It reads code without running it. It does not follow everything: values chosen while the program runs, and code inside libraries, are marked as not known.

## With Graphify (optional)

[Graphify](https://github.com/Graphify-Labs/graphify) is a separate open-source tool that helps your agent find its way in a whole project: where something is, who calls it, what a change affects. DeNest is the map for you. They work well together, and DeNest uses Graphify's graph for the languages it does not read.

```
uv tool install graphifyy
```

(or `pip install graphifyy`, with a double y). Then, in your project, with the environment variable `GRAPHIFY_BACKEND` set to `none`:

```
graphify extract . --code-only
graphify claude install --project
```

The first line reads the code with no AI model. The second tells Claude to use Graphify for questions about the code, and changes `CLAUDE.md` and `.claude/` in your project. Without `GRAPHIFY_BACKEND=none` and `--code-only`, Graphify may send documents and images to an AI model.

## What it keeps

Everything is in `.denest/` in your project. The maps are in `store.json`, and what you corrected is in `corrections.json`. The address and key of the local page are in `session.json`, which git ignores. The page is served to your computer only (`127.0.0.1`) and needs that key; the link Claude gives you contains it. The small local server stops by itself half an hour after you close the page.

To remove DeNest, uninstall the plugin and delete `.denest/`.

## Contribute

See [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under [Apache-2.0](LICENSE); credits are in [NOTICE](NOTICE).
