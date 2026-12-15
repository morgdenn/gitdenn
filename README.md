<p align="center">
  <img src="public/logo.svg" alt="GitDenn logo" width="128" height="128" />
</p>

<h1 align="center">GitDenn — A Desktop Git Client</h1>

<p align="center">Built with Electron + simple-git. Visualizes commit history as an interactive branch graph.</p>

<p align="center"><a href="https://gitdenn.com"><strong>gitdenn.com</strong></a> — download for Windows, macOS and Linux</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-a6e22e.svg"></a>
  <img alt="Electron 28" src="https://img.shields.io/badge/Electron-28-66d9ef.svg">
  <img alt="Vanilla JS — no build step" src="https://img.shields.io/badge/Vanilla%20JS-no%20build%20step-f92672.svg">
</p>

## Features

**Repository**
- **Clone** any public or private Git repo via URL (with progress); the destination shows the new repo folder greyed out after the chosen folder, using the OS path separator
- **Quick clones and a remembered folder**: the Clone dialog offers the folder you last cloned into, and a *Download* choice: **Everything**, **Latest only** (shallow: newest commit of the default branch, quickest for a look) or **All history, files on demand** (blobless: every commit, file contents fetched when needed). A shallow repo shows a notice with **Get full history** to fill in the rest later
- **Clone from GitHub**: the Clone dialog has an *HTTPS URL* tab and a *From GitHub* tab. The second lists the GitHub users and organisations behind the repos already in your Repos list; pick one to see every repo of theirs you can access (private ones too when Git is signed in to GitHub; every account Git knows about is used, including ones set per folder through `includeIf`), filter it, and clone. Repos you already have show "in your repos" and just open
- **Open** existing local repositories
- **Recent repos** list (persisted in localStorage) — each repo gets a small icon: a logo/favicon file found in the project itself if there is one, otherwise the GitHub owner's avatar (organisation logo or personal profile picture); the same icon is shown beside the repo name in the toolbar
- **Open in GitHub / GitLab / Bitbucket** (named after the remote's host, hidden for other hosts) and **Open in VS Code**

**Commit graph**
- Branching/merging lane visualisation on an HTML Canvas, ordered newest-first
- Commit nodes rendered as **author-initial avatars**, coloured by lane
- **Right-angle (orthogonal) edge routing** with rounded corners
- Per-lane row tint; virtualised painting (only visible rows)
- **Commit detail panel** — author, date, SHA, ref badges, **full commit message**, file diff stats
- **Side-by-side file diff** — click a file in a commit to see the whole file split old/new with changes highlighted (toggle "Changes only", jump between changes with ↑/↓, **mini map** of the whole file (click/drag to scroll), `Esc` closes)
- **Multi-select** commits (Ctrl/Cmd-click, Shift-click range) and **squash** them into one via right-click (consecutive, non-merge commits on the current branch)

**Branches**
- Sidebar **branch tree** grouped by `/`, split into Local / Remote (resizable divider)
- **Long branch names**: if a branch name is cut off in the sidebar, hovering it shows the full name as a tooltip
- **Ahead/behind** indicators vs. upstream (`N↑` / `N↓`), kept live: local refs re-checked every 5s and a background `git fetch` every 60s; a quiet fetch also runs once right after a repo is opened (never prompts for a login, 30s timeout); a small spinner shows beside the repo in the Repos list while a fetch is running
- **Stale branches** (no commits for 3+ months — GitHub's own definition, computed locally from each branch tip's commit date) are dimmed in the branch lists; a **Hide/Show stale (N)** button in the panel header toggles them (remembered)
- **Open pull requests** — local branches that have an open GitHub PR show a small PR icon in place of the cloud icon, and so do matching `origin/...` remote branches (grey when it is a draft); hover for the title, click to open it on GitHub. Uses the GitHub login Git already has stored (no token prompt); refreshed together with each fetch (the 60s background fetch and right-click Fetch, under the same spinner), and otherwise cached for a minute
- **Unpushed commits highlight Push**: when the current branch is ahead of its remote, the toolbar Push button stays in its hover (highlighted) state and its tooltip shows the count; likewise Pull is highlighted when the remote has commits to pull down
- **Push goes straight through**; the force-push dialog only appears if the remote rejected the push (it has commits you don't)
- **Pull and rebase auto-stash** uncommitted changes first and restore them afterwards, so local edits no longer block a pull; common git failures are shown in plain language
- **Stashed** section in the Branches menu (only shown when stashes exist; click one to apply, pop or drop). **Stash** button in the Uncommitted changes panel: stash changes (optional message, untracked files included by default), with a count badge and a list to apply, pop or drop saved stashes. Each stash also appears in the graph as a single commit with a stash@{n} badge, so clicking it shows its files. Selecting a stash shows a green Pop button (with a dropdown for Apply and Drop) under the file list
- **Reopens your most recent repo on startup** (quietly falls back to the welcome screen if it has moved or been deleted)
- **Repos list** can be sorted A–Z or by most recent with the small button in its header (remembered); right-click a repo to **remove it from the list** (folder untouched) or **delete it from disk** (moved to the Recycle Bin / Trash, after a confirmation)
- **Local branches show whether they are on origin**: a muted cloud when the branch also exists on origin, an amber dashed struck-through cloud when it is local only
- **The cloud icon on each local branch shows its status** (worked out from local git data only, no login): grey cloud = also on the remote; yellow struck cloud = local only (never pushed); green struck cloud = **merged** (its work is already in the default branch, including squash and rebase merges); red struck cloud = **remote deleted** (it was pushed, the remote branch has since gone, and it isn't clearly merged). Hover the icon for a pop-out explaining its state.
- **Graph: the theme green is reserved for the default branch** (main/master first-parent line, incl. unpushed local commits); all other branches use a palette without green; the default branch is also pinned to the leftmost lane, and lanes are reused once a branch ends so the graph stays narrow. If the default branch is something else (e.g. staging) and a main/master exists too, main/master takes the leftmost lane and the default branch the second lane (in blue)
- **Open With** dropdown in the toolbar replaces the GitHub / VS Code buttons: GitHub, GitLab or Bitbucket (whichever hosts the remote), VS Code, Explorer (Finder on macOS) or Terminal (Windows Terminal if installed, Terminal.app on macOS) (Ctrl+Shift+E opens VS Code)
- **Version label** at the bottom of the sidebar (e.g. `v1.5.1  latest ✓`): checks GitHub once a day; click the version number to check again (a small spinner shows while it runs); the result reads **latest**, **update available (vX)** or **couldn't check**, and clicking it opens that release on GitHub; hover the number for the platform and Electron version
- **The commit details panel hides** while no commit is selected, giving the graph the full width; a small ✕ in its top-right corner closes it
- **Double-click a branch label in the graph to check it out** (a remote label switches to the matching local branch, or creates a tracking branch)
- **Cherry-pick** from the commit right-click menu: applies the selected commit(s), oldest first, onto the current branch; on conflict it stops so you can resolve it (see Conflicts)
- **Drop commit** from the commit right-click menu: removes the selected commit(s) from the current branch (rewrites history, so a pushed branch needs a force-push); if later commits depend on it, it is cancelled and nothing changes; uncommitted work is kept
- **Revert** from the commit right-click menu: adds a new commit that undoes the selected commit(s), newest first, without rewriting history; merge commits are undone relative to their first parent; on conflict it stops so you can resolve it (see Conflicts)
- **Word wrap** toggle in the side-by-side diff header (remembered); wrapped rows stay aligned across both panes
- **Copy filename / relative path** from the right-click menu on any file in a commit or in the uncommitted changes; in the uncommitted changes the same menu can stash just that file or folder into its own stash
- **Merge** from a branch's right-click menu: merges it into the current branch; on conflict it stops so you can resolve it (see Conflicts)
- **Conflicts** (merge, rebase, pull, cherry-pick): GitDenn notices an unfinished operation and shows a banner under the toolbar ("Rebasing x onto y · step 2 of 7 · 3 files need resolving") with **Continue**, **Skip commit** and **Abort** (and, for rebases, **Abort and merge instead**). Conflicted files are listed at the top of Uncommitted changes with a **View conflict** button (both versions in the side-by-side diff viewer: ours on the left, theirs on the right), one-click **Keep <branch>** / **Keep <branch>** buttons (named by branch, so the swapped meaning of "ours/theirs" during a rebase can't bite you; deleted-on-one-side files offer **Delete**), **Open in VS Code** (its merge editor) and **Mark resolved** (warns if conflict markers are left). Committing is paused until the operation is finished
- **List / tree view** toggle for the file lists in the right-hand panel (a commit's files and the uncommitted changes); the choice is remembered, and collapsed folders stay collapsed
- Right-click a local branch to **Pull branch** (fast-forwards it even if it isn't checked out), copy its name, rename, or delete (deleting the checked-out branch switches to the default branch first)
- Double-click a remote branch to check it out locally; double-click a local branch to switch
- **Create a branch**, **pull**, and **push** (auto-sets upstream) from the toolbar; **Fetch** is in the right-click menu of a repo in the Repos list

**Working directory (uncommitted changes)**
- A **WIP node** at the top of the graph for uncommitted changes, refreshed automatically
- Detail panel lists **Changes** and **Staged** files; stage/unstage individually or all
- **Commit** staged changes with a message box
- **✨ Generate commit message** — works from the **staged** files only, and is disabled until something is staged; a local heuristic (no AI service): learns your repo's commit style from recent history, takes the ticket id (e.g. `PROJ-123`) from the branch name, names touched functions/classes from the diff, and detects version bumps and whitespace-/comment-only changes. It writes a one-line subject only: the commit already lists its files, so they are not repeated in the message. Logic lives in `src/main/commit-message.js`.
- **Side-by-side diff for uncommitted files** — click a changed file to open the same full-width side-by-side diff used for commits, with a **Discard** button; stage/unstage via the row buttons

**UI**
- Monokai-inspired dark theme; no File/Edit/View menu bar (a small system menu on macOS), and on Windows a dark title bar that matches the toolbar. F12 or Ctrl/Cmd+Shift+I opens the developer tools
- Resizable, collapsible sidebar panels; resizable commit-list columns
- **Keyboard shortcuts**: `Esc` closes modals, `Cmd/Ctrl+R` refreshes, `Cmd/Ctrl+Shift+E` opens VS Code

## Setup

```bash
# 1. Enter the project folder
cd gitdenn

# 2. Install dependencies
npm install

# 3. Run the app
npm start

# Run in dev mode (hot reload: renderer edits reload the page,
# main-process edits restart the app)
npm run dev
```

## Requirements

- **Node.js** 18+ 
- **npm** 8+
- **Git** installed and available on your PATH

## Project Structure

```
gitdenn/
├── package.json
├── AGENTS.md              # Guide for AI assistants working on this repo
├── CLAUDE.md              # Pointer to AGENTS.md for Claude Code
├── src/
│   ├── main/
│   │   ├── main.js        # Electron main process — window, IPC, git ops
│   │   ├── preload.js     # Context bridge — exposes gitApp API to renderer
│   │   └── dev-reload.js  # Dev-only hot reload (active with --dev)
│   └── renderer/
│       ├── index.html     # App shell
│       ├── app.js         # UI logic + graph layout + canvas painter
│       ├── clone-browse.js # Clone dialog "From GitHub" tab
│       ├── ui.js          # Tiny buildless UI helper (html/raw/render/on)
│       └── styles/
│           └── app.css    # Dark theme styles
└── public/
    └── (icons etc.)
```

## Architecture

```
Renderer (index.html + app.js)
    ↕ window.gitApp (preload bridge)
Main process (main.js)
    ↕ simple-git
Local Git / Remote repos
```

The **graph layout engine** in `app.js` implements a lane-allocation algorithm:
- Assigns each commit a horizontal lane (column)
- Tracks open lanes that expect a parent commit
- Draws right-angle (orthogonal) connectors with rounded corners on an HTML Canvas
- Only paints visible rows (virtual scrolling) for performance

## Next Steps / Roadmap
- [x] Stage/unstage files
- [x] Commit from UI
- [x] Push / pull
- [x] Side-by-side file diff for uncommitted files (with discard)
- [x] Create branch
- [ ] Side-by-side diff opened in tabs
- [x] Branch delete / rename
- [x] Pull any branch, live ahead/behind with background fetch
- [x] Squash commits
- [x] Stash management (button in the uncommitted changes panel, apply / pop / drop)
- [ ] Search commits
- [ ] Drag-and-drop rebase

## Contributing

Contributions are welcome! Please read **[CONTRIBUTING.md](CONTRIBUTING.md)**
and **[AGENTS.md](AGENTS.md)** first — GitDenn is intentionally buildless
(vanilla JS, no bundler, no framework), and the guides explain the conventions.

## License

[MIT](LICENSE) © Morgan Denn
