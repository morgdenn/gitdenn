const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage, Menu } = require('electron');
const path = require('path');
const simpleGit = require('simple-git');
const fs = require('fs');
const { exec, spawn } = require('child_process');

let mainWindow;

// No File / Edit / View / Window / Help bar on Windows and Linux. macOS keeps a
// small system menu (Edit is needed there for Cmd+C / Cmd+V in text boxes).
function setupMenu() {
  if (process.platform !== 'darwin') { Menu.setApplicationMenu(null); return; }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [
      { role: 'about' }, { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
      { type: 'separator' }, { role: 'quit' },
    ] },
    { label: 'Edit', submenu: [
      { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
    ] },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }] },
  ]));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#1a1b26',
    title: 'GitDenn',
    autoHideMenuBar: true,
    // macOS: traffic lights inset into the window. Windows: the app's own dark
    // title bar with the system window buttons drawn over it in matching colours.
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : (process.platform === 'win32' ? 'hidden' : 'default'),
    ...(process.platform === 'win32' ? { titleBarOverlay: { color: '#272822', symbolColor: '#c9c9c1', height: 43 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    icon: path.join(__dirname, '../../public/icon.png'),
  });

  // The menu that carried the dev-tools shortcuts is gone, so keep F12 and
  // Ctrl/Cmd+Shift+I for debugging.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const k = String(input.key).toLowerCase();
    if (k === 'f12' || ((input.control || input.meta) && input.shift && k === 'i')) {
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    }
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
}

app.whenReady().then(() => {
  setupMenu();
  createWindow();
  if (process.argv.includes('--dev')) {
    require('./dev-reload').watchForReload(() => mainWindow);
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

// ─── IPC Handlers ────────────────────────────────────────────────────────────

// Clone a repository
// mode: 'full' (everything), 'shallow' (latest commit of the default branch only) or
// 'blobless' (all history, but file contents are downloaded only when needed).
const CLONE_MODES = {
  full: [],
  shallow: ['--depth', '1', '--single-branch'],
  blobless: ['--filter=blob:none'],
};
ipcMain.handle('git:clone', async (event, { url, targetDir, mode }) => {
  try {
    const git = simpleGit({
      progress({ method, stage, progress: p }) {
        if (p !== undefined) {
          event.sender.send('git:clone-progress', { method, stage, progress: p });
        }
      },
    });

    await git.clone(url, targetDir, CLONE_MODES[mode] || []);

    return { success: true, path: targetDir };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Is this a shallow clone (history cut off)? Used to offer "Get full history".
ipcMain.handle('git:isShallow', async (event, { repoPath }) => {
  const r = await gitRun(repoPath, ['rev-parse', '--is-shallow-repository']);
  return { success: r.code === 0, shallow: r.stdout.trim() === 'true' };
});

// Turn a shallow / single-branch clone into a normal full one: every branch, all history.
ipcMain.handle('git:unshallow', async (event, { repoPath }) => {
  try {
    await gitRun(repoPath, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']);
    const r = await gitRun(repoPath, ['fetch', '--unshallow', '--tags', 'origin'], { GCM_INTERACTIVE: 'auto' });
    if (r.code !== 0) {
      // Already complete? (--unshallow errors on a repo that is not shallow.) Fetch normally then.
      const r2 = await gitRun(repoPath, ['fetch', '--tags', 'origin'], { GCM_INTERACTIVE: 'auto' });
      if (r2.code !== 0) return { success: false, error: (r.stderr || r2.stderr).trim() };
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Pick a folder to clone into
ipcMain.handle('dialog:chooseFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    title: 'Choose destination folder',
  });
  return result.canceled ? null : result.filePaths[0];
});

// Open an existing local repo
ipcMain.handle('dialog:openRepo', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: 'Open repository',
  });
  if (result.canceled) return null;
  const repoPath = result.filePaths[0];
  // Check it's actually a git repo
  try {
    const git = simpleGit(repoPath);
    await git.status();
    return repoPath;
  } catch {
    return { error: 'Not a valid git repository.' };
  }
});

// Get commit log with graph data
ipcMain.handle('git:log', async (event, { repoPath }) => {
  try {
    const git = simpleGit(repoPath);

    const logResult = await git.log([
      '--all',
      '--date-order',
      '--format=%H%n%P%n%an%n%ae%n%at%n%s%n%D%n---END---',
      '-500',
    ]);

    const raw = logResult.all ? null : null; // unused, using raw below
    // Every stash (not just the newest one, which is all --all reaches), so each
    // can be found and selected in the graph.
    let stashes = [];
    try {
      const so = await git.raw(['stash', 'list', '--format=%H %P']);
      stashes = so.split(/\r?\n/).filter(Boolean).map((line, i) => {
        const [sha, ...parents] = line.trim().split(' ');
        return { sha, parents, index: i };
      });
    } catch (e) { stashes = []; }

    const rawLog = await git.raw([
      'log',
      '--all',
      ...stashes.map(s => s.sha),
      '--date-order',
      '--format=%H%n%P%n%an%n%ae%n%at%n%s%n%D%n---END---',
      '-500',
    ]);

    let commits = parseRawLog(rawLog);
    if (stashes.length) {
      // A stash is a merge of the working-tree commit with an "index on …" commit
      // (and an optional untracked-files commit). Hide those helpers, show the stash
      // as one commit hanging off the commit it was made on.
      const helpers = new Set(stashes.flatMap(s => s.parents.slice(1)));
      const byStash = new Map(stashes.map(s => [s.sha, s]));
      commits = commits.filter(c => !helpers.has(c.sha)).map(c => {
        const st = byStash.get(c.sha);
        return st ? { ...c, parents: c.parents.slice(0, 1), refs: [`stash: stash@{${st.index}}`], isStash: true } : c;
      });
    }
    const branches = await git.branch(['-a']);
    const status = await git.status();
    const remotes = await git.getRemotes(true);
    const origin = remotes.find(r => r.name === 'origin') || remotes[0];
    const remoteUrl = origin && origin.refs ? origin.refs.fetch : null;

    let head = null;
    try { head = (await git.revparse(['HEAD'])).trim(); } catch (e) { head = null; }

    const { tracking, branchShas, branchDates, defaultBranch } = await readRefInfo(git);

    return {
      success: true,
      commits,
      branches: branches.all,
      branchShas,
      branchDates,
      defaultBranch,
      currentBranch: branches.current,
      remoteUrl,
      head,
      tracking,
      status: {
        modified: status.modified.length,
        staged: status.staged.length,
        untracked: status.not_added.length,
        changed: status.files.length,
      },
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Get diff for a commit
ipcMain.handle('git:commitDiff', async (event, { repoPath, sha }) => {
  try {
    const git = simpleGit(repoPath);
    // -m --first-parent: for merge commits, diff against the first parent only.
    const flags = ['--format=', '-M', '-m', '--first-parent'];
    const diff = await git.show([sha, '--stat', ...flags]);
    const fullDiff = await git.show([sha, ...flags]);
    // Exact file paths (same order as --stat), including rename old/new paths.
    const numstat = await git.raw(['show', sha, '--numstat', '-z', ...flags]);
    const files = parseNumstatZ(numstat);
    return { success: true, stat: diff, diff: fullDiff, files };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Unified diff of one file within a commit. `context` 'full' returns the whole
// file with changes marked (for side-by-side); anything else gives 5 lines of
// context. For a rename, pass oldFile so git pairs the two paths.
ipcMain.handle('git:commitFileDiff', async (event, { repoPath, sha, file, oldFile, context }) => {
  try {
    const git = simpleGit(repoPath);
    const paths = oldFile && oldFile !== file ? [oldFile, file] : [file];
    const unified = context === 'full' ? 1000000 : 5;
    const diff = await git.raw([
      'show', sha, '--format=', '-M', '-m', '--first-parent', '--no-color',
      `--unified=${unified}`, '--', ...paths,
    ]);
    return { success: true, diff };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Parse `git show --numstat -z` output into [{ path, oldPath, adds, dels }].
function parseNumstatZ(out) {
  const tokens = out.split('\0');
  const files = [];
  for (let i = 0; i < tokens.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(tokens[i].replace(/^\n+/, ''));
    if (!m) continue;
    const adds = m[1] === '-' ? 0 : +m[1];
    const dels = m[2] === '-' ? 0 : +m[2];
    if (m[3] === '') { // rename/copy: next two tokens are old, new
      files.push({ path: tokens[i + 2], oldPath: tokens[i + 1], adds, dels });
      i += 2;
    } else {
      files.push({ path: m[3], oldPath: null, adds, dels });
    }
  }
  return files;
}

// Checkout a branch or commit
ipcMain.handle('git:checkout', async (event, { repoPath, ref }) => {
  try {
    const git = simpleGit(repoPath);
    await git.checkout(ref);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Check out a remote branch as a local tracking branch.
// remoteBranch is the sidebar value, e.g. "remotes/origin/feature/x".
ipcMain.handle('git:checkoutRemote', async (event, { repoPath, remoteBranch }) => {
  try {
    const git = simpleGit(repoPath);
    const remoteRef = remoteBranch.replace(/^remotes\//, ''); // origin/feature/x
    const slash = remoteRef.indexOf('/');
    const localName = slash >= 0 ? remoteRef.slice(slash + 1) : remoteRef; // feature/x

    if (localName === 'HEAD' || remoteRef.endsWith('/HEAD')) {
      return { success: false, error: 'Cannot check out a symbolic HEAD ref.' };
    }

    // If the local branch already exists, just switch to it; otherwise create
    // it tracking the remote ref.
    const localBranches = await git.branchLocal();
    if (localBranches.all.includes(localName)) {
      await git.checkout(localName);
    } else {
      await git.checkout(['-b', localName, '--track', remoteRef]);
    }
    return { success: true, branch: localName };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Working-directory status with per-file staged/unstaged state
ipcMain.handle('git:status', async (event, { repoPath }) => {
  try {
    const git = simpleGit(repoPath);
    const st = await git.status();
    const files = st.files.map(f => {
      const untracked = f.index === '?' && f.working_dir === '?';
      const staged = !untracked && f.index !== ' ' && f.index !== '';
      const unstaged = untracked || (f.working_dir !== ' ' && f.working_dir !== '');
      const conflicted = st.conflicted.includes(f.path);
      return { path: f.path, index: f.index, working_dir: f.working_dir, staged, unstaged, untracked, conflicted };
    });
    return {
      success: true,
      files,
      counts: {
        modified: st.modified.length,
        staged: st.staged.length,
        untracked: st.not_added.length,
        changed: st.files.length,
      },
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Unified diff for a single working-directory file
// `context` 'full' returns the whole file with changes marked (side-by-side).
ipcMain.handle('git:fileDiff', async (event, { repoPath, file, staged, untracked, context }) => {
  try {
    const git = simpleGit(repoPath);
    const unified = `--unified=${context === 'full' ? 1000000 : 5}`;
    let diff;
    if (staged) {
      diff = await git.diff(['--cached', '--no-color', unified, '--', file]);
    } else if (untracked) {
      // Untracked files have no git diff — show their contents as all additions.
      let content = '';
      try { content = fs.readFileSync(path.join(repoPath, file), 'utf8'); } catch (e) {}
      const lines = content.split('\n');
      if (lines.length && lines[lines.length - 1] === '') lines.pop();
      diff = lines.length
        ? `@@ -0,0 +1,${lines.length} @@\n` + lines.map(l => '+' + l).join('\n')
        : '';
    } else {
      diff = await git.diff(['--no-color', unified, '--', file]);
    }
    return { success: true, diff };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Discard a file's changes: delete it if untracked, else restore it to HEAD
ipcMain.handle('git:discard', async (event, { repoPath, file, untracked }) => {
  try {
    if (untracked) {
      fs.rmSync(path.join(repoPath, file), { force: true });
    } else {
      await simpleGit(repoPath).raw(['checkout', 'HEAD', '--', file]);
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Stage the given paths (git add)
ipcMain.handle('git:stage', async (event, { repoPath, paths }) => {
  try {
    await simpleGit(repoPath).add(paths);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Unstage the given paths (git reset -- <paths>)
ipcMain.handle('git:unstage', async (event, { repoPath, paths }) => {
  try {
    await simpleGit(repoPath).reset(['--', ...paths]);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Stage everything (git add -A)
ipcMain.handle('git:stageAll', async (event, { repoPath }) => {
  try {
    await simpleGit(repoPath).raw(['add', '-A']);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Unstage everything (git reset)
ipcMain.handle('git:unstageAll', async (event, { repoPath }) => {
  try {
    await simpleGit(repoPath).raw(['reset']);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Push the current branch (setting upstream if it has none)
ipcMain.handle('git:push', async (event, { repoPath }) => {
  try {
    const git = simpleGit(repoPath);
    const status = await git.status();
    const branch = status.current;
    if (status.tracking) {
      await git.push();
    } else {
      await git.push(['-u', 'origin', branch]);
    }
    return { success: true, branch };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('git:pushForce', async (event, { repoPath }) => {
  try {
    const git = simpleGit(repoPath);
    const status = await git.status();
    const branch = status.current;
    if (status.tracking) {
      await git.push(['--force-with-lease']);
    } else {
      await git.push(['-u', 'origin', branch, '--force-with-lease']);
    }
    return { success: true, branch };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── Smart (heuristic) commit message generation ─────────────────────────────
// Gathers git facts here; the actual wording lives in commit-message.js (pure).
const { buildCommitMessage } = require('./commit-message');

// Parse `git ... --name-status -z` into [{ status, path, oldPath }].
function parseNameStatusZ(out) {
  const t = out.split('\0');
  const files = [];
  for (let i = 0; i < t.length; i++) {
    const code = (t[i] || '').replace(/^\n+/, '');
    if (!code) continue;
    if (code[0] === 'R' || code[0] === 'C') { files.push({ status: code[0], oldPath: t[i + 1], path: t[i + 2] }); i += 2; }
    else { files.push({ status: code[0], path: t[i + 1], oldPath: null }); i += 1; }
  }
  return files;
}

// Suggest a commit message. Without `sha`, describes the STAGED changes only (and says so
// when nothing is staged); with `sha`, that commit's changes.
ipcMain.handle('git:suggestCommit', async (event, { repoPath, sha }) => {
  try {
    const git = simpleGit(repoPath);
    const safe = async fn => { try { return await fn(); } catch (e) { return ''; } };
    const NS = ['--name-status', '-z', '-M'];
    const NUM = ['--numstat', '-z', '-M'];
    let nameStatus, numstat, diffText;

    if (sha) {
      const f = ['--format=', '-m', '--first-parent', '-M'];
      nameStatus = await git.raw(['show', ...f, '--name-status', '-z', sha]);
      numstat = await git.raw(['show', ...f, '--numstat', '-z', sha]);
      diffText = await git.raw(['show', ...f, sha]);
    } else {
      nameStatus = await git.raw(['diff', '--cached', ...NS]);
      numstat = await git.raw(['diff', '--cached', ...NUM]);
      diffText = await git.raw(['diff', '--cached', '-M']);
      if (!nameStatus.replace(/\0/g, '').trim()) return { success: true, message: '', nothingStaged: true };
    }

    const stats = parseNumstatZ(numstat);
    const files = parseNameStatusZ(nameStatus).map((f, i) => ({
      ...f, adds: stats[i] ? stats[i].adds : 0, dels: stats[i] ? stats[i].dels : 0,
    }));
    if (!files.length) return { success: true, message: '' };

    // Context for style/ticket learning (only for new commits).
    let branch = '', history = [], mergeMsg = '';
    if (!sha) {
      branch = (await safe(() => git.raw(['rev-parse', '--abbrev-ref', 'HEAD']))).trim();
      history = (await safe(() => git.raw(['log', '-n', '40', '--format=%s']))).split('\n').filter(Boolean);
      const mm = (await safe(() => git.raw(['rev-parse', '--git-path', 'MERGE_MSG']))).trim();
      if (mm) { try { mergeMsg = fs.readFileSync(path.resolve(repoPath, mm), 'utf8').replace(/^#.*$/gm, '').trim(); } catch (e) { /* none */ } }
    }

    const r = buildCommitMessage({ files, diffText: diffText.slice(0, 600000), branch, history, mergeMsg });
    return { success: true, message: r.message, subject: r.subject, body: r.body };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── Project icon (logo / favicon found inside the repo) ─────────────────────
// Looks for an obvious logo or icon file in the repo's working tree (root and a
// few conventional asset folders). Returns a small data URL, or null.
const ICON_DIRS = ['', 'assets', 'asset', 'images', 'img', 'static', 'public', 'resources', 'build',
  'docs', '.github', 'media', 'brand', 'branding', 'icons', 'src', 'src/assets', 'src/renderer',
  'src/renderer/assets', 'app', 'web', 'www'];
const ICON_EXT_SCORE = { '.png': 10, '.svg': 9, '.webp': 7, '.ico': 6, '.jpg': 4, '.jpeg': 4 };

function scoreIconFile(name, dir) {
  const ext = path.extname(name).toLowerCase();
  if (!(ext in ICON_EXT_SCORE)) return 0;
  const stem = name.slice(0, -ext.length).toLowerCase();
  if (/sprite|social|banner|og[-_]|screenshot|preview|hero|background|placeholder|arrow|chevron|spinner/.test(stem)) return 0;
  let s = 0;
  if (stem === 'logo') s = 100;
  else if (stem === 'favicon') s = 95;
  else if (/^(app[-_]?)?icon$/.test(stem)) s = 90;
  else if (/^(logo|icon|favicon|brand|mark)[-_.]?[\w.-]*$/.test(stem) || /[-_.](logo|icon)$/.test(stem)) s = 70;
  else if (/logo|favicon/.test(stem)) s = 55;
  else if (/icon/.test(stem)) s = 40;
  else return 0;
  if (dir === '') s += 30;
  else if (/^(assets|asset|images|img|static|public|resources|build|branding|brand|media)$/.test(dir)) s += 15;
  return s + ICON_EXT_SCORE[ext];
}

function findProjectIcon(repoPath) {
  let best = null;
  for (const dir of ICON_DIRS) {
    let entries;
    try { entries = fs.readdirSync(path.join(repoPath, dir), { withFileTypes: true }); } catch (e) { continue; }
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const score = scoreIconFile(ent.name, dir);
      if (score <= 0) continue;
      const full = path.join(repoPath, dir, ent.name);
      let size = 0;
      try { size = fs.statSync(full).size; } catch (e) { continue; }
      if (!size || size > 2 * 1024 * 1024) continue;
      if (!best || score > best.score) best = { score, full, rel: path.posix.join(dir.replace(/\\/g, '/'), ent.name), size };
    }
  }
  return best;
}

ipcMain.handle('repo:projectIcon', async (event, { repoPath }) => {
  try {
    const found = findProjectIcon(repoPath);
    if (!found) return { success: true, icon: null };
    const ext = path.extname(found.full).toLowerCase();
    if (ext === '.svg') {
      if (found.size > 100 * 1024) return { success: true, icon: null };
      const b64 = fs.readFileSync(found.full).toString('base64');
      return { success: true, icon: `data:image/svg+xml;base64,${b64}`, file: found.rel };
    }
    // Raster: downscale so the stored icon is tiny.
    const img = nativeImage.createFromPath(found.full);
    if (img.isEmpty()) return { success: true, icon: null };
    const { width, height } = img.getSize();
    const scale = 48 / Math.max(width, height);
    const small = scale < 1 ? img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' }) : img;
    return { success: true, icon: small.toDataURL(), file: found.rel };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── GitHub organisation icon ────────────────────────────────────────────────
// If a repo's origin is on GitHub, return its owner's avatar (organisation logo
// or the person's profile picture) as a small data URL; null for non-GitHub remotes.
// Only the public owner name is sent to GitHub (no login, generic UA).
ipcMain.handle('github:orgIcon', async (event, { repoPath }) => {
  try {
    const git = simpleGit(repoPath);
    let url = '';
    try { url = (await git.raw(['remote', 'get-url', 'origin'])).trim(); }
    catch (e) {
      const remotes = await git.getRemotes(true);
      url = remotes[0] && remotes[0].refs ? remotes[0].refs.fetch : '';
    }
    const m = /github\.com[:/]([^/\s]+)\/[^/\s]+?(?:\.git)?\/?$/i.exec(url);
    if (!m) return { success: true, org: null, icon: null };
    const owner = m[1];

    // github.com/<owner>.png redirects to the avatar. Unlike the API (60 calls an hour without a
    // login, which other tools on the same network can easily use up) it has no tight limit.
    const img = await fetch(`https://github.com/${encodeURIComponent(owner)}.png?size=64`, { headers: { 'User-Agent': 'GitDenn' } });
    if (!img.ok) return { success: false, error: `Avatar download failed (${img.status})` };
    const type = (img.headers.get('content-type') || 'image/png').split(';')[0];
    if (!type.startsWith('image/')) return { success: false, error: 'Avatar download returned something other than an image' };
    const buf = Buffer.from(await img.arrayBuffer());
    return { success: true, org: owner, icon: `data:${type};base64,${buf.toString('base64')}` };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Pull the current branch from its upstream
// Turn the most common raw git failures into something readable; otherwise keep
// the original text (minus the noisy line-ending warnings).
function friendlyPullError(err) {
  const msg = String(err && err.message || err);
  if (/CONFLICT|Automatic merge failed|could not apply|Applying autostash resulted in conflicts/i.test(msg)) {
    return 'The pull brought in changes that conflict with yours. Resolve the conflicted files, then commit (your stashed changes, if any, are kept in "git stash").\n\n' + msg;
  }
  return msg.split('\n').filter(l => !/^warning: in the working copy/i.test(l)).join('\n').trim();
}

// Pulls stash uncommitted changes first and restore them afterwards (--autostash),
// so local edits to files the pull touches no longer block it.
ipcMain.handle('git:pull', async (event, { repoPath }) => {
  try {
    await simpleGit(repoPath).pull(['--autostash']);
    return { success: true };
  } catch (err) {
    return { success: false, error: friendlyPullError(err), conflict: await opActive(repoPath) };
  }
});

// Pull a specific local branch. The checked-out branch gets a normal pull; any
// other branch is fast-forwarded from its upstream without checking it out
// (`git fetch <remote> <remoteRef>:<branch>` refuses non-fast-forward updates).
ipcMain.handle('git:pullBranch', async (event, { repoPath, branch }) => {
  try {
    const git = simpleGit(repoPath);
    const current = (await git.raw(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    if (current === branch) {
      await git.pull(['--autostash']);
      return { success: true, upToDate: false };
    }
    const cfg = async key => {
      try { return (await git.raw(['config', '--get', key])).trim(); } catch (e) { return ''; }
    };
    const remote = await cfg(`branch.${branch}.remote`);
    const merge = await cfg(`branch.${branch}.merge`);
    if (!remote || !merge) {
      return { success: false, error: `'${branch}' has no upstream branch to pull from.` };
    }
    const before = (await git.raw(['rev-parse', `refs/heads/${branch}`])).trim();
    await git.raw(['fetch', remote, `${merge}:refs/heads/${branch}`]);
    const after = (await git.raw(['rev-parse', `refs/heads/${branch}`])).trim();
    return { success: true, upToDate: before === after };
  } catch (err) {
    const msg = /non-fast-forward|rejected/i.test(err.message)
      ? `Cannot fast-forward '${branch}' — it has diverged from its upstream. Check it out and pull/rebase instead.`
      : friendlyPullError(err);
    return { success: false, error: msg };
  }
});

ipcMain.handle('git:pullRebase',async (event, { repoPath }) => {
  try {
    await simpleGit(repoPath).pull(['--rebase', '--autostash']);
    return { success: true };
  } catch (err) {
    return { success: false, error: friendlyPullError(err), conflict: await opActive(repoPath) };
  }
});

// ─── Merge / rebase / cherry-pick conflicts ───────────────────────────────────
// Run git, returning the exit code and both output streams instead of throwing.
// GIT_EDITOR=true so "continue" never opens an editor.
function gitRun(repoPath, args, extraEnv, timeoutMs) {
  const env = { ...process.env, GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0', ...(extraEnv || {}) };
  return new Promise(resolve => {
    require('child_process').execFile('git', args, { cwd: repoPath, env, windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: timeoutMs || 0 },
      (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}

const _gitDirCache = new Map();
async function absGitDir(repoPath) {
  if (_gitDirCache.has(repoPath)) return _gitDirCache.get(repoPath);
  const r = await gitRun(repoPath, ['rev-parse', '--absolute-git-dir']);
  const dir = r.code === 0 ? r.stdout.trim() : '';
  if (dir) _gitDirCache.set(repoPath, dir);
  return dir;
}
function readSmall(p) { try { return fs.readFileSync(p, 'utf8').trim(); } catch (e) { return ''; } }

// Which operation (if any) is stopped half-way, and enough detail to describe it.
// `ourLabel` / `theirLabel` are what git calls "ours" and "theirs" for that
// operation, translated to branch names (they are the other way round to what
// people expect during a rebase: "ours" is the branch being rebased onto).
async function readOpState(repoPath) {
  const gd = await absGitDir(repoPath);
  if (!gd) return { op: null };
  const has = n => fs.existsSync(path.join(gd, n));
  let op = null;
  if (has('rebase-merge') || has('rebase-apply')) op = 'rebase';
  else if (has('MERGE_HEAD')) op = 'merge';
  else if (has('CHERRY_PICK_HEAD')) op = 'cherry-pick';
  else if (has('REVERT_HEAD')) op = 'revert';
  if (!op) return { op: null };

  const nameFor = async sha => {
    if (!sha) return '';
    const r = await gitRun(repoPath, ['for-each-ref', '--points-at', sha, '--format=%(refname:short)']);
    const refs = r.stdout.split(/\r?\n/).map(x => x.trim()).filter(x => x && x !== 'origin' && !x.endsWith('/HEAD'));
    return refs[0] || sha.slice(0, 7);
  };
  const currentBranch = async () => (await gitRun(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();

  const info = { op, step: 0, total: 0, ourLabel: '', theirLabel: '', branch: '', onto: '', canSkip: false, ontoIsRef: false };
  if (op === 'rebase') {
    const dir = has('rebase-merge') ? 'rebase-merge' : 'rebase-apply';
    const read = n => readSmall(path.join(gd, dir, n));
    info.branch = read('head-name').replace(/^refs\/heads\//, '');
    const ontoSha = read('onto');
    info.onto = await nameFor(ontoSha);
    info.ontoIsRef = !!info.onto && info.onto !== ontoSha.slice(0, 7);
    info.step = parseInt(dir === 'rebase-merge' ? read('msgnum') : read('next'), 10) || 0;
    info.total = parseInt(dir === 'rebase-merge' ? read('end') : read('last'), 10) || 0;
    info.ourLabel = info.onto;
    info.theirLabel = info.branch;
    info.canSkip = true;
  } else if (op === 'merge') {
    info.ourLabel = await currentBranch();
    info.theirLabel = await nameFor(readSmall(path.join(gd, 'MERGE_HEAD')));
  } else if (op === 'cherry-pick') {
    info.ourLabel = await currentBranch();
    info.theirLabel = 'commit ' + readSmall(path.join(gd, 'CHERRY_PICK_HEAD')).slice(0, 7);
    info.canSkip = true;
  } else {
    info.ourLabel = await currentBranch();
    info.theirLabel = 'the revert';
  }
  const c = await gitRun(repoPath, ['diff', '--name-only', '--diff-filter=U']);
  info.conflicts = c.stdout.split(/\r?\n/).filter(Boolean).length;
  return info;
}
async function opActive(repoPath) {
  try { return !!(await readOpState(repoPath)).op; } catch (e) { return false; }
}

ipcMain.handle('git:opState', async (event, { repoPath }) => {
  try {
    // Cheap check first (a few file lookups) so the 2-second poll costs nothing when idle.
    return { success: true, ...(await readOpState(repoPath)) };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Which sides of a conflict still have the file. XY is git's two-letter code.
function sideHasFile(xy, side) {
  switch (xy) {
    case 'UU': case 'AA': return true;
    case 'AU': return side === 'ours';   // added by us
    case 'UA': return side === 'theirs'; // added by them
    case 'DU': return side === 'theirs'; // deleted by us
    case 'UD': return side === 'ours';   // deleted by them
    default: return false;               // DD
  }
}
function safeRepoFile(repoPath, file) {
  if (typeof file !== 'string' || !file || file.startsWith('-')) return null;
  const abs = path.resolve(repoPath, file);
  const root = path.resolve(repoPath) + path.sep;
  return abs.startsWith(root) ? abs : null;
}

// action 'take': keep one side of a conflicted file (side 'ours' | 'theirs');
// if that side deleted the file, the file is deleted. action 'mark': the file was
// edited by hand, stage it as resolved (refuses leftover conflict markers unless force).
ipcMain.handle('git:resolveFile', async (event, { repoPath, file, action, side, force }) => {
  try {
    const abs = safeRepoFile(repoPath, file);
    if (!abs) return { success: false, error: 'Invalid file.' };
    const st = await gitRun(repoPath, ['status', '--porcelain=v1', '-z', '--', file]);
    const entry = st.stdout.split('\0').find(e => e.length > 3 && e.slice(3) === file);
    const xy = entry ? entry.slice(0, 2) : '';
    if (!['UU', 'AA', 'DD', 'AU', 'UA', 'DU', 'UD'].includes(xy)) return { success: false, error: 'That file is not in conflict (it may already be resolved).' };

    if (action === 'take') {
      if (side !== 'ours' && side !== 'theirs') return { success: false, error: 'Invalid side.' };
      if (sideHasFile(xy, side)) {
        const co = await gitRun(repoPath, ['checkout', `--${side}`, '--', file]);
        if (co.code !== 0) return { success: false, error: co.stderr.trim() || 'Could not check out that version.' };
        const ad = await gitRun(repoPath, ['add', '--', file]);
        if (ad.code !== 0) return { success: false, error: ad.stderr.trim() };
      } else {
        const rm = await gitRun(repoPath, ['rm', '-f', '--', file]);
        if (rm.code !== 0) return { success: false, error: rm.stderr.trim() };
      }
      return { success: true };
    }
    if (action === 'mark') {
      if (!force && fs.existsSync(abs)) {
        let text = '';
        try { if (fs.statSync(abs).size < 4 * 1024 * 1024) text = fs.readFileSync(abs, 'utf8'); } catch (e) { /* unreadable: skip the check */ }
        if (/^<{7}( |$)/m.test(text) && /^>{7}( |$)/m.test(text)) return { success: false, hasMarkers: true, error: 'The file still contains conflict markers.' };
      }
      const ad = await gitRun(repoPath, ['add', '--', file]);
      return ad.code === 0 ? { success: true } : { success: false, error: ad.stderr.trim() };
    }
    return { success: false, error: 'Unknown action.' };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// The two competing versions of a conflicted file, as a unified diff the side-by-side
// viewer can show: left = "ours" (git stage 2), right = "theirs" (stage 3). A side that
// deleted the file shows as empty.
ipcMain.handle('git:conflictDiff', async (event, { repoPath, file, context }) => {
  let dir = null;
  try {
    if (!safeRepoFile(repoPath, file)) return { success: false, error: 'Invalid file.' };
    const stage = async n => {
      const r = await gitRun(repoPath, ['show', `:${n}:${file}`]);
      return r.code === 0 ? r.stdout : '';
    };
    const [ours, theirs] = [await stage(2), await stage(3)];
    if (ours.includes('\0') || theirs.includes('\0')) return { success: true, diff: 'Binary files differ' };
    dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'gitdenn-conflict-'));
    fs.writeFileSync(path.join(dir, 'ours'), ours);
    fs.writeFileSync(path.join(dir, 'theirs'), theirs);
    const unified = context === 'full' ? 1000000 : 5;
    // `git diff --no-index` exits 1 when the files differ; that is the normal case.
    const d = await gitRun(dir, ['diff', '--no-index', '--no-color', `--unified=${unified}`, 'ours', 'theirs']);
    return { success: true, diff: d.stdout };
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* temp files; harmless */ } }
  }
});

// Continue / skip / abort whatever operation is in progress.
ipcMain.handle('git:opAction', async (event, { repoPath, action }) => {
  try {
    if (!['continue', 'skip', 'abort'].includes(action)) return { success: false, error: 'Invalid action.' };
    const state = await readOpState(repoPath);
    if (!state.op) return { success: true, done: true };
    if (action === 'skip' && !state.canSkip) return { success: false, error: 'This operation cannot be skipped.' };
    const cmd = { rebase: 'rebase', merge: 'merge', 'cherry-pick': 'cherry-pick', revert: 'revert' }[state.op];
    const r = await gitRun(repoPath, [cmd, `--${action}`]);
    const after = await readOpState(repoPath);
    if (r.code === 0) return { success: true, done: !after.op, moreConflicts: !!after.op && after.conflicts > 0 };
    const text = (r.stderr + '\n' + r.stdout);
    if (/unmerged files|unresolved conflict|Resolve all conflicts|you must edit all merge conflicts|not possible because you have unmerged/i.test(text)) {
      return { success: false, error: 'Resolve every conflicted file first (keep a side, or fix it and mark it resolved).' };
    }
    if (after.op && after.conflicts > 0 && /CONFLICT \(|Merge conflict in|could not apply/.test(text)) {
      return { success: true, done: false, moreConflicts: true }; // the next commit stopped on conflicts
    }
    if (/No changes|nothing to commit|empty/i.test(text) && action === 'continue') {
      return { success: false, error: 'Nothing is left to commit from this step (your changes match what is already there). Use "Skip commit" instead.' };
    }
    return { success: false, error: (r.stderr || r.stdout).trim() || 'Git reported an error.' };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Open one file in VS Code via its URL protocol (no shell, so odd file names are safe).
ipcMain.handle('shell:openFileInVscode', async (event, { repoPath, file }) => {
  try {
    const abs = safeRepoFile(repoPath, file);
    if (!abs) return { success: false, error: 'Invalid file.' };
    const url = 'vscode://file/' + abs.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:');
    await shell.openExternal(url);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── Stash ────────────────────────────────────────────────────────────────────
ipcMain.handle('git:stashList', async (event, { repoPath }) => {
  try {
    const out = await simpleGit(repoPath).raw(['stash', 'list', '--format=%gd%x1f%gs%x1f%cr%x1f%P%x1f%H']);
    const stashes = out.split('\n').filter(Boolean).map(line => {
      const [ref, subject, when, parents, sha] = line.split('\x1f');
      const idx = parseInt((/\{(\d+)\}/.exec(ref) || [])[1], 10);
      // Subjects look like "On <branch>: <message>" or "WIP on <branch>: <sha> <msg>".
      const m = /^(?:WIP on|On) ([^:]+): (.*)$/.exec(subject || '');
      return { index: idx, branch: m ? m[1] : '', message: m ? m[2] : (subject || ''), when: when || '', base: ((parents || '').split(' ')[0]) || '', sha: (sha || '').trim() };
    });
    return { success: true, stashes };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('git:stashPush', async (event, { repoPath, message, includeUntracked, paths }) => {
  try {
    const args = ['stash', 'push'];
    if (includeUntracked) args.push('--include-untracked');
    if (message && message.trim()) args.push('-m', message.trim());
    // Optional pathspec: stash only these files/folders (to their own stash).
    if (Array.isArray(paths) && paths.length) {
      if (paths.some(p => typeof p !== 'string' || !p)) return { success: false, error: 'Invalid path.' };
      args.push('--', ...paths);
    }
    const out = await simpleGit(repoPath).raw(args);
    if (/No local changes to save/i.test(out)) return { success: false, error: 'There are no changes to stash.' };
    return { success: true };
  } catch (err) {
    return { success: false, error: friendlyPullError(err) };
  }
});

// op: 'apply' (keep the stash), 'pop' (apply + remove) or 'drop' (discard).
ipcMain.handle('git:stashOp', async (event, { repoPath, op, index }) => {
  try {
    if (!['apply', 'pop', 'drop'].includes(op) || !Number.isInteger(index) || index < 0) {
      return { success: false, error: 'Invalid stash operation.' };
    }
    await simpleGit(repoPath).raw(['stash', op, `stash@{${index}}`]);
    return { success: true };
  } catch (err) {
    return { success: false, error: friendlyPullError(err) };
  }
});

// Merge `branch` into the current branch. On conflict the merge is aborted so
// the repo is left exactly as it was.
ipcMain.handle('git:merge', async (event, { repoPath, branch }) => {
  const git = simpleGit(repoPath);
  try {
    if (typeof branch !== 'string' || !branch || branch.startsWith('-')) return { success: false, error: 'Invalid branch.' };
    const out = await git.raw(['merge', '--no-edit', '--autostash', branch]);
    return { success: true, upToDate: /Already up to date/i.test(out) };
  } catch (err) {
    const msg = String(err.message || err);
    if (/CONFLICT|Automatic merge failed|merge conflict/i.test(msg) && await opActive(repoPath)) {
      return { success: false, conflict: true, error: 'The merge stopped on conflicts.' }; // left in progress to resolve
    }
    return { success: false, error: friendlyPullError(err) };
  }
});

ipcMain.handle('git:rebaseOnto', async (event, { repoPath, branch }) => {
  try {
    const git = simpleGit(repoPath);
    await git.fetch('origin', branch);
    await git.rebase(['--autostash', `origin/${branch}`]);
    return { success: true };
  } catch (err) {
    return { success: false, error: friendlyPullError(err), conflict: await opActive(repoPath) };
  }
});

// Commit the staged changes
ipcMain.handle('git:commit', async (event, { repoPath, message }) => {
  try {
    const result = await simpleGit(repoPath).commit(message);
    return { success: true, commit: result.commit };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Full commit message (subject + body) for a sha
ipcMain.handle('git:commitMessage', async (event, { repoPath, sha }) => {
  try {
    const msg = await simpleGit(repoPath).raw(['log', '-1', '--format=%B', sha]);
    return { success: true, message: msg.replace(/\s+$/, '') };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('git:commitAmend', async (event, { repoPath, message }) => {
  try {
    const git = simpleGit(repoPath);
    const args = message ? ['--amend', '-m', message] : ['--amend', '--no-edit'];
    await git.raw(['commit', ...args]);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Squash several commits on the current branch into one. The selected commits
// must be a contiguous run on HEAD's first-parent history with no merges. The
// squashed commit reuses the newest selected commit's tree (so the result is
// identical content), is parented on the oldest's parent, and any newer commits
// are replayed on top of it (conflict-free, since the trees match).
// Cherry-pick commits (oldest first) onto the current branch. GitDenn has no
// conflict-resolution screen, so if anything goes wrong the whole pick is aborted
// and the branch is left exactly as it was.
// Revert commits: adds a new commit that undoes each one (history is not rewritten). `shas` are
// applied in the order given, so the renderer sends the newest first. A conflict leaves the revert
// in progress (the conflict banner takes over); anything else is cancelled.
ipcMain.handle('git:revert', async (event, { repoPath, shas }) => {
  const git = simpleGit(repoPath);
  try {
    if (!Array.isArray(shas) || !shas.length || !shas.every(s => /^[0-9a-f]{7,40}$/i.test(s))) {
      throw new Error('No commits to revert.');
    }
    const args = ['revert', '--no-edit'];
    const parents = async sha => (await git.raw(['rev-list', '--parents', '-n', '1', sha])).trim().split(' ').length - 1;
    const merges = [];
    for (const s of shas) if (await parents(s) > 1) merges.push(s);
    if (merges.length) {
      if (shas.length > 1) throw new Error('A merge commit can only be reverted on its own (select just the merge commit).');
      args.push('-m', '1'); // undo the merge relative to its first parent
    }
    await git.raw([...args, ...shas]);
    return { success: true };
  } catch (err) {
    let msg = String(err && err.message || err);
    if (/conflict/i.test(msg) && await opActive(repoPath)) {
      return { success: false, conflict: true, error: 'The revert stopped on conflicts.' }; // left in progress to resolve
    }
    try { await git.raw(['revert', '--abort']); } catch (e) { /* nothing in progress */ }
    if (/conflict/i.test(msg)) {
      msg = 'Undoing this commit conflicts with later changes, so the revert was cancelled and nothing was changed.';
    } else if (/would be overwritten|local changes/i.test(msg)) {
      msg = 'You have uncommitted changes to files this commit touches. Commit or stash them first.';
    } else if (/empty/i.test(msg)) {
      msg = 'Nothing to undo: the current branch no longer contains this commit\'s changes.';
    }
    return { success: false, error: msg };
  }
});

// Drop commits from the current branch (rewrites history): each one is cut out and the commits
// after it are replayed on its parent. They must be on the branch's first-parent line, with no merge
// commits after the oldest of them, and none may be the root commit. If a later commit depends on a
// dropped one the replay conflicts, so everything is cancelled and the branch is left as it was.
ipcMain.handle('git:dropCommits', async (event, { repoPath, shas }) => {
  const git = simpleGit(repoPath);
  let rebasing = false;
  let startSha = null;
  try {
    if (!Array.isArray(shas) || !shas.length || !shas.every(s => /^[0-9a-f]{7,40}$/i.test(s))) {
      throw new Error('No commits to drop.');
    }
    if (await opActive(repoPath)) throw new Error('Finish or abort the operation in progress first.');
    startSha = (await git.raw(['rev-parse', 'HEAD'])).trim();
    const chain = (await git.raw(['rev-list', '--first-parent', '-n', '5000', 'HEAD'])).split('\n').filter(Boolean);
    const full = [];
    for (const s of shas) {
      const f = (await git.raw(['rev-parse', '--verify', `${s}^{commit}`])).trim();
      if (!chain.includes(f)) throw new Error('Only commits on the current branch can be dropped.');
      full.push(f);
    }
    const order = [...new Set(full)].sort((a, b) => chain.indexOf(a) - chain.indexOf(b)); // newest first
    const oldest = order[order.length - 1];
    if ((await git.raw(['rev-list', '--merges', `${oldest}..HEAD`])).trim()) {
      throw new Error('Cannot delete a commit underneath a merge commit.');
    }
    for (const s of order) {
      const np = (await git.raw(['rev-list', '--parents', '-n', '1', s])).trim().split(' ').length - 1;
      if (np > 1) {
        throw new Error('Merge commits cannot be dropped.');
      }
      if (np < 1) {
        throw new Error('The first commit of the repository cannot be dropped.');
      }
    }
    for (const s of order) {
      rebasing = true;
      await git.raw(['rebase', '--autostash', '--onto', `${s}^`, s]);
      rebasing = false;
    }
    return { success: true };
  } catch (err) {
    let msg = String(err && err.message || err);
    if (rebasing) {
      try { await git.raw(['rebase', '--abort']); } catch (e) { /* ignore */ }
      if (startSha) { try { await git.raw(['reset', '--keep', startSha]); } catch (e) { /* ignore */ } }
      if (/conflict/i.test(msg)) msg = 'Later commits depend on the one being dropped (they conflict without it), so nothing was changed.';
    }
    return { success: false, error: msg };
  }
});

ipcMain.handle('git:cherryPick', async (event, { repoPath, shas }) => {
  const git = simpleGit(repoPath);
  try {
    if (!Array.isArray(shas) || !shas.length || !shas.every(s => /^[0-9a-f]{7,40}$/i.test(s))) {
      throw new Error('No commits to cherry-pick.');
    }
    const args = ['cherry-pick'];
    const parents = async sha => (await git.raw(['rev-list', '--parents', '-n', '1', sha])).trim().split(' ').length - 1;
    const merges = [];
    for (const s of shas) if (await parents(s) > 1) merges.push(s);
    if (merges.length) {
      if (shas.length > 1) throw new Error('Merge commits can only be cherry-picked on their own (select just the merge commit).');
      args.push('-m', '1'); // replay the merge relative to its first parent
    }
    await git.raw([...args, ...shas]);
    return { success: true };
  } catch (err) {
    let msg = String(err && err.message || err);
    if (/conflict/i.test(msg) && await opActive(repoPath)) {
      return { success: false, conflict: true, error: 'The cherry-pick stopped on conflicts.' }; // left in progress to resolve
    }
    try { await git.raw(['cherry-pick', '--abort']); } catch (e) { /* nothing in progress */ }
    if (/conflict/i.test(msg)) {
      msg = 'The changes conflict with the current branch, so the cherry-pick was cancelled and nothing was changed.';
    } else if (/would be overwritten|local changes/i.test(msg)) {
      msg = 'You have uncommitted changes to files this commit touches. Commit or stash them first.';
    } else if (/empty/i.test(msg)) {
      msg = "Nothing to apply: this commit's changes are already in the current branch.";
    }
    return { success: false, error: msg };
  }
});

ipcMain.handle('git:squash', async (event, { repoPath, shas, message }) => {
  const git = simpleGit(repoPath);
  let rebasing = false;
  try {
    if (!Array.isArray(shas) || shas.length < 2) throw new Error('Select at least two commits to squash.');
    if (!message || !message.trim()) throw new Error('Commit message cannot be empty.');

    const chain = (await git.raw(['rev-list', '--first-parent', '-n', '5000', 'HEAD'])).split('\n').filter(Boolean);
    const idx = shas.map(s => chain.indexOf(s));
    if (idx.some(i => i < 0)) throw new Error('Only commits on the current branch can be squashed.');
    const min = Math.min(...idx), max = Math.max(...idx);
    if (new Set(idx).size !== shas.length || max - min !== shas.length - 1) {
      throw new Error('Selected commits must be consecutive (no gaps) on the current branch.');
    }
    const newest = chain[min];
    const oldest = chain[max];

    const parents = (await git.raw(['rev-list', '--parents', '-n', '1', oldest])).trim().split(' ');
    if (parents.length < 2) throw new Error('Cannot squash the root commit.');
    const base = parents[1];
    const merges = (await git.raw(['rev-list', '--merges', `${base}..HEAD`])).trim();
    if (merges) throw new Error('Cannot squash across merge commits.');

    const tree = (await git.raw(['rev-parse', `${newest}^{tree}`])).trim();
    const newSha = (await git.raw(['commit-tree', tree, '-p', base, '-m', message.trim()])).trim();

    if (min === 0) {
      // Newest selected commit is HEAD: just move the branch; working tree and
      // index are untouched.
      await git.raw(['reset', '--soft', newSha]);
    } else {
      rebasing = true;
      await git.raw(['rebase', '--autostash', '--onto', newSha, newest]);
      rebasing = false;
    }
    return { success: true, sha: newSha };
  } catch (err) {
    if (rebasing) { try { await git.raw(['rebase', '--abort']); } catch (e) { /* ignore */ } }
    return { success: false, error: err.message };
  }
});

// Set the window/taskbar icon from a PNG data URL (rendered by the renderer)
// Electron on Windows can leave the page without keyboard focus after a native alert()/confirm()
// closes, so text boxes in the next dialog can't be clicked into. Re-focusing the window fixes it.
ipcMain.handle('window:refocus', () => {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.blur();
    mainWindow.focus();
    mainWindow.webContents.focus();
  } catch (e) { /* ignore */ }
});

ipcMain.handle('window:setIcon', (event, { dataUrl }) => {
  try {
    const img = nativeImage.createFromDataURL(dataUrl);
    if (mainWindow && !img.isEmpty()) mainWindow.setIcon(img);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Open a URL in the default browser
ipcMain.handle('shell:openExternal', async (event, { url }) => {
  try {
    await shell.openExternal(url);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Open the repo folder in a NEW VS Code window. Uses the `code` CLI with
// --new-window; falls back to the vscode:// URL protocol (which reuses the
// current window) if the CLI isn't on PATH.
ipcMain.handle('shell:openInVscode', async (event, { repoPath }) => {
  const quoted = `"${repoPath.replace(/"/g, '\\"')}"`;
  return new Promise(resolve => {
    exec(`code --new-window ${quoted}`, err => {
      if (!err) return resolve({ success: true });
      // CLI unavailable → fall back to the URL protocol (reuses a window)
      shell.openExternal('vscode://file/' + repoPath.replace(/\\/g, '/'))
        .then(() => resolve({ success: true, viaProtocol: true }))
        .catch(e => resolve({ success: false, error: e.message }));
    });
  });
});

// Move a repo's folder to the Recycle Bin / Trash (recoverable). Refuses anything
// that is not clearly a git working copy, and never a drive root or home folder.
// Clone dialog's "From GitHub" tab (owners behind your repos, and an owner's repo list).
require('./github-browse').registerGithubBrowse({ ipcMain, gitRun });

// Version and platform, for the sidebar's version label.
ipcMain.handle('app:info', () => ({
  version: app.getVersion(), platform: process.platform, arch: process.arch,
  electron: process.versions.electron, chrome: process.versions.chrome,
}));

// Latest published GitHub release (drafts and pre-releases are never returned by this
// endpoint). Unauthenticated, generic user agent, 8s timeout; any failure is just an error.
ipcMain.handle('app:latestRelease', async () => {
  try {
    const res = await fetch('https://api.github.com/repos/morgdenn/gitdenn/releases/latest', {
      headers: { 'User-Agent': 'GitDenn', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { success: false, error: `HTTP ${res.status}` };
    const j = await res.json();
    return { success: true, tag: j.tag_name || '' };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('repo:trash', async (event, { repoPath }) => {
  try {
    if (typeof repoPath !== 'string' || !path.isAbsolute(repoPath)) return { success: false, error: 'Invalid path.' };
    const target = path.resolve(repoPath);
    const os = require('os');
    if (target === path.parse(target).root || target === path.resolve(os.homedir())) {
      return { success: false, error: 'Refusing to delete that folder.' };
    }
    if (!fs.existsSync(target)) return { success: true, missing: true }; // already gone
    if (!fs.existsSync(path.join(target, '.git'))) return { success: false, error: 'That folder is not a git repository, so it was not deleted.' };
    await shell.trashItem(target);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Show the repo folder in the OS file manager (Explorer / Finder / ...).
ipcMain.handle('shell:openExplorer', async (event, { repoPath }) => {
  const err = await shell.openPath(repoPath);
  return err ? { success: false, error: err } : { success: true };
});

// Open a terminal with the repo as its working directory. No shell string is
// built from the path: it is passed as cwd / an argument only.
ipcMain.handle('shell:openTerminal', async (event, { repoPath }) => {
  const launch = (cmd, args) => new Promise(resolve => {
    let done = false;
    const finish = r => { if (!done) { done = true; resolve(r); } };
    try {
      const child = spawn(cmd, args, { cwd: repoPath, detached: true, stdio: 'ignore' });
      child.on('error', e => finish({ success: false, error: e.message }));
      child.unref();
      setTimeout(() => finish({ success: true }), 400); // no spawn error by now → started
    } catch (e) { finish({ success: false, error: e.message }); }
  });
  if (process.platform === 'win32') {
    // Windows Terminal if installed, otherwise a plain cmd window.
    const wt = await launch('wt.exe', ['-d', repoPath]);
    if (wt.success) return wt;
    return launch('cmd.exe', ['/c', 'start', '', 'cmd.exe']);
  }
  if (process.platform === 'darwin') return launch('open', ['-a', 'Terminal', repoPath]);
  for (const t of ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xterm']) {
    const r = await launch(t, []);
    if (r.success) return r;
  }
  return { success: false, error: 'No terminal emulator found.' };
});

// Rename a local branch (git branch -m <old> <new>)
ipcMain.handle('git:renameBranch', async (event, { repoPath, oldName, newName }) => {
  try {
    await simpleGit(repoPath).raw(['branch', '-m', oldName, newName]);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Delete a local branch (must not be currently checked out)
// ─── Local branch status: is it safe to delete? ───────────────────────────────
// Run git and report the exit code instead of throwing (exit 1 is a normal "no").
function gitExit(repoPath, args) {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'gitdenn', GIT_AUTHOR_EMAIL: 'gitdenn@localhost', GIT_COMMITTER_NAME: 'gitdenn', GIT_COMMITTER_EMAIL: 'gitdenn@localhost' };
  return new Promise(resolve => {
    require('child_process').execFile('git', args, { cwd: repoPath, env, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: String(stdout || '').trim() }));
  });
}

// Classifies each local branch using only local git data (no network, no login):
//   merged   - its work is already in the default branch (merge, rebase or squash)
//   gone     - it was pushed, the remote branch has since been deleted, and we can't
//              prove it was merged (review it before deleting)
//   unpushed - never pushed and has commits that exist nowhere else
//   ahead    - pushed, but has newer local commits
ipcMain.handle('git:branchStatus', async (event, { repoPath }) => {
  try {
    const git = simpleGit(repoPath);
    const raw = await git.raw(['for-each-ref', '--format=%(refname:short)%09%(objectname)%09%(upstream:short)%09%(upstream:track)', 'refs/heads']);
    const branches = raw.split(/\r?\n/).filter(Boolean).map(line => {
      const [name, sha, upstream, track] = line.split('\t');
      const ahead = /ahead (\d+)/.exec(track || '');
      return { name, sha, upstream: upstream || '', gone: /gone/.test(track || ''), ahead: ahead ? +ahead[1] : 0 };
    });

    const { defaultBranch } = await readRefInfo(git);
    let mainRef = null;
    if (defaultBranch) {
      for (const ref of [`refs/remotes/origin/${defaultBranch}`, `refs/heads/${defaultBranch}`]) {
        if ((await gitExit(repoPath, ['rev-parse', '--verify', '-q', ref])).code === 0) { mainRef = ref; break; }
      }
    }
    const mainSha = mainRef ? (await gitExit(repoPath, ['rev-parse', mainRef])).out : null;

    // Commits on the default branch's first-parent line (computed once, only if needed).
    let trunkP = null;
    const trunk = () => trunkP || (trunkP = gitExit(repoPath, ['rev-list', '--first-parent', '-n', '20000', mainRef])
      .then(r => new Set(r.out.split(/\r?\n/).filter(Boolean))));

    const statuses = {};
    const work = branches.filter(b => b.name !== defaultBranch);
    const examine = async b => {
      const unique = parseInt((await gitExit(repoPath, ['rev-list', '--count', b.name, '--not', '--remotes'])).out, 10) || 0;
      let how = null;
      if (mainRef && b.sha !== mainSha) {
        if ((await gitExit(repoPath, ['merge-base', '--is-ancestor', b.name, mainRef])).code === 0) {
          // Sitting on the default branch's own line of commits and never pushed means a
          // branch that was just created and has no work of its own yet - not a merged one.
          how = (!b.upstream && (await trunk()).has(b.sha)) ? null : 'merged';
        } else {
          // Rebase merge: every commit of the branch has an equivalent (same patch) in main.
          const ch = (await gitExit(repoPath, ['cherry', mainRef, b.name])).out.split(/\r?\n/).filter(Boolean);
          if (ch.length && ch.every(l => l.startsWith('-'))) how = 'rebased';
          else {
            // Squash merge: the branch's whole change, as one commit, matches a commit in main.
            const base = (await gitExit(repoPath, ['merge-base', mainRef, b.name])).out;
            const tree = (await gitExit(repoPath, ['rev-parse', `${b.name}^{tree}`])).out;
            if (base && tree) {
              const tmp = await gitExit(repoPath, ['commit-tree', tree, '-p', base, '-m', 'gitdenn-check']);
              if (tmp.code === 0 && tmp.out) {
                const c = (await gitExit(repoPath, ['cherry', mainRef, tmp.out])).out;
                if (c.startsWith('-')) how = 'squashed';
              }
            }
          }
        }
      }
      let kind = null;
      if (how) kind = 'merged';
      else if (b.gone) kind = 'gone';
      else if (!b.upstream && unique > 0) kind = 'unpushed';
      else if (b.ahead > 0) kind = 'ahead';
      statuses[b.name] = { kind, how, upstream: b.upstream, gone: b.gone, ahead: b.ahead, unique };
    };
    // A few at a time: each branch costs several quick git calls.
    let next = 0;
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (next < work.length) { const b = work[next++]; try { await examine(b); } catch (e) { /* skip this branch */ } }
    }));
    return { success: true, mainRef: mainRef ? mainRef.replace(/^refs\/(heads|remotes)\//, '') : null, statuses };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('git:deleteBranch', async (event, { repoPath, name }) => {
  try {
    const git = simpleGit(repoPath);
    await git.deleteLocalBranch(name, true); // true = force delete (-D)
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Create a new local branch off the current HEAD and switch to it
ipcMain.handle('git:createBranch', async (event, { repoPath, name }) => {
  try {
    const git = simpleGit(repoPath);
    await git.checkoutLocalBranch(name); // git checkout -b <name>
    return { success: true, branch: name };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Fetch from remote
ipcMain.handle('git:fetch', async (event, { repoPath }) => {
  try {
    const git = simpleGit(repoPath);
    await git.fetch(['--all', '--prune']);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Cheap ref snapshot (ahead/behind + branch tips). Optionally fetches first so
// the numbers reflect the remote's latest state. Used for background refresh.
ipcMain.handle('git:refs', async (event, { repoPath, fetch }) => {
  try {
    const git = simpleGit(repoPath);
    if (fetch) {
      // Background fetch: never prompt for a login (terminal or Git Credential Manager
      // window) and give up after 90s. Offline / auth failure / timeout are not errors: the
      // local refs are still reported. This deliberately does NOT use simple-git's .env():
      // it rejects any environment containing EDITOR (set on many machines), which silently
      // stopped every background fetch.
      await gitRun(repoPath, ['fetch', '--all', '--prune'], { GCM_INTERACTIVE: 'never' }, 90000);
    }
    const { tracking, branchShas, branchDates, defaultBranch } = await readRefInfo(git);
    return { success: true, tracking, branchShas, branchDates, defaultBranch };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

// Per-branch ahead/behind vs. upstream (git's own tracking info) plus full
// 40-char SHAs keyed by the branch name as the sidebar stores it:
//   local  refs/heads/main            → 'main'
//   remote refs/remotes/origin/feat   → 'remotes/origin/feat'
async function readRefInfo(git) {
  const tracking = {};
  const branchShas = {};
  const branchDates = {};
  try {
    const raw = await git.raw([
      'for-each-ref', '--format=%(refname:short)%09%(upstream:track)', 'refs/heads',
    ]);
    raw.split('\n').forEach(line => {
      const tab = line.indexOf('\t');
      if (tab < 0) return;
      const name = line.slice(0, tab);
      const track = line.slice(tab + 1);
      const ahead = /ahead (\d+)/.exec(track);
      const behind = /behind (\d+)/.exec(track);
      if (name) tracking[name] = { ahead: ahead ? +ahead[1] : 0, behind: behind ? +behind[1] : 0 };
    });
  } catch (e) { /* no upstreams */ }

  try {
    const refOut = await git.raw([
      'for-each-ref', '--format=%(refname)\t%(objectname)\t%(committerdate:unix)', 'refs/heads', 'refs/remotes',
    ]);
    refOut.split('\n').forEach(line => {
      const [refname0, sha0, date0] = line.split('\t');
      const refname = (refname0 || '').trim();
      const sha = (sha0 || '').trim();
      if (!refname || !sha) return;
      let key;
      if (refname.startsWith('refs/heads/')) {
        key = refname.slice('refs/heads/'.length);
      } else if (refname.startsWith('refs/remotes/')) {
        key = 'remotes/' + refname.slice('refs/remotes/'.length);
      }
      if (key) {
        branchShas[key] = sha;
        const d = parseInt(date0, 10);
        if (d) branchDates[key] = d; // last commit date of the branch tip (unix seconds)
      }
    });
  } catch (e) { /* ignore */ }

  // The repo's default branch (what origin/HEAD points at) is never "stale".
  let defaultBranch = null;
  try {
    const sym = (await git.raw(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).trim(); // origin/master
    defaultBranch = sym.replace(/^[^/]+\//, '');
  } catch (e) {
    defaultBranch = ['main', 'master'].find(n => branchShas[n] || branchShas['remotes/origin/' + n]) || null;
  }

  return { tracking, branchShas, branchDates, defaultBranch };
}

function parseRawLog(raw) {
  const entries = raw.split('---END---').filter(e => e.trim());
  return entries.map(entry => {
    const lines = entry.trim().split('\n');
    const sha = (lines[0] || '').trim();
    const parents = (lines[1] || '').trim().split(' ').filter(Boolean);
    const authorName = (lines[2] || '').trim();
    const authorEmail = (lines[3] || '').trim();
    const timestamp = parseInt((lines[4] || '0').trim(), 10);
    const subject = (lines[5] || '').trim();
    const refs = (lines[6] || '').trim();

    const refsList = refs
      ? refs.split(', ').filter(Boolean).map(r => r.trim())
      : [];

    return {
      sha,
      shortSha: sha.slice(0, 7),
      parents,
      authorName,
      authorEmail,
      timestamp,
      date: new Date(timestamp * 1000).toISOString(),
      subject,
      refs: refsList,
    };
  }).filter(c => c.sha);
}
