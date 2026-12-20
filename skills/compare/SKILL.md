---
name: compare
description: Show one flow of this code compared between two git branches on the DeNest canvas - steps added, deleted and modified - and close it when done. Use when the developer wants to see what a branch changes in a flow, compare their branch with main or another branch, or review a branch visually.
---

# Compare a flow between two branches

Run from the project folder:

`node "${CLAUDE_PLUGIN_ROOT}/bin/denest.mjs" <command>` (written `denest` below)

If that path still starts with a variable name, your agent did not fill it in: the plugin folder is two folders above this file. Use its full path.

1. **Which branches.** The current files, with changes not committed yet, are compared with the branch the developer names. If they name none, use the branch this one will be merged into (usually `main` or `master`), and say which you used. For two branches that are both not checked out: `denest compare <base> --head <branch>`. Never switch branches for this: DeNest reads the other one without touching the project. It uses what is on this computer, so if the branch may be out of date, say so; run `git fetch` only if the developer agrees.
2. **Which flow.**
   - The map they are looking at or just talked about: `denest compare main --map <map>`. Its names are kept.
   - A flow they name: `denest compare main "<function, file or route>"`.
   - "What did this branch change?": `denest compare main`. DeNest takes the flow that reaches the most changes, and lists changes outside it. Offer to compare another flow for those.
3. **Tell them** what the flow does differently now, in two or three sentences, with the link. Read the changed lines first with `git diff <base> -- <path>`: the map says *that* a step changed, not what it means. Say which changes lie outside the flow.
4. If the new steps have only code names, give them plain ones with `denest refine --map <comparison>` (blocks only, no sections: a closed section hides changes).

Meaning of the colors: **added** (green) is only in the current branch, **deleted** (red) only in the other, **modified** (yellow) is in both with different code, and **changed inside** (dashed yellow) is a step that is the same but runs something that changed.

When the developer is done, they press **Close comparison** on the canvas, or you run `denest close <comparison>`. Only close it when they say so. After more changes, `denest redraw <comparison>` compares again.

It compares Python, JavaScript and TypeScript. Maps read from skills and prompts, and calls-only maps, cannot be compared yet: say so and use `git diff`.
