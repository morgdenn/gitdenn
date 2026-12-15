// ─── State ────────────────────────────────────────────────────────────────────
const state = {
  repoPath: null,
  commits: [],
  branches: [],
  currentBranch: null,
  selectedSha: null,
  recentRepos: JSON.parse(localStorage.getItem('recentRepos') || '[]'),
};

// After a native alert()/confirm() closes, hand keyboard focus back to the page (otherwise text
// boxes in the next pop-up can't be clicked into, an Electron-on-Windows quirk).
for (const fn of ['alert', 'confirm']) {
  const native = window[fn].bind(window);
  window[fn] = (...args) => {
    const r = native(...args);
    setTimeout(() => { try { window.gitApp.refocus(); } catch (e) { /* ignore */ } }, 0);
    return r;
  };
}

// ─── DOM refs ─────────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);
const welcomeScreen   = $('welcome-screen');
const cloneModal      = $('clone-modal');
const branchModal     = $('branch-modal');
const pushModal       = $('push-modal');
const rebaseModal     = $('rebase-modal');
const repoView        = $('repo-view');
const commitRows      = $('commit-rows');
const graphCanvas     = $('graph-canvas');
const detailPlaceholder = $('detail-placeholder');
const detailContent   = $('detail-content');
const graphScroll     = $('graph-scroll');

// ─── Graph layout constants ───────────────────────────────────────────────────
const ROW_H    = 28;
let   GRAPH_W  = 220;
const COL_W    = 22;   // px per branch lane (wide enough for avatar nodes)
const NODE_R   = 9;    // commit avatar radius
const LANE_PAD = 14;   // left padding before first lane
const NODE_FONT = '700 9px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';

// Branch lane colours (cycling) — Monokai palette, no purple
// The app's theme green is reserved for the repo's default branch (main/master)
// and is deliberately absent from the palette used for every other branch.
const MAIN_COLOR = '#a6e22e';
// When the repo's default branch is not main/master (e.g. "staging") and a
// main/master also exists, the default branch gets the second lane and this colour.
const SECOND_COLOR = '#66d9ef';
const LANE_COLORS = [
  '#f92672', '#fd971f', '#e6db74', '#a1efe4',
  '#f45b8f', '#78dce8', '#ffa94d', '#c792ea',
  '#ff8b7b', '#e0a3ff',
];
const laneColor = lane => LANE_COLORS[lane % LANE_COLORS.length];
// Colour for a graph row: the default branch's commits are green, others by lane.
const rowColor = row => row.isMain ? MAIN_COLOR : row.isSecond ? SECOND_COLOR : laneColor(row.lane);

// Author initials for avatar nodes: "Ian Anderson" → "IA", "Kevin" → "K".
function authorInitials(name) {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return parts[0][0].toUpperCase();
}

// Pick a readable text colour (dark or light) for a filled node of hex colour.
function textOn(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.6 ? '#1e1f1c' : '#f8f8f2';
}

// ─── Init ─────────────────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
  renderRecentRepos();
  bindEvents();
  setAppIcon();
  nameOpenWithItems();
  initCloneBrowse();
  initVersionLabel();
  // Hide the commit-details panel while no commit is selected: its content is
  // hidden exactly then (many code paths toggle it), so watch that and mirror it.
  const syncDetailPanel = () => document.body.classList.toggle('no-detail', detailContent.style.display === 'none');
  new MutationObserver(syncDetailPanel).observe(detailContent, { attributes: true, attributeFilter: ['style'] });
  syncDetailPanel();
  // Reopen the most recently used repo (the list is most-recent-first).
  const last = state.recentRepos[0];
  if (last && last.path) loadRepo(last.path, { silent: true });
});

// Draw the den logo (bear at a round cave) with canvas primitives — matches the
// inline SVG in index.html — and set it as the window/taskbar icon.
function drawDenLogo(ctx, size) {
  const s = size / 64;
  ctx.save();
  ctx.scale(s, s);
  const circle = (x, y, r, fill) => {
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = fill; ctx.fill();
  };
  const ellipse = (x, y, rx, ry, fill, alpha) => {
    ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.globalAlpha = alpha == null ? 1 : alpha; ctx.fillStyle = fill; ctx.fill(); ctx.globalAlpha = 1;
  };
  circle(32, 31, 28, '#45463c');                                  // stone rim
  ctx.beginPath(); ctx.arc(32, 31, 28, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(166,226,46,0.55)'; ctx.lineWidth = 2; ctx.stroke(); // accent ring
  circle(32, 33, 22, '#141509');                                  // dark opening
  ellipse(32, 60, 27, 8, '#5f8a29');                              // grassy ground
  ellipse(32, 46, 14, 13, '#9c7248');                             // body
  ellipse(24, 54, 4.5, 3.3, '#7d5a38');                           // paws
  ellipse(40, 54, 4.5, 3.3, '#7d5a38');
  ellipse(32, 48, 8, 8, '#c9a06f', 0.5);                          // belly
  circle(23, 23, 4.5, '#8a6440'); circle(41, 23, 4.5, '#8a6440'); // ears
  circle(23, 23, 2, '#c9a06f');   circle(41, 23, 2, '#c9a06f');
  circle(32, 29, 11, '#9c7248');                                  // head
  ellipse(32, 33, 6, 4.6, '#ecd8b6');                             // muzzle
  ellipse(32, 30.5, 2, 1.4, '#2b2a25');                           // nose
  circle(27.5, 27, 1.6, '#2b2a25'); circle(36.5, 27, 1.6, '#2b2a25'); // eyes
  ctx.restore();
}

function setAppIcon() {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    drawDenLogo(c.getContext('2d'), 256);
    window.gitApp.setIcon(c.toDataURL('image/png'));
  } catch (e) { /* non-fatal */ }
}

function bindEvents() {
  $('btn-clone').addEventListener('click', showCloneModal);
  $('welcome-clone').addEventListener('click', showCloneModal);
  $('btn-open').addEventListener('click', openRepo);
  $('welcome-open').addEventListener('click', openRepo);

  $('clone-cancel').addEventListener('click', hideCloneModal);
  $('clone-cancel-2').addEventListener('click', hideCloneModal);
  $('clone-browse').addEventListener('click', browseDestination);
  $('clone-url').addEventListener('input', updateCloneDestGhost);
  $('clone-mode').addEventListener('change', updateCloneModeNote);
  on('shallow-banner', 'click', '[data-act]', el => {
    if (el.dataset.act === 'unshallow') doUnshallow();
    else { (state.shallowDismissed = state.shallowDismissed || {})[state.repoPath] = true; renderShallowBanner(); }
  });
  $('clone-confirm').addEventListener('click', doClone);


  $('btn-branch').addEventListener('click', showBranchModal);
  $('btn-pull').addEventListener('click', doPull);
  $('btn-rebase').addEventListener('click', showRebaseModal);
  $('btn-push').addEventListener('click', () => doPush(false));
  $('btn-repo-sort').addEventListener('click', toggleRepoSort);
  $('stash-cancel').addEventListener('click', hideStashModal);
  $('stash-confirm').addEventListener('click', doStashPush);
  $('stash-message').addEventListener('keydown', e => { if (e.key === 'Enter') doStashPush(); });
  on('stash-list', 'click', '[data-op]', el => doStashOp(el.dataset.op, +el.dataset.index));
  $('btn-open-with').addEventListener('click', e => {
    e.stopPropagation();
    const menu = $('open-with-menu');
    menu.hidden = !menu.hidden;
  });
  on('open-with-menu', 'click', '[data-open]', el => {
    $('open-with-menu').hidden = true;
    openRepoWith(el.dataset.open);
  });
  document.addEventListener('click', e => {
    const menu = $('open-with-menu');
    if (menu && !menu.hidden && !e.target.closest('.open-with')) menu.hidden = true;
  });
  $('branch-cancel').addEventListener('click', hideBranchModal);
  $('branch-cancel-2').addEventListener('click', hideBranchModal);
  $('branch-confirm').addEventListener('click', doCreateBranch);
  $('push-cancel').addEventListener('click', hidePushModal);
  $('push-cancel-2').addEventListener('click', hidePushModal);
  $('push-confirm').addEventListener('click', () => { hidePushModal(); doPush(false); });
  $('push-force-confirm').addEventListener('click', () => { hidePushModal(); doPush(true); });
  $('rebase-cancel').addEventListener('click', hideRebaseModal);
  $('rebase-cancel-2').addEventListener('click', hideRebaseModal);
  $('rebase-confirm').addEventListener('click', () => { const b = $('rebase-branch-select').value; hideRebaseModal(); doRebaseOnto(b); });
  $('branch-name').addEventListener('keydown', e => {
    if (e.key === 'Enter') doCreateBranch();
  });

  initColumnResizers();
  initSidebarPanels();
  initBranchSplit();
  initStashSplit();
  initDetailResize();

  // Close the commit dropdown when clicking outside it
  document.addEventListener('click', e => {
    const dd = $('commit-dropdown');
    if (dd && !dd.hidden && !e.target.closest('.commit-split-btn')) dd.hidden = true;
  });

  // Keyboard shortcuts
  // Ctrl+Shift+E (Cmd+Shift+E on macOS) → open the repo in VS Code (hinted in the Open With menu)
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      openRepoWith('vscode');
    }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { hideCloneModal(); hideBranchModal(); hidePushModal(); hideRebaseModal(); hideSquashModal(); hideStashModal(); closeFileDiff(); { const m = $('open-with-menu'); if (m) m.hidden = true; } hideBranchCtxMenu(); hideCommitCtxMenu(); const dd = $('commit-dropdown'); if (dd) dd.hidden = true; }
    if ((e.metaKey || e.ctrlKey) && e.key === 'r') loadRepo(state.repoPath);
    // Ctrl/Cmd+Shift+E → open the repo in VS Code
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'e' || e.key === 'E')) {
      e.preventDefault();
      if (state.repoPath) window.gitApp.openInVscode(state.repoPath);
    }
  });

  // Graph scroll → repaint canvas
  graphScroll.addEventListener('scroll', () => paintGraph(state.graphData));

  // Reflect working-directory changes automatically: immediately on focus, and
  // via a light poll that runs whether or not the window is focused (so edits
  // show while GitDenn sits side-by-side with an editor).
  window.addEventListener('focus', () => { refreshWorkingState(); refreshRefs(false); });
  setInterval(() => {
    if (state.repoPath) { refreshWorkingState(); refreshOpState(); }
  }, 2000);

  // Keep branch ↑/↓ counts current: a cheap local ref check every 5s (catches
  // commits/pulls made elsewhere) and a real `git fetch` every 60s so remote
  // changes show up like in other clients.
  setInterval(() => refreshRefs(false), 5000);
  setInterval(() => refreshRefs(true), 60000);

  // Commit row selection (delegated — survives every re-render, bound once)
  // Ctrl/Cmd-click toggles a commit in a multi-selection, Shift-click selects
  // a range; a plain click selects just that commit.
  on(commitRows, 'click', '.commit-row', (el, e) => {
    if (e && (e.ctrlKey || e.metaKey)) return toggleMultiSelect(el.dataset.sha);
    if (e && e.shiftKey) return rangeMultiSelect(el.dataset.sha);
    state.multiSel = [];
    selectCommit(el.dataset.sha, el.dataset.idx);
  });

  // Right-click a commit → context menu (squash)
  on(commitRows, 'contextmenu', '.commit-row', (el, e) => {
    e.preventDefault();
    const sha = el.dataset.sha;
    if (sha === '__WIP__') return;
    if (!(state.multiSel || []).includes(sha)) {
      state.multiSel = [];
      selectCommit(sha, el.dataset.idx);
    }
    showCommitCtxMenu(e.clientX, e.clientY);
  });

  // Show/hide stale branches (preference is remembered)
  $('btn-stale').addEventListener('click', () => {
    const hide = localStorage.getItem('hideStale') === '1';
    try { localStorage.setItem('hideStale', hide ? '0' : '1'); } catch (e) { /* ignore */ }
    renderBranches();
  });

  // Click a file in a commit's file list → side-by-side diff over the graph
  on('detail-diff', 'click', '.diff-stat-line[data-idx]', el => openCommitFileDiff(+el.dataset.idx));
  $('dv-close').addEventListener('click', closeFileDiff);
  initMinimap();
  $('dv-prev').addEventListener('click', () => stepDiffChange(-1));
  $('dv-next').addEventListener('click', () => stepDiffChange(1));
  $('dv-wrap').addEventListener('click', () => {
    try { localStorage.setItem('diffWrap', diffWrapOn() ? '0' : '1'); } catch (e) { /* ignore */ }
    applyDiffWrap();
  });
  // Re-align wrapped rows when the diff area is resized.
  if (window.ResizeObserver) new ResizeObserver(() => { if (diffWrapOn()) syncWrapHeights(); }).observe($('dv-body'));
  $('dv-mode').addEventListener('click', () => {
    state.diffMode = state.diffMode === 'full' ? 'hunks' : 'full';
    showFileDiff();
  });

  $('btn-stash-pop').addEventListener('click', () => runSelectedStashOp('pop'));
  $('btn-stash-menu').addEventListener('click', () => { const m = $('stash-bar-menu'); m.hidden = !m.hidden; });
  on('stash-bar-menu', 'click', '[data-stash-op]', el => runSelectedStashOp(el.dataset.stashOp));
  document.addEventListener('click', e => {
    const m = $('stash-bar-menu');
    if (m && !m.hidden && !e.target.closest('#stash-bar .commit-split-btn')) m.hidden = true;
  });

  initOriginTip();

  on('op-banner', 'click', '[data-op]', el => { if (el.dataset.op === 'abort-merge') doAbortAndMerge(); else doOpAction(el.dataset.op); });

  // Close the commit details panel (deselects the commit; the graph takes the full width)
  $('detail-close').addEventListener('click', () => {
    resetDetailPanel();
    applySelectionClasses();
    paintGraph(state.graphData);
  });

  $('squash-cancel').addEventListener('click', hideSquashModal);
  $('squash-cancel-2').addEventListener('click', hideSquashModal);
  $('squash-confirm').addEventListener('click', doSquash);

  // Double-click a branch label in the graph → check that branch out
  on(commitRows, 'dblclick', '.ref-badge[data-checkout]', el => checkoutFromGraph(el.dataset.checkout, el.dataset.ref));

  // Double-click a remote branch → check it out as a local tracking branch
  on('remote-branches-list', 'dblclick', '.branch-remote', el => checkoutRemoteBranch(el.dataset.branch));

  // Hovering a branch whose name is cut off ("...") shows the full name as a tooltip.
  // Checked on hover, so it follows the sidebar width; any existing tooltip text is kept.
  for (const id of ['local-branches-list', 'remote-branches-list']) {
    on(id, 'mouseover', '.branch-item[data-branch]', el => {
      const nameEl = el.querySelector('.branch-name');
      if (el.dataset.baseTitle === undefined) el.dataset.baseTitle = el.getAttribute('title') || '';
      const cut = nameEl && nameEl.scrollWidth > nameEl.clientWidth;
      const base = el.dataset.baseTitle;
      const full = cut ? el.dataset.branch + (base ? '\n' + base : '') : base;
      if (full) el.setAttribute('title', full); else el.removeAttribute('title');
    });
  }

  // Double-click a local branch → switch to it
  on('local-branches-list', 'dblclick', '.branch-item', el => checkoutLocalBranch(el.dataset.branch));

  // Single click a branch (local or remote) → select its tip commit in the graph
  on('local-branches-list',  'click', '.pr-marker', el => window.gitApp.openExternal(el.dataset.url));
  on('local-branches-list',  'click', '.branch-item',  (el, e) => { if (e.target.closest('.pr-marker')) return; scrollToBranch(el.dataset.branch); });
  on('remote-branches-list', 'click', '.pr-marker', el => window.gitApp.openExternal(el.dataset.url));
  on('remote-branches-list', 'click', '.branch-remote', (el, e) => { if (e.target.closest('.pr-marker')) return; console.log('[remote click]', el.dataset.branch, el); scrollToBranch(el.dataset.branch); });

  // Right-click a local branch → context menu
  // Click a stash → jump to the commit it was made on; right-click → apply / pop / drop
  on('stash-branches-list', 'click', '.stash-row', el => jumpToStash(+el.dataset.index));
  on('stash-branches-list', 'contextmenu', '.stash-row', (el, e) => {
    e.preventDefault();
    showStashCtxMenu(e.clientX, e.clientY, +el.dataset.index);
  });

  on('local-branches-list', 'contextmenu', '.branch-item', (el, e) => {
    e.preventDefault();
    showBranchCtxMenu(e.clientX, e.clientY, el.dataset.branch, { isCurrent: el.classList.contains('current'), isRemote: false });
  });

  // Right-click a remote branch → context menu
  on('remote-branches-list', 'contextmenu', '.branch-remote', (el, e) => {
    e.preventDefault();
    showBranchCtxMenu(e.clientX, e.clientY, el.dataset.branch, { isCurrent: false, isRemote: true });
  });

  // Right-click a file (commit files or uncommitted changes) → copy name / path
  on('detail-diff', 'contextmenu', '.diff-stat-line[data-path], .wd-file', (el, e) => {
    e.preventDefault();
    showFileCtxMenu(e.clientX, e.clientY, el.dataset.path, { stash: el.classList.contains('wd-file') });
  });
  // Right-click a folder in a file tree (uncommitted changes can stash it)
  on('detail-diff', 'contextmenu', '.diff-folder-label[data-dir]', (el, e) => {
    e.preventDefault();
    showFileCtxMenu(e.clientX, e.clientY, el.dataset.dir, { stash: !!el.closest('.wd'), dir: true });
  });

  // Right-click a repo in the Repos list → remove from the list, or delete it
  on('recent-repos-list', 'contextmenu', '.repo-item', (el, e) => {
    e.preventDefault();
    showRepoCtxMenu(e.clientX, e.clientY, el.dataset.path);
  });

  // Close context menu on any click outside it
  document.addEventListener('click', e => {
    if (!e.target.closest('#repo-ctx-menu')) hideRepoCtxMenu();
    if (!e.target.closest('#file-ctx-menu')) hideFileCtxMenu();
    if (!e.target.closest('#branch-ctx-menu')) hideBranchCtxMenu();
    if (!e.target.closest('#stash-ctx-menu')) hideStashCtxMenu();
    if (!e.target.closest('#commit-ctx-menu')) hideCommitCtxMenu();
  });

  // Working-directory staging/commit actions (delegated, bound once)
  on('detail-diff', 'click', '[data-act]', el => handleWipAction(el.dataset.act, el.dataset.path));
  // Clicking a file row (but not its stage/unstage button) opens its quick view
  on('detail-diff', 'click', '.wd-file', (el, e) => {
    if (e.target.closest('[data-act]')) return;
    state.fileDiff = {
      wip: true,
      file: el.dataset.path,
      staged: el.dataset.staged === 'true',
      untracked: el.dataset.untracked === 'true',
    };
    showFileDiff();
  });
  // Click a conflicted file's name to see its conflict
  on('detail-diff', 'click', '.wd-conflict .wc-top', el => viewConflict(el.closest('.wd-conflict').dataset.path));
  // Remember which folders are collapsed in the file trees. `toggle` does not
  // bubble, so listen in the capture phase.
  $('detail-diff').addEventListener('toggle', e => {
    const d = e.target;
    if (!d || !d.matches || !d.matches('details[data-key]')) return;
    if (d.open) closedDirs.delete(d.dataset.key); else closedDirs.add(d.dataset.key);
  }, true);
  $('dv-discard').addEventListener('click', discardViewedFile);
  $('detail-diff').addEventListener('input', e => {
    if (e.target.id === 'commit-msg-input') state.commitMsg = e.target.value;
  });

  // Remember the size the user dragged the message box to, so it isn't reset
  // whenever the file list re-renders (stage/unstage, refresh, switching view).
  // Drag the full-width bar along the bottom edge of a message box to resize it.
  // The height is remembered so re-renders (stage/unstage, refresh) don't reset it.
  document.addEventListener('mousedown', e => {
    const bar = e.target.closest && e.target.closest('.msg-resizer');
    if (!bar) return;
    const ta = bar.parentElement.querySelector('textarea');
    if (!ta) return;
    e.preventDefault();
    const startY = e.clientY;
    const startH = ta.getBoundingClientRect().height;
    document.body.classList.add('row-resizing');
    const move = ev => {
      const maxH = Math.round(window.innerHeight * 0.7);
      const h = Math.max(80, Math.min(maxH, startH + (ev.clientY - startY)));
      ta.style.height = h + 'px';
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.classList.remove('row-resizing');
      const h = Math.round(ta.getBoundingClientRect().height);
      if (h > 20) {
        state.msgBoxH = h;
        try { localStorage.setItem('msgBoxH', String(h)); } catch (err) { /* ignore */ }
      }
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });

  // Reword (edit message) actions in the commit detail panel
  on('detail-actions', 'click', '[data-act]', el => handleRewordAction(el.dataset.act));
}

// ─── Column Resizing ──────────────────────────────────────────────────────────
// Draggable dividers on the graph-panel header. The "message" column is the
// flexible filler that absorbs slack, so it has no handle — it is resized by
// dragging the dividers on either side of it (graph's right edge, author's left
// edge). Columns BEFORE the message column resize via their right edge; columns
// AFTER it have a pinned right edge, so they resize via their LEFT edge with an
// inverted drag direction (otherwise the handle wouldn't track the cursor).
const RESIZABLE_COLS = [
  { cls: 'col-branch', varName: '--branch-w', min: 60, side: 'right' },
  { cls: 'col-graph',  varName: '--graph-w',  min: 80, side: 'right' },
  { cls: 'col-author', varName: '--author-w', min: 60, side: 'left'  },
  { cls: 'col-date',   varName: '--date-w',   min: 60, side: 'left'  },
  { cls: 'col-sha',    varName: '--sha-w',    min: 50, side: 'left'  },
  { cls: 'col-tag',    varName: '--tag-w',    min: 50, side: 'left'  },
];

function initColumnResizers() {
  const header = $('graph-header');
  RESIZABLE_COLS.forEach(col => {
    const cell = header.querySelector('.' + col.cls);
    if (!cell) return;
    const handle = document.createElement('span');
    handle.className = `col-resizer ${col.side}`;
    handle.addEventListener('mousedown', e => startColumnResize(e, col));
    cell.appendChild(handle);
  });
}

function startColumnResize(e, col) {
  e.preventDefault();
  const startX = e.clientX;
  const rootStyle = document.documentElement.style;
  const startW = parseInt(
    getComputedStyle(document.documentElement).getPropertyValue(col.varName),
    10
  );

  const isGraph = col.varName === '--graph-w';
  const dir = col.side === 'left' ? -1 : 1; // left-edge handles invert the drag
  document.body.classList.add('col-resizing');

  const onMove = ev => {
    const width = Math.max(col.min, startW + dir * (ev.clientX - startX));
    rootStyle.setProperty(col.varName, width + 'px');
    // The column cell reflows live via CSS. GRAPH_W drives the canvas backing
    // size, so track it here and repaint the canvas once on release (below).
    if (isGraph) GRAPH_W = width;
  };

  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.classList.remove('col-resizing');
    if (isGraph && state.graphData) {
      renderCommitRows(state.graphData);
      paintGraph(state.graphData);
    }
  };

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

// ─── Sidebar Panels (Repos / Branches — collapsible + resizable) ──────────────
const SIDE_PANELS = [
  { resize: 'repos',    varName: '--repos-w',    min: 130 },
  { resize: 'branches', varName: '--branches-w', min: 130 },
];

function initSidebarPanels() {
  // Resizers — drag the divider on a panel's right edge to set its width.
  document.querySelectorAll('.panel-resizer').forEach(rz => {
    const conf = SIDE_PANELS.find(p => p.resize === rz.dataset.resize);
    if (conf) rz.addEventListener('mousedown', e => startPanelResize(e, conf));
  });

  // Collapse / expand — the header button collapses; clicking the collapsed
  // vertical label expands again.
  document.querySelectorAll('.side-panel').forEach(panel => {
    const btn = panel.querySelector('.panel-collapse-btn');
    if (btn) btn.addEventListener('click', () => panel.classList.add('collapsed'));
    const label = panel.querySelector('.panel-collapsed-label');
    if (label) label.addEventListener('click', () => panel.classList.remove('collapsed'));
  });
}

function startPanelResize(e, conf) {
  e.preventDefault();
  const startX = e.clientX;
  const rootStyle = document.documentElement.style;
  const startW = parseInt(
    getComputedStyle(document.documentElement).getPropertyValue(conf.varName),
    10
  );

  document.body.classList.add('col-resizing');

  const onMove = ev => {
    const width = Math.max(conf.min, startW + (ev.clientX - startX));
    rootStyle.setProperty(conf.varName, width + 'px');
  };

  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.classList.remove('col-resizing');
  };

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

function initDetailResize() {
  const rz = $('detail-resizer');
  if (!rz) return;
  rz.addEventListener('mousedown', e => {
    e.preventDefault();
    const rootStyle = document.documentElement.style;
    const startX = e.clientX;
    const startW = parseInt(
      getComputedStyle(document.documentElement).getPropertyValue('--detail-w'),
      10
    );

    document.body.classList.add('col-resizing');

    const onMove = ev => {
      // Left-edge drag: moving left increases width
      const width = Math.max(220, startW - (ev.clientX - startX));
      rootStyle.setProperty('--detail-w', width + 'px');
    };

    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.classList.remove('col-resizing');
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
}

// Draggable divider between the Local and Remote branch lists — sets the Local
// group's height; Remote fills the remaining space. Each list scrolls on its own.
// Draggable divider above the Stashed section — dragging up makes it taller.
function initStashSplit() {
  const divider = $('stash-split');
  if (!divider) return;
  divider.addEventListener('mousedown', e => {
    e.preventDefault();
    const rootStyle = document.documentElement.style;
    const startY = e.clientY;
    const startH = $('stash-group').getBoundingClientRect().height;
    const total  = $('branches-sections').getBoundingClientRect().height;
    const MIN = 48;
    document.body.classList.add('row-resizing');
    const onMove = ev => {
      const h = Math.max(MIN, Math.min(startH - (ev.clientY - startY), total - 2 * MIN));
      rootStyle.setProperty('--stash-h', h + 'px');
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.classList.remove('row-resizing');
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
}

// When a repo is opened, grow the Local list to show every local branch (leaving
// room for Remote). The user can still drag the divider afterwards.
function fitLocalBranches() {
  const group = $('local-group'), list = $('local-branches-list'), sections = $('branches-sections');
  if (!group || !list || !sections || !sections.clientHeight) return;
  const head = group.firstElementChild ? group.firstElementChild.offsetHeight : 0;
  const want = head + list.scrollHeight;
  const MIN = 48, REMOTE_MIN = 110; // keep the Remote header and a few rows visible
  const h = Math.max(MIN, Math.min(want, sections.clientHeight - REMOTE_MIN));
  document.documentElement.style.setProperty('--local-branches-h', Math.ceil(h) + 'px');
}

function initBranchSplit() {
  const divider = $('branch-split');
  if (!divider) return;
  divider.addEventListener('mousedown', e => {
    e.preventDefault();
    const rootStyle = document.documentElement.style;
    const startY = e.clientY;
    const startH = $('local-group').getBoundingClientRect().height;
    const total  = $('branches-sections').getBoundingClientRect().height;
    const MIN = 48; // keep both groups usable

    document.body.classList.add('row-resizing');

    const onMove = ev => {
      const h = Math.max(MIN, Math.min(startH + (ev.clientY - startY), total - MIN));
      rootStyle.setProperty('--local-branches-h', h + 'px');
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.classList.remove('row-resizing');
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
}

// ─── Repos list ───────────────────────────────────────────────────────────────
function repoSortMode() {
  try { return localStorage.getItem('repoSort') === 'alpha' ? 'alpha' : 'recent'; } catch (e) { return 'recent'; }
}
function updateRepoSortButton() {
  const btn = $('btn-repo-sort');
  if (!btn) return;
  const alpha = repoSortMode() === 'alpha';
  btn.title = alpha ? 'Sorted A–Z — click to sort by most recent' : 'Sorted by most recent — click to sort A–Z';
  btn.innerHTML = alpha
    ? '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><text x="0.5" y="6" font-size="6.5" font-weight="700" fill="currentColor" font-family="sans-serif">A</text><text x="0.5" y="13" font-size="6.5" font-weight="700" fill="currentColor" font-family="sans-serif">Z</text><path d="M10 2v9M8 9l2 2.5L12 9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    : '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><circle cx="7" cy="7" r="5.2" stroke="currentColor" stroke-width="1.2"/><path d="M7 4v3.2l2 1.3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}
function toggleRepoSort() {
  try { localStorage.setItem('repoSort', repoSortMode() === 'alpha' ? 'recent' : 'alpha'); } catch (e) {}
  renderRecentRepos();
}

// ─── Repos list: right-click → remove / delete ────────────────────────────────
function showRepoCtxMenu(x, y, repoPath) {
  $('ctx-repo-fetch').onclick = () => { hideRepoCtxMenu(); fetchRepo(repoPath); };
  $('ctx-repo-remove').onclick = () => { hideRepoCtxMenu(); removeRepoFromList(repoPath); };
  $('ctx-repo-delete').onclick = () => { hideRepoCtxMenu(); deleteRepoFromDisk(repoPath); };
  const menu = $('repo-ctx-menu');
  menu.style.display = 'block';
  const vw = window.innerWidth, vh = window.innerHeight;
  menu.style.left = (x + 190 > vw ? vw - 194 : x) + 'px';
  menu.style.top  = (y + 120 > vh ? vh - 124 : y) + 'px';
}
function hideRepoCtxMenu() {
  const m = $('repo-ctx-menu');
  if (m) m.style.display = 'none';
}
function forgetRepo(repoPath) {
  state.recentRepos = state.recentRepos.filter(r => r.path !== repoPath);
  try { localStorage.setItem('recentRepos', JSON.stringify(state.recentRepos)); } catch (e) { /* ignore */ }
  renderRecentRepos();
}
function removeRepoFromList(repoPath) {
  const r = state.recentRepos.find(x => x.path === repoPath);
  forgetRepo(repoPath);
  showToast(`Removed ${r ? r.name : 'repo'} from the list (the folder is untouched)`);
}
async function deleteRepoFromDisk(repoPath) {
  const r = state.recentRepos.find(x => x.path === repoPath);
  const name = r ? r.name : repoPath;
  if (!confirm(`Delete "${name}" from disk?

${repoPath}

The whole folder, including any uncommitted work, is moved to the Recycle Bin / Trash.`)) return;
  const res = await window.gitApp.trashRepo(repoPath);
  if (!res.success) { alert(`Could not delete: ${res.error}`); return; }
  const wasOpen = state.repoPath === repoPath;
  forgetRepo(repoPath);
  showToast(`Moved ${name} to the Recycle Bin`);
  if (wasOpen) setTimeout(() => location.reload(), 600); // reopens the next repo in the list, if any
}

function renderRecentRepos() {
  const list = $('recent-repos-list');
  updateRepoSortButton();
  if (state.recentRepos.length === 0) {
    list.innerHTML = '<div class="empty-sidebar">No repos yet</div>';
    return;
  }
  const sorted = repoSortMode() === 'alpha'
    ? [...state.recentRepos].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    : state.recentRepos; // already most-recent-first
  list.innerHTML = sorted.map((r, i) => {
    const img = repoIconImg(r.path);
    return `
    <div class="repo-item ${state.repoPath === r.path ? 'active' : ''}${fetchingRepos.has(r.path) ? ' fetching' : ''}"
         data-path="${escHtml(r.path)}"
         data-index="${i}">
      ${img}<span class="repo-name">${escHtml(r.name)}</span><span class="repo-spinner" title="Fetching…"></span>
    </div>
  `;
  }).join('');
  list.querySelectorAll('.repo-item').forEach(el => {
    el.addEventListener('click', () => loadRepo(el.dataset.path));
  });
  updateRepoTitle();
  refreshOrgIcons();
}

// Repos with a fetch running: shown with a small spinner in the Repos list.
const fetchingRepos = new Set();
function setRepoFetching(repoPath, on) {
  if (on) fetchingRepos.add(repoPath); else fetchingRepos.delete(repoPath);
  document.querySelectorAll('#recent-repos-list .repo-item').forEach(el => {
    if (el.dataset.path === repoPath) el.classList.toggle('fetching', on);
  });
}

// The repo's icon as an <img> (or ''): a logo/favicon found inside the project wins
// over the GitHub owner's avatar. Used in the Repos list and the toolbar title.
function repoIconImg(repoPath) {
  const pi = loadProjectIcons()[repoPath];
  const ic = loadOrgIcons()[repoPath];
  if (pi && pi.icon) return `<img class="org-icon" src="${escHtml(pi.icon)}" alt="" title="${escHtml(pi.file || 'Project icon')}">`;
  if (ic && ic.icon) return `<img class="org-icon" src="${escHtml(ic.icon)}" alt="" title="${escHtml(ic.org)}">`;
  return '';
}

// Repo name (with its icon) at the top of the toolbar.
function updateRepoTitle() {
  const el = $('repo-name-display');
  if (!el || !state.repoPath) return;
  document.title = `${state.repoPath.split(/[\\/]/).pop()} — GitDenn`;
  el.innerHTML = repoIconImg(state.repoPath) + `<span>${escHtml(state.repoPath.split(/[\\/]/).pop())}</span>`;
}

// Icons for repos in the list, in priority order:
//   1. a logo/favicon file inside the project itself (local, re-checked once per
//      session since the file can change; last result is cached so the list
//      shows instantly on startup),
//   2. the GitHub owner's avatar (organisation logo or profile picture), cached
//      for a week so GitHub is rarely contacted.
const ORG_ICON_TTL = 7 * 24 * 3600 * 1000;
const orgIconTried = new Set(); // paths already attempted this session
let orgIconBusy = false;

function loadOrgIcons() {
  try { return JSON.parse(localStorage.getItem('ownerIcons') || '{}'); } catch (e) { return {}; }
}
function saveOrgIcons(map) {
  try { localStorage.setItem('ownerIcons', JSON.stringify(map)); } catch (e) { /* quota: ignore */ }
}
function loadProjectIcons() {
  try { return JSON.parse(localStorage.getItem('projectIcons') || '{}'); } catch (e) { return {}; }
}
function saveProjectIcons(map) {
  try { localStorage.setItem('projectIcons', JSON.stringify(map)); } catch (e) { /* quota: ignore */ }
}

async function refreshOrgIcons() {
  if (orgIconBusy) return;
  orgIconBusy = true;
  try {
    let changed = false;
    for (const r of state.recentRepos) {
      if (orgIconTried.has(r.path)) continue;
      orgIconTried.add(r.path);

      // 1. Project's own logo/favicon (local files, cheap).
      const proj = await window.gitApp.projectIcon(r.path);
      if (proj.success) {
        const pc = loadProjectIcons();
        const before = pc[r.path] && pc[r.path].icon;
        pc[r.path] = { icon: proj.icon, file: proj.file || null, at: Date.now() };
        saveProjectIcons(pc);
        if (before !== proj.icon) changed = true;
        if (proj.icon) continue; // found one — no need to ask GitHub
      }

      // 2. Fall back to the GitHub owner's avatar.
      const cache = loadOrgIcons();
      const hit = cache[r.path];
      if (hit && Date.now() - hit.at < ORG_ICON_TTL) continue;
      const res = await window.gitApp.orgIcon(r.path);
      if (!res.success) continue; // offline / rate-limited: retry next session
      cache[r.path] = { org: res.org, icon: res.icon, at: Date.now() };
      saveOrgIcons(cache);
      if (res.icon) changed = true;
    }
    if (changed) renderRecentRepos();
  } finally {
    orgIconBusy = false;
  }
}

function addRecentRepo(repoPath) {
  const name = repoPath.split(/[\\/]/).pop();
  state.recentRepos = [
    { path: repoPath, name },
    ...state.recentRepos.filter(r => r.path !== repoPath),
  ].slice(0, 12);
  localStorage.setItem('recentRepos', JSON.stringify(state.recentRepos));
  renderRecentRepos();
}

// ─── Clone ────────────────────────────────────────────────────────────────────
function showCloneModal() {
  cloneModal.style.display = 'flex';
  $('clone-confirm').disabled = false; // doClone disables it while cloning and used to leave it off after a success
  // Offer the folder the last repo was cloned into.
  try { const last = localStorage.getItem('cloneDest'); if (last && !$('clone-dest').value) $('clone-dest').value = last; } catch (e) { /* ignore */ }
  $('clone-mode').value = 'full';
  updateCloneModeNote();
  updateCloneDestGhost();
  $('clone-url').focus();
  $('clone-progress').style.display = 'none';
  $('progress-fill').style.width = '0%';
  cloneBrowseOpened();
}
function hideCloneModal() {
  cloneModal.style.display = 'none';
  $('clone-url').value = '';
  $('clone-dest').value = '';
  cloneBrowseClosed();
  updateCloneDestGhost();
}

function showBranchModal() {
  if (!state.repoPath) return;
  branchModal.style.display = 'flex';
  const base = state.currentBranch || 'current commit';
  $('branch-base-note').textContent = `Based on ${base}`;
  const input = $('branch-name');
  input.value = '';
  input.focus();
}
function hideBranchModal() {
  branchModal.style.display = 'none';
  $('branch-name').value = '';
}

// ─── Stash ────────────────────────────────────────────────────────────────────
async function refreshStashes() {
  if (!state.repoPath) return;
  const repo = state.repoPath;
  const res = await window.gitApp.stashList(repo);
  if (repo !== state.repoPath) return;
  state.stashes = res.success ? res.stashes : [];
  // The Stash button lives in the Uncommitted changes panel; update its count in place.
  document.querySelectorAll('.stash-count').forEach(b => {
    b.textContent = state.stashes.length;
    b.style.display = state.stashes.length ? '' : 'none';
  });
  renderStashGroup();
  if ($('stash-modal').style.display !== 'none') renderStashList();
}

// "Stashed changes" section of the Branches menu; only visible when there are stashes.
function renderStashGroup() {
  const list = state.stashes || [];
  $('stash-group').style.display = list.length ? '' : 'none';
  // Same tree as Local / Remote: the source branch (split on "/") is the folder
  // path, its stashes are the leaves.
  const items = list.map(st => ({
    path: `${st.branch || '(no branch)'}/stash@{${String(st.index).padStart(4, '0')}}`,
    value: st.index, st,
  }));
  const leaf = it => html`
    <div class="branch-item stash-row" data-index="${it.st.index}" title="${(it.st.message || '(no message)') + ' · ' + it.st.when + ' · click to find its commit, right-click for actions'}">
      ${raw(ICON_STASH)}
      <span class="branch-name">${it.st.message || '(no message)'}</span>
    </div>`;
  render('stash-branches-list', renderBranchTree(buildBranchTree(items), { remote: false, leaf }));
}
const ICON_STASH = `<svg class="tree-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true"><rect x="2" y="3" width="12" height="3" rx="1" stroke="currentColor" stroke-width="1.2"/><path d="M3 6v6.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6M6.5 9h3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>`;

// Select the stash's own commit in the graph (shown with a stash@{n} badge).
function jumpToStash(index) {
  const st = (state.stashes || []).find(s => s.index === index);
  if (!st) return;
  // Prefer the stash commit itself (so its files can be inspected); fall back to its base commit.
  const sha = [st.sha, st.base].find(h => h && (state.commits || []).some(c => c.sha === h));
  if (!sha) { showToast('That stash is not in the loaded graph'); return; }
  selectCommit(sha, null);
  const el = document.querySelector(`.commit-row[data-sha="${sha}"]`);
  if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function showStashCtxMenu(x, y, index) {
  const run = fn => () => { hideStashCtxMenu(); fn(); };
  $('ctx-stash-apply').onclick = run(() => doStashOp('apply', index));
  $('ctx-stash-pop').onclick   = run(() => doStashOp('pop', index));
  $('ctx-stash-drop').onclick  = run(() => doStashOp('drop', index));
  $('ctx-stash-show').onclick  = run(() => jumpToStash(index));
  const menu = $('stash-ctx-menu');
  menu.style.display = 'block';
  const vw = window.innerWidth, vh = window.innerHeight;
  menu.style.left = (x + 190 > vw ? vw - 194 : x) + 'px';
  menu.style.top  = (y + 150 > vh ? vh - 154 : y) + 'px';
}
function hideStashCtxMenu() {
  const m = $('stash-ctx-menu');
  if (m) m.style.display = 'none';
}

function renderStashList() {
  const list = state.stashes || [];
  render('stash-list', list.length ? list.map(s => html`
    <div class="stash-item">
      <div class="stash-info">
        <div class="stash-msg" title="${s.message}">${s.message || '(no message)'}</div>
        <div class="stash-meta">${s.branch ? 'on ' + s.branch + ' · ' : ''}${s.when}</div>
      </div>
      <button class="secondary-btn" data-op="apply" data-index="${s.index}" title="Re-apply and keep the stash">Apply</button>
      <button class="secondary-btn" data-op="pop" data-index="${s.index}" title="Re-apply and remove the stash">Pop</button>
      <button class="danger-btn" data-op="drop" data-index="${s.index}" title="Delete the stash">Drop</button>
    </div>`) : [html`<div class="stash-empty">No stashes</div>`]);
}

function showStashModal() {
  if (!state.repoPath) return;
  $('stash-modal').style.display = 'flex';
  $('stash-message').value = '';
  $('stash-message').focus();
  renderStashList();
  refreshStashes();
}
function hideStashModal() {
  $('stash-modal').style.display = 'none';
}

async function doStashPush() {
  if (!state.repoPath) return;
  const btn = $('stash-confirm');
  btn.disabled = true;
  const res = await window.gitApp.stashPush(state.repoPath, $('stash-message').value, $('stash-untracked').checked);
  btn.disabled = false;
  if (!res.success) { alert(`Stash failed: ${res.error}`); return; }
  showToast('Changes stashed');
  $('stash-message').value = '';
  await refreshStashes();
  await loadRepo(state.repoPath);
}

async function doStashOp(op, index) {
  if (!state.repoPath) return;
  if (op === 'drop' && !confirm('Delete this stash? This cannot be undone.')) return;
  const res = await window.gitApp.stashOp(state.repoPath, op, index);
  if (!res.success) { alert(`Stash ${op} failed: ${res.error}`); await refreshStashes(); return; }
  showToast(op === 'drop' ? 'Stash dropped' : op === 'pop' ? 'Stash applied and removed' : 'Stash applied');
  await refreshStashes();
  // If the stash that was open in the details panel is gone, clear the panel.
  const sel = (state.commits || []).find(c => c.sha === state.selectedSha);
  if (sel && sel.isStash && !(state.stashes || []).some(s => s.sha === sel.sha)) resetDetailPanel();
  await loadRepo(state.repoPath);
}

// Pop / Apply / Drop for the stash selected in the graph (bar at the bottom of the details panel).
function selectedStash() {
  return (state.stashes || []).find(s => s.sha === state.selectedSha) || null;
}
function runSelectedStashOp(op) {
  const st = selectedStash();
  $('stash-bar-menu').hidden = true;
  if (!st) { showToast('That stash no longer exists'); return; }
  return doStashOp(op, st.index);
}

// Only shown when a normal push was rejected because the remote has commits we
// don't: the options are then to cancel (and pull first) or to force push.
function showPushModal() {
  if (!state.repoPath) return;
  $('push-modal-title').textContent = 'The remote has commits you don’t have, so the push was rejected.';
  $('push-modal-note').textContent = 'Cancel and pull first to keep their work, or force push to overwrite the remote branch with yours (uses --force-with-lease).';
  $('push-confirm').style.display = 'none';
  pushModal.style.display = 'flex';
}
function hidePushModal() {
  pushModal.style.display = 'none';
}

function showRebaseModal() {
  if (!state.repoPath) return;
  const sel = $('rebase-branch-select');
  const locals = (state.branches || []).filter(b => !b.startsWith('remotes/'));
  // Default to detected main/master, falling back to first branch that isn't current
  const preferred = ['main', 'master', 'develop', 'dev'];
  const def = preferred.find(b => locals.includes(b) && b !== state.currentBranch)
    || locals.find(b => b !== state.currentBranch)
    || locals[0];
  sel.innerHTML = locals
    .filter(b => b !== state.currentBranch)
    .map(b => `<option value="${b}"${b === def ? ' selected' : ''}>${b}</option>`)
    .join('');
  rebaseModal.style.display = 'flex';
}
function hideRebaseModal() {
  rebaseModal.style.display = 'none';
}

async function doCreateBranch() {
  const name = $('branch-name').value.trim();
  if (!name) return alert('Please enter a branch name.');
  if (/\s/.test(name)) return alert('Branch names cannot contain spaces.');
  // A local branch called "remotes/..." is indistinguishable from a remote one in `git branch -a`,
  // so it would land in the Remote list and could not be checked out. Typically the name was
  // copied from a graph label like "remotes/origin/foo" when "foo" was meant.
  if (/^remotes\//.test(name)) {
    return alert(`A branch name can't start with "remotes/" (it would show up in the Remote list as if it were on the remote).\n\nDid you mean "${name.replace(/^remotes\/[^/]+\//, '')}"?`);
  }

  const btn = $('branch-confirm');
  btn.disabled = true;
  const result = await window.gitApp.createBranch(state.repoPath, name);
  btn.disabled = false;
  if (!result.success) {
    alert(`Create branch failed: ${result.error}`);
    return;
  }
  hideBranchModal();
  await loadRepo(state.repoPath); // refresh branches, current branch, and graph
  showToast(`Created branch ${result.branch}`);
}

const CLONE_MODE_NOTES = {
  full: 'Every branch and every commit.',
  shallow: 'Just the newest commit of the default branch. Quickest way to take a look; you can get the full history later.',
  blobless: 'Every branch and commit, but file contents are downloaded only when needed. Much smaller and quicker for big repos.',
};
function updateCloneModeNote() {
  $('clone-mode-note').textContent = CLONE_MODE_NOTES[$('clone-mode').value] || '';
}

// A shallow clone has no history behind its newest commit; say so, and offer to fill it in.
async function refreshShallow() {
  const repo = state.repoPath;
  if (!repo) return;
  const r = await window.gitApp.isShallow(repo);
  if (repo !== state.repoPath) return;
  state.shallow = !!(r && r.success && r.shallow);
  renderShallowBanner();
}
function renderShallowBanner() {
  const el = $('shallow-banner');
  if (!el) return;
  const show = state.shallow && !(state.shallowDismissed || {})[state.repoPath];
  el.hidden = !show;
  if (!show) { el.innerHTML = ''; return; }
  render('shallow-banner', html`
    <span class="sb-text">Shallow clone: only the latest commit is here, so the graph and older diffs are incomplete.</span>
    <button class="op-btn primary" data-act="unshallow" title="Download every branch and the full history">Get full history</button>
    <button class="op-link" data-act="dismiss" title="Hide this notice">✕</button>`);
}
async function doUnshallow() {
  const repo = state.repoPath;
  if (!repo) return;
  const btn = document.querySelector('#shallow-banner [data-act="unshallow"]');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="btn-spinner"></span> Downloading…'; }
  const res = await window.gitApp.unshallow(repo);
  if (!res.success) {
    alert(`Could not get the full history: ${res.error}`);
    renderShallowBanner();
    return;
  }
  showToast('Full history downloaded');
  state.shallow = false;
  renderShallowBanner();
  if (repo === state.repoPath) await loadRepo(repo);
}

async function browseDestination() {
  const folder = await window.gitApp.chooseFolder();
  if (folder) { $('clone-dest').value = folder; updateCloneDestGhost(); }
}

// The folder name git will create for a clone URL (https://host/owner/repo.git, git@host:owner/repo).
function cloneRepoName(url) {
  const parts = (url || '').trim().replace(/[\/]+$/, '').split(/[\/:]/);
  return (parts.pop() || '').replace(/\.git$/, '');
}

// Show "<sep>repo-name" in grey after the chosen destination, so it is clear the repo is cloned
// INTO a new folder of that name inside the folder picked. Uses the OS's own path separator.
function updateCloneDestGhost() {
  const ghost = $('clone-dest-ghost');
  const dest = $('clone-dest').value;
  const name = cloneRepoName($('clone-url').value);
  ghost.textContent = '';
  if (!dest || !name || cloneBrowseLocalPath()) return;
  const sep = window.gitApp.platform === 'win32' ? String.fromCharCode(92) : '/';
  const inv = document.createElement('span');
  inv.className = 'inv';
  inv.textContent = dest.endsWith('/') || dest.endsWith(String.fromCharCode(92)) ? dest.slice(0, -1) : dest;
  const g = document.createElement('span');
  g.className = 'ghost';
  g.textContent = sep + name;
  ghost.append(inv, g);
}

async function doClone() {
  // From GitHub tab: a repo that is already in the Repos list is simply opened.
  const have = cloneBrowseLocalPath();
  if (have) { hideCloneModal(); return loadRepo(have); }
  const url  = $('clone-url').value.trim();
  const dest = $('clone-dest').value.trim();
  if (!url || !dest) return alert('Please enter a URL and destination.');

  const repoName = cloneRepoName(url) || 'repo';
  const targetDir = `${dest}/${repoName}`;

  $('clone-confirm').disabled = true;
  $('clone-progress').style.display = 'block';
  $('progress-label').textContent = 'Connecting…';

  window.gitApp.onCloneProgress(({ stage, progress }) => {
    $('progress-fill').style.width = `${progress}%`;
    $('progress-label').textContent = `${stage}: ${progress}%`;
  });

  const result = await window.gitApp.clone(url, targetDir, $('clone-mode').value);
  window.gitApp.removeAllListeners('git:clone-progress');

  if (result.success) {
    try { localStorage.setItem('cloneDest', dest); } catch (e) { /* ignore */ }
    $('clone-confirm').disabled = false;
    hideCloneModal();
    await loadRepo(targetDir);
  } else {
    alert(`Clone failed: ${result.error}`);
    $('clone-confirm').disabled = false;
    $('progress-fill').style.width = '0%';
    $('progress-label').textContent = '';
  }
}

// ─── Open Repo ────────────────────────────────────────────────────────────────
async function openRepo() {
  const result = await window.gitApp.openRepo();
  if (!result) return;
  if (result.error) return alert(result.error);
  await loadRepo(result);
}

// ─── Load Repo ────────────────────────────────────────────────────────────────
async function loadRepo(repoPath, { silent = false } = {}) {
  if (!repoPath) return;
  const repoChanged = state.repoPath !== repoPath;
  const previousRepo = state.repoPath;
  state.repoPath = repoPath;

  // Show repo view with loading overlay
  welcomeScreen.style.display = 'none';
  repoView.style.display = 'flex';

  const overlay = showLoading('Loading commits…');

  const result = await window.gitApp.log(repoPath);

  overlay.remove();

  if (!result.success) {
    if (silent) {
      // Startup auto-open of a repo that's gone (moved/deleted): show the welcome screen quietly.
      state.repoPath = previousRepo;
      if (!previousRepo) { repoView.style.display = 'none'; welcomeScreen.style.display = ''; }
      return;
    }
    alert(`Failed to load repo: ${result.error}`);
    return;
  }

  state.branches = result.branches;
  state.branchShas = result.branchShas || {};
  state.branchDates = result.branchDates || {};
  state.defaultBranch = result.defaultBranch || null;
  state.currentBranch = result.currentBranch;
  state.remoteUrl = result.remoteUrl || null;
  state.status = result.status || {};
  state.tracking = result.tracking || {};
  state.head = result.head || null;
  state.realCommits = result.commits;
  state.statusSig = statusSignature(state.status);

  // Prepend a synthetic "WIP" commit for uncommitted changes, linked to HEAD.
  const changed = state.status.changed || 0;
  state.commits = (changed > 0 && state.head)
    ? [buildWipCommit(changed, state.status), ...result.commits]
    : result.commits;

  // Refresh the right-hand detail panel: a different repo (or a selection that
  // no longer exists after a checkout/pull/squash) must not leave stale details.
  const selStillThere = state.selectedSha && state.commits.some(c => c.sha === state.selectedSha);
  if (repoChanged || !selStillThere) {
    resetDetailPanel();
    if (repoChanged) graphScroll.scrollTop = 0;
  } else if (state.selectedSha === '__WIP__') {
    renderWipDetail();
  }

  // Update toolbar
  updateRepoTitle();
  updateRepoLinks();
  $('branches-panel').classList.add('has-repo');
  if (repoChanged) { state.branchStatus = {}; state.openPrs = {}; }
  renderBranches();
  if (repoChanged) fitLocalBranches();
  refreshBranchStatus();
  refreshOpenPrs();
  refreshOpState();
  if (repoChanged) { state.shallow = false; renderShallowBanner(); refreshShallow(); }
  if (repoChanged) fetchOnOpen(repoPath);
  refreshStashes();
  addRecentRepo(repoPath);
  renderRecentRepos();

  // Compute graph layout
  const graphData = computeGraphLayout(state.commits);
  state.graphData = graphData;
  renderCommitRows(graphData);
  paintGraph(graphData);
}

// Clear selection and show the "Select a commit" placeholder in the detail panel.
function resetDetailPanel() {
  state.selectedSha = null;
  state.multiSel = [];
  state.wipViewFile = null;
  state.commitFiles = [];
  closeFileDiff();
  detailContent.style.display = 'none';
  detailPlaceholder.style.display = 'flex';
  $('stash-bar').hidden = true;
}

// A synthetic "WIP" commit representing uncommitted changes, linked to HEAD.
function buildWipCommit(changed, counts) {
  return {
    sha: '__WIP__',
    parents: state.head ? [state.head] : [],
    authorName: '',
    authorEmail: '',
    timestamp: Math.floor(Date.now() / 1000),
    subject: `Uncommitted changes · ${changed} file${changed === 1 ? '' : 's'}`,
    refs: [],
    shortSha: '',
    isWip: true,
    counts: counts || {},
  };
}

function statusSignature(c) {
  return `${c.changed || 0}:${c.staged || 0}:${c.modified || 0}:${c.untracked || 0}`;
}

// Re-check the working directory and, if it changed, update the WIP node,
// status chips, and (if open) the WIP detail — without a full graph reload.
// Cheap enough to poll; skips re-render when nothing changed.
async function refreshWorkingState() {
  if (!state.repoPath || !state.realCommits) return;
  const res = await window.gitApp.status(state.repoPath);
  if (!res.success) return;

  const sig = statusSignature(res.counts);
  if (sig === state.statusSig) return; // nothing changed → no work
  state.statusSig = sig;
  state.status = res.counts;

  const changed = res.counts.changed || 0;
  state.commits = (changed > 0 && state.head)
    ? [buildWipCommit(changed, res.counts), ...state.realCommits]
    : state.realCommits;

  const scrollTop = graphScroll.scrollTop;
  const graphData = computeGraphLayout(state.commits);
  state.graphData = graphData;
  renderCommitRows(graphData);
  paintGraph(graphData);
  graphScroll.scrollTop = scrollTop;

  if (state.selectedSha === '__WIP__') renderWipDetail();
}

// Re-read branch tips + ahead/behind (optionally after a background fetch).
// If any branch tip moved, reload the repo so the graph matches; otherwise just
// repaint the sidebar when the counts changed.
let refsBusy = false;
async function refreshRefs(fetch) {
  if (!state.repoPath || !state.realCommits || refsBusy) return;
  refsBusy = true;
  const repo = state.repoPath;
  if (fetch) setRepoFetching(repo, true);
  try {
    // A fetch also refreshes the open-PR markers, in parallel, under the same spinner.
    const [res] = await Promise.all([window.gitApp.refs(repo, fetch), fetch ? refreshOpenPrs(true) : null]);
    if (fetch) setRepoFetching(repo, false);
    if (!res.success || repo !== state.repoPath) return;

    const shasChanged = JSON.stringify(res.branchShas) !== JSON.stringify(state.branchShas || {});
    if (shasChanged) { await loadRepo(repo); return; }

    if (JSON.stringify(res.tracking) !== JSON.stringify(state.tracking || {})) {
      state.tracking = res.tracking;
      renderBranches();
    }
  } finally {
    if (fetch) setRepoFetching(repo, false);
    refsBusy = false;
  }
}

// Fetch once, quietly, right after a repo is opened so ahead/behind and the branch
// cloud icons are not stale until the next 60s fetch. Runs after the graph is
// already on screen, never prompts for a login, and is skipped if the same repo
// was fetched in the last 30 seconds (quick switching between repos).
const _openFetchAt = {};
function fetchOnOpen(repo, tries = 0) {
  if (tries === 0) {
    if (Date.now() - (_openFetchAt[repo] || 0) < 30000) return;
    _openFetchAt[repo] = Date.now();
  }
  setTimeout(() => {
    if (state.repoPath !== repo) return;            // user moved on
    if (refsBusy && tries < 5) return fetchOnOpen(repo, tries + 1); // another refresh is running: try again shortly
    refreshRefs(true);
  }, tries === 0 ? 300 : 1000);
}

function showLoading(text) {
  const el = document.createElement('div');
  el.className = 'loading-overlay';
  el.innerHTML = `<div class="spinner"></div><div class="loading-text">${text}</div>`;
  repoView.style.position = 'relative';
  repoView.appendChild(el);
  return el;
}

// Transient bottom-right notification; auto-dismisses.
function showToast(message) {
  const container = $('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  container.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 250);
  }, 2500);
}

// ─── Branches Sidebar ─────────────────────────────────────────────────────────
// ─── Stale branches ───────────────────────────────────────────────────────────
// GitHub calls a branch "stale" when its last commit is more than three months
// old (the default branch is never stale). GitHub has no API for this list, so
// we apply the same rule to each branch tip's commit date — same result as
// github.com/<owner>/<repo>/branches/stale, with no network or sign-in needed.
// Small clock icon for the stale-branches toggle (a slash is drawn when they are hidden).
const ICON_CLOCK = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
  <circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4"/>
  <path d="M8 4.6V8l2.3 1.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
  <path class="stale-slash" d="M2.5 13.5l11-11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
</svg>`;

// Pull-request glyph (two nodes joined by a line, with an arrow head) for branches with an open PR.
const ICON_PR = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
  <circle cx="4" cy="3.5" r="1.7" stroke="currentColor" stroke-width="1.3"/>
  <circle cx="4" cy="12.5" r="1.7" stroke="currentColor" stroke-width="1.3"/>
  <circle cx="12" cy="12.5" r="1.7" stroke="currentColor" stroke-width="1.3"/>
  <path d="M4 5.2v5.6M12 10.8V6.5a2 2 0 0 0-2-2H8.5M10 2.8L8.3 4.5 10 6.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

function staleCutoff() {
  const d = new Date();
  d.setMonth(d.getMonth() - 3);
  return Math.floor(d.getTime() / 1000);
}

function isStaleBranch(value, cutoff) {
  const date = (state.branchDates || {})[value];
  if (!date || date >= cutoff) return false;
  if (value === state.currentBranch) return false;
  const short = value.replace(/^remotes\/[^/]+\//, '');
  if (short === 'HEAD') return false;
  if (state.defaultBranch && short === state.defaultBranch) return false;
  return true;
}

// Give the Push button its hover look while the current branch has unpushed commits.
function updatePushHighlight() {
  const btn = $('btn-push');
  if (!btn) return;
  const t = (state.tracking || {})[state.currentBranch];
  const pending = !!(t && t.ahead > 0);
  btn.classList.toggle('has-unpushed', pending);
  btn.title = pending
    ? `Push current branch (${t.ahead} unpushed commit${t.ahead === 1 ? '' : 's'})`
    : 'Push current branch';

  const pull = $('btn-pull');
  if (!pull) return;
  const behind = (t && t.behind) || 0;
  pull.classList.toggle('has-unpushed', behind > 0);
  pull.title = behind
    ? `Pull current branch (${behind} commit${behind === 1 ? '' : 's'} to pull)`
    : 'Pull current branch';
}

function renderBranches() {
  updatePushHighlight();
  const cutoff = staleCutoff();
  const hideStale = localStorage.getItem('hideStale') === '1';
  const all = state.branches;
  const staleSet = new Set(all.filter(b => isStaleBranch(b, cutoff)));

  // Toggle button in the panel header (hidden when nothing is stale).
  const btn = $('btn-stale');
  if (btn) {
    btn.style.display = staleSet.size ? '' : 'none';
    btn.innerHTML = ICON_CLOCK; // icon only; the count is in the tooltip
    btn.classList.toggle('active', hideStale);
    btn.title = `${staleSet.size} stale branch${staleSet.size === 1 ? '' : 'es'} (no commits for 3+ months, GitHub's rule).\n` +
      (hideStale ? 'Hidden — click to show them (dimmed)' : 'Shown dimmed — click to hide them');
  }

  // The tree is always built from ALL branches so hidden stale ones still count
  // when deciding whether a folder is flattened; they are skipped at render time
  // (opts.hideStale), leaving a folder with just its visible children.
  const locals  = all.filter(b => !b.startsWith('remotes/'));
  const remotes = all.filter(b => b.startsWith('remotes/'));

  // Each tree item: `path` is split on "/" to form the hierarchy; `value` is
  // the full identifier kept on the leaf for checkout (data-branch).
  const staleInfo = b => staleSet.has(b)
    ? { stale: true, lastCommit: state.branchDates[b] } : { stale: false };
  const localItems  = locals.map(b => ({
    path: b, value: b, current: b === state.currentBranch, ...staleInfo(b),
  }));
  const remoteItems = remotes.map(b => ({
    path: b.replace('remotes/', ''), value: b, current: false, ...staleInfo(b),
  }));

  // Which local branches also exist on origin (falls back to any remote when the
  // repo has no remote called "origin").
  const hasOrigin = remotes.some(b => b.startsWith('remotes/origin/'));
  const onRemote = new Set(remotes
    .filter(b => !hasOrigin || b.startsWith('remotes/origin/'))
    .map(b => b.split('/').slice(2).join('/')));

  render('local-branches-list', locals.length
    ? renderBranchTree(buildBranchTree(localItems), { remote: false, hideStale, onRemote, remoteName: hasOrigin ? 'origin' : 'the remote' })
    : html`<div class="empty-sidebar">No local branches</div>`);

  render('remote-branches-list', remotes.length
    ? renderBranchTree(buildBranchTree(remoteItems), { remote: true, hideStale })
    : html`<div class="empty-sidebar">No remote branches</div>`);
}

// ─── Local branch status (feeds the cloud icon next to each local branch) ─────
let _bsToken = 0;
async function refreshBranchStatus() {
  if (!state.repoPath) return;
  const repo = state.repoPath, tok = ++_bsToken;
  const res = await window.gitApp.branchStatus(repo);
  if (tok !== _bsToken || repo !== state.repoPath) return; // a newer refresh or another repo took over
  state.branchStatus = res.success ? res.statuses : {};
  state.branchStatusMain = res.success ? res.mainRef : null;
  renderBranches();
}

// ─── Open pull requests (feeds the PR marker next to local branches) ──────────
// Silent on failure (offline, no access, not GitHub): the markers just don't show.
let _prToken = 0;
// `force` skips the main process's one-minute cache; it is used by fetches (timer or right-click).
async function refreshOpenPrs(force) {
  if (!state.repoPath) return;
  const repo = state.repoPath, tok = ++_prToken;
  let res;
  try { res = await window.gitApp.githubOpenPrs(repo, force); } catch (e) { return; }
  if (tok !== _prToken || repo !== state.repoPath) return;
  if (!res || !res.success) return; // keep whatever we showed before
  state.openPrs = res.prs || {};
  renderBranches();
}

// Build a nested tree from branch items, splitting each `path` on "/".
// A node is either a folder (has children) or a leaf (has `.leaf`), never both
// — git forbids a branch and a branch-folder sharing a name.
function buildBranchTree(items) {
  const root = { children: {} };
  for (const item of items) {
    const parts = item.path.split('/');
    let node = root;
    parts.forEach((part, i) => {
      if (!node.children[part]) node.children[part] = { label: part, children: {} };
      node = node.children[part];
      if (i === parts.length - 1) node.leaf = item;
    });
  }
  return root;
}

// Render a tree node's children as an array of html templates (folders first,
// then leaves, each alphabetical). Folders use <details> for native collapse.
// Original SVG glyphs (git-branch, folder, checked-out check) in the style of
// desktop git clients. `currentColor` lets branch/folder icons inherit the row
// text colour; the current-branch check uses the theme green.
const ICON_BRANCH = `<svg class="tree-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
  <circle cx="4.5" cy="3.5" r="1.6" stroke="currentColor" stroke-width="1.3"/>
  <circle cx="4.5" cy="12.5" r="1.6" stroke="currentColor" stroke-width="1.3"/>
  <circle cx="11.5" cy="3.5" r="1.6" stroke="currentColor" stroke-width="1.3"/>
  <path d="M4.5 5.1v5.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
  <path d="M11.5 5.1V6a3 3 0 0 1-3 3H4.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
</svg>`;
const ICON_FOLDER = `<svg class="tree-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
  <path d="M1.5 4a1 1 0 0 1 1-1h3.1l1.3 1.6h6.6a1 1 0 0 1 1 1v6.4a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
</svg>`;
const ICON_FILE = `<svg class="tree-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
  <path d="M3 2h6.2L13 5.8V14a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
  <path d="M9 2v4h4" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
</svg>`;
// Local branch on / not on the remote: a cloud, dashed and struck through when local-only.
// The cloud icon next to a local branch says where it stands relative to the
// remote. Colour + stripe:  grey cloud = on the remote · yellow struck = local only
// · green struck = merged · red struck = its remote branch was deleted.
const CLOUD_PATH = 'M4.5 12.2h6.8a2.7 2.7 0 0 0 .4-5.4A3.9 3.9 0 0 0 4.2 7.5a2.35 2.35 0 0 0 .3 4.7z';
function originIconSvg(variant, title, text) {
  const struck = variant !== 'on';
  return `<svg class="origin-icon ${variant}" viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true" data-tip-title="${escHtml(title)}" data-tip="${escHtml(text)}">` +
    `<path d="${CLOUD_PATH}" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"${struck ? ' stroke-dasharray="2 1.6"' : ''}/>` +
    (struck ? '<path d="M2.5 2.5l11 11" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>' : '') +
    `</svg>`;
}
// Which icon (and explanation) a local branch gets.
function originIconFor(it, bs, onRemote, remoteName) {
  const main = state.branchStatusMain || 'the default branch';
  const remote = remoteName || 'the remote';
  const kind = bs && bs.kind;
  if (kind === 'merged') {
    const how = bs.how === 'merged'
      ? `All of its commits are already in ${main}.`
      : `Its changes are already in ${main} (a ${bs.how} merge).`;
    const still = bs.gone || !bs.upstream ? '' : ` Its branch still exists on ${remote}.`;
    return originIconSvg('merged', 'Merged', `${how} It is safe to delete.${still}`);
  }
  if (kind === 'gone') {
    return originIconSvg('gone', 'Remote branch deleted',
      `You pushed this branch, but it has since been deleted from ${remote} (usually after a pull request was merged). GitDenn can't confirm it was merged into ${main}, so check it before deleting.`);
  }
  if (onRemote && onRemote.has(it.value)) {
    const extra = kind === 'ahead' ? ` It has ${bs.ahead} newer commit${bs.ahead === 1 ? '' : 's'} that ${bs.ahead === 1 ? 'is' : 'are'} not pushed yet.` : '';
    return originIconSvg('on', `On ${remote}`, `This branch also exists on ${remote}.${extra}`);
  }
  const lost = bs && bs.unique > 0
    ? `Never pushed: ${bs.unique} commit${bs.unique === 1 ? ' exists' : 's exist'} only on this computer, so deleting it would lose that work.`
    : 'It has not been pushed, and it has no commits of its own yet.';
  return originIconSvg('off', 'Local only', `This branch is not on ${remote}. ${lost}`);
}

// Pop-out explaining a cloud icon (shown on hover).
function initOriginTip() {
  const tip = document.createElement('div');
  tip.id = 'origin-tip';
  tip.style.display = 'none';
  document.body.appendChild(tip);
  const legend = [
    ['on', 'Grey: on the remote'], ['off', 'Yellow: local only'],
    ['merged', 'Green: merged'], ['gone', 'Red: remote deleted'],
  ].map(([c, t]) => `<span class="ot-key"><i class="ot-dot ${c}"></i>${t}</span>`).join('');
  document.addEventListener('mouseover', e => {
    const ic = e.target.closest && e.target.closest('.origin-icon[data-tip]');
    if (!ic) return;
    tip.innerHTML = `<div class="ot-title">${escHtml(ic.getAttribute('data-tip-title'))}</div>` +
      `<div class="ot-text">${escHtml(ic.getAttribute('data-tip'))}</div><div class="ot-legend">${legend}</div>`;
    tip.style.display = 'block';
    const r = ic.getBoundingClientRect();
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let left = r.right + 10;
    if (left + w > window.innerWidth - 8) left = Math.max(8, r.left - w - 10);
    const top = Math.max(8, Math.min(r.top - 6, window.innerHeight - h - 8));
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
  });
  document.addEventListener('mouseout', e => {
    const ic = e.target.closest && e.target.closest('.origin-icon[data-tip]');
    if (ic && !(e.relatedTarget && ic.contains(e.relatedTarget))) tip.style.display = 'none';
  });
  // The list re-renders under the cursor (and scrolls): never leave a stale pop-out behind.
  document.addEventListener('scroll', () => { tip.style.display = 'none'; }, true);
  document.addEventListener('mousedown', () => { tip.style.display = 'none'; }, true);
}

const ICON_CHECK = `<svg class="tree-icon" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
  <rect x="1.5" y="1.5" width="13" height="13" rx="3.5" style="fill:var(--green)"/>
  <path d="M4.6 8.2l2.1 2.2 4.7-4.9" fill="none" style="stroke:var(--bg-deep)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

// If a folder's subtree is a straight chain ending in exactly one branch
// (e.g. fix/ → PROJ-304/ → safe-xml), return that branch and its full slash-joined
// name so it can be shown as a single row instead of nested folders.
function singleBranchChain(node) {
  const labels = [node.label];
  let n = node;
  while (!n.leaf) {
    const keys = Object.keys(n.children);
    if (keys.length !== 1) return null;
    n = n.children[keys[0]];
    labels.push(n.label);
  }
  return Object.keys(n.children).length ? null : { leaf: n.leaf, label: labels.join('/') };
}

// True if the subtree contains at least one branch that isn't hidden as stale.
function hasVisibleBranch(node, hideStale) {
  if (node.leaf && !(hideStale && node.leaf.stale)) return true;
  return Object.values(node.children || {}).some(c => hasVisibleBranch(c, hideStale));
}

function renderBranchTree(node, opts, depth = 0) {
  // In the remote view, folders that only lead to one branch are flattened to a
  // single row with the full name. The top level (the remote itself, e.g.
  // "origin") always stays a folder.
  const entries = Object.values(node.children).map(child => {
    let leafItem = child.leaf, label = child.label;
    if (!leafItem && opts.remote && depth >= 1) {
      const one = singleBranchChain(child);
      if (one) { leafItem = one.leaf; label = one.label; }
    }
    return { child, leafItem, label };
  }).filter(e => !opts.hideStale || (e.leafItem ? !e.leafItem.stale : hasVisibleBranch(e.child, true)))
  .sort((a, b) => {
    const aLeaf = !!a.leafItem, bLeaf = !!b.leafItem;
    if (aLeaf !== bLeaf) return aLeaf ? 1 : -1;
    return a.label.localeCompare(b.label);
  });

  return entries.map(({ child, leafItem, label }) => {
    if (leafItem && opts.leaf) return opts.leaf(leafItem);
    if (leafItem) {
      const it = leafItem;
      const cls = `branch-item${opts.remote ? ' branch-remote' : ''}${it.current ? ' current' : ''}${it.stale ? ' stale' : ''}`;
      const tip = [
        it.stale ? `Stale — last commit ${new Date(it.lastCommit * 1000).toLocaleDateString()} (${relativeDate(it.lastCommit)})` : '',
        opts.remote ? 'Double-click to check out locally' : '',
      ].filter(Boolean).join('\n');
      const title = tip ? raw(` title="${escHtml(tip)}"`) : '';
      const bsInfo = opts.remote ? null : (state.branchStatus || {})[it.value];
      const track = opts.remote ? null : (state.tracking || {})[it.value];
      const ab = track && (track.ahead || track.behind) ? html`
        <span class="branch-ab">
          ${track.ahead ? html`<span class="ab ab-ahead">${track.ahead}↑</span>` : ''}
          ${track.behind ? html`<span class="ab ab-behind">${track.behind}↓</span>` : ''}
        </span>` : '';
      // Local branches match a PR by name; remote ones only when they are on origin (where PRs are read from).
      const prKey = opts.remote ? (it.value.startsWith('remotes/origin/') ? it.value.slice('remotes/origin/'.length) : null) : it.value;
      const pr = prKey ? (state.openPrs || {})[prKey] : null;
      // An open PR means the branch is on the remote, so its marker takes the cloud icon's place.
      const prMark = pr ? html`<span class="pr-marker${pr.draft ? ' draft' : ''}" data-url="${pr.url}" title="${(pr.draft ? 'Draft pull request' : 'Open pull request') + ' #' + pr.number + ': ' + pr.title + '\nClick to open on GitHub'}">${raw(ICON_PR)}</span>` : '';
      return html`
        <div class="${cls}" data-branch="${it.value}"${title}>
          ${raw(it.current ? ICON_CHECK : ICON_BRANCH)}
          <span class="branch-name">${label}</span>
          ${ab}
          ${pr ? prMark : (!opts.remote && opts.onRemote ? raw(originIconFor(it, bsInfo, opts.onRemote, opts.remoteName)) : '')}
        </div>`;
    }
    // Local folders open by default; remote folders stay folded except the
    // top-level remote (e.g. "origin"), so the Remote list opens onto origin.
    const isOpen = !opts.remote || depth === 0;
    return html`
      <details class="branch-folder" ${isOpen ? raw('open') : ''}>
        <summary class="branch-folder-label">${raw(ICON_FOLDER)}${child.label}</summary>
        <div class="branch-tree-children">${renderBranchTree(child, opts, depth + 1)}</div>
      </details>`;
  });
}

// Double-clicking a remote branch checks it out as a local tracking branch.
function scrollToBranch(branch) {
  if (!branch || !state.commits) return;
  console.log('[scrollToBranch] branch=', branch, 'branchShas keys=', Object.keys(state.branchShas || {}).slice(0, 10));
  const sha = state.branchShas && state.branchShas[branch];
  console.log('[scrollToBranch] sha=', sha);
  if (!sha) return;
  selectCommit(sha, null);
  const rowEl = document.querySelector(`.commit-row[data-sha="${sha}"]`);
  console.log('[scrollToBranch] rowEl=', rowEl);
  if (rowEl) rowEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function checkoutRemoteBranch(remoteBranch) {
  if (!remoteBranch || !state.repoPath) return;
  const label = remoteBranch.replace('remotes/', '');
  const overlay = showLoading(`Checking out ${label}…`);
  const result = await window.gitApp.checkoutRemote(state.repoPath, remoteBranch);
  overlay.remove();
  if (!result.success) {
    alert(`Checkout failed: ${result.error}`);
    return;
  }
  resetDetailPanel(); // new branch → drop the old commit's details
  await loadRepo(state.repoPath); // refresh branches, current branch, and graph
  showToast(`Checked out ${result.branch}`);
}

// Double-clicking a local branch switches to it.
async function checkoutLocalBranch(branch) {
  if (!branch || !state.repoPath) return;
  if (branch === state.currentBranch) return; // already on it
  const overlay = showLoading(`Switching to ${branch}…`);
  const result = await window.gitApp.checkout(state.repoPath, branch);
  overlay.remove();
  if (!result.success) {
    alert(`Checkout failed: ${result.error}`);
    return;
  }
  resetDetailPanel(); // new branch → drop the old commit's details
  await loadRepo(state.repoPath); // refresh branches, current branch, and graph
  showToast(`Switched to ${branch}`);
}

// A branch label in the graph was double-clicked. Remote labels check out the
// matching local branch if there is one, otherwise create a tracking branch.
function checkoutFromGraph(kind, ref) {
  if (!ref) return;
  if (kind === 'local') return checkoutLocalBranch(ref);
  const short = ref.replace(/^remotes\/[^/]+\//, '');
  if ((state.branches || []).includes(short)) return checkoutLocalBranch(short);
  return checkoutRemoteBranch(ref);
}

let _ctxBranch = null;

function showBranchCtxMenu(x, y, branch, { isCurrent, isRemote }) {
  _ctxBranch = branch;
  const menu = $('branch-ctx-menu');

  // Open branch = check it out (same as double-clicking it). Remote branches use
  // their own "Open branch (as local)" item below.
  const open = $('ctx-open-branch');
  open.style.display = isRemote ? 'none' : 'block';
  open.disabled = isCurrent;
  open.title = isCurrent ? 'This branch is already checked out' : '';
  if (!isRemote) open.onclick = () => { const b = _ctxBranch; hideBranchCtxMenu(); checkoutLocalBranch(b); };

  $('ctx-copy-branch').onclick = () => { const b = _ctxBranch; hideBranchCtxMenu(); doCopyBranchName(b); };

  const pull = $('ctx-pull-branch');
  pull.style.display = isRemote ? 'none' : 'block';
  if (!isRemote) pull.onclick = () => { const b = _ctxBranch; hideBranchCtxMenu(); doPullBranch(b); };

  const mrg = $('ctx-merge-branch');
  mrg.style.display = isCurrent ? 'none' : 'block';
  mrg.textContent = state.currentBranch ? `Merge into ${state.currentBranch}` : 'Merge into current branch';
  mrg.onclick = () => { const b = _ctxBranch; hideBranchCtxMenu(); doMergeBranch(b); };

  const checkout = $('ctx-checkout-remote');
  checkout.style.display = isRemote ? 'block' : 'none';
  if (isRemote) checkout.onclick = () => { const b = _ctxBranch; hideBranchCtxMenu(); checkoutRemoteBranch(b); };

  const ren = $('ctx-rename-branch');
  ren.style.display = isRemote ? 'none' : 'block';
  if (!isRemote) {
    ren.disabled = isCurrent;
    ren.title = isCurrent ? 'Cannot rename the currently checked-out branch' : '';
    ren.onclick = () => { const b = _ctxBranch; hideBranchCtxMenu(); doRenameBranch(b); };
  }

  const sep = $('ctx-sep-delete');
  sep.style.display = isRemote ? 'none' : 'block';

  const del = $('ctx-delete-branch');
  del.style.display = isRemote ? 'none' : 'block';
  if (!isRemote) {
    del.disabled = false;
    del.title = isCurrent ? 'Switches to the default branch first, then deletes this one' : '';
    del.onclick = () => { const b = _ctxBranch; hideBranchCtxMenu(); doDeleteBranch(b); };
  }

  menu.style.display = 'block';
  // Clamp to viewport
  const vw = window.innerWidth, vh = window.innerHeight;
  const mw = 200, mh = isRemote ? 100 : 170;
  menu.style.left = (x + mw > vw ? vw - mw - 4 : x) + 'px';
  menu.style.top  = (y + mh > vh ? vh - mh - 4 : y) + 'px';
}

function hideBranchCtxMenu() {
  $('branch-ctx-menu').style.display = 'none';
  _ctxBranch = null;
}

// Copies the plain branch name. A remote branch is held as "remotes/origin/foo/bar"; only "foo/bar"
// is copied, so pasting it into New branch can't create a branch that starts with "remotes/".
function doCopyBranchName(branch) {
  if (!branch) return;
  const name = branch.replace(/^remotes\/[^/]+\//, '');
  navigator.clipboard.writeText(name).then(() => showToast(`Copied: ${name}`));
}

async function doMergeBranch(branch) {
  if (!branch || !state.repoPath) return;
  const into = state.currentBranch || 'the current branch';
  if (!confirm(`Merge "${branch}" into "${into}"?`)) return;
  const overlay = showLoading(`Merging ${branch}…`);
  const res = await window.gitApp.merge(state.repoPath, branch);
  overlay.remove();
  if (!res.success) {
    if (res.conflict) return conflictStopped('Merge');
    alert(`Merge failed: ${res.error}`);
    return;
  }
  showToast(res.upToDate ? `${into} is already up to date with ${branch}` : `Merged ${branch} into ${into}`);
  await loadRepo(state.repoPath);
}

async function doRenameBranch(branch) {
  if (!branch || !state.repoPath) return;
  const newName = prompt(`Rename "${branch}" to:`, branch);
  if (!newName || newName === branch) return;
  const result = await window.gitApp.renameBranch(state.repoPath, branch, newName);
  if (!result.success) {
    alert(`Rename failed: ${result.error}`);
    return;
  }
  showToast(`Renamed to ${newName}`);
  await loadRepo(state.repoPath);
}

// Where to go when the checked-out branch is deleted: the default branch (a local
// copy if there is one, else a new local branch tracking the remote one).
function branchToLeaveFor(deleting) {
  const all = state.branches || [];
  const locals = all.filter(b => !b.startsWith('remotes/'));
  const candidates = [state.defaultBranch, 'main', 'master'].filter(Boolean);
  for (const n of candidates) {
    if (n !== deleting && locals.includes(n)) return { name: n, remote: null };
  }
  for (const n of candidates) {
    const r = all.find(b => b.startsWith('remotes/') && b.split('/').slice(2).join('/') === n);
    if (n !== deleting && r) return { name: n, remote: r };
  }
  return null;
}

async function doDeleteBranch(branch) {
  if (!branch || !state.repoPath) return;
  const isCurrent = branch === state.currentBranch;
  let target = null;
  if (isCurrent) {
    target = branchToLeaveFor(branch);
    if (!target) {
      alert(`"${branch}" is checked out and there is no default branch to switch to. Check out another branch first.`);
      return;
    }
  }
  const msg = isCurrent
    ? `Delete branch "${branch}"?\n\nIt is checked out, so GitDenn will switch to "${target.name}" first. Any uncommitted changes come with you.\n\nThis cannot be undone.`
    : `Delete branch "${branch}"?\n\nThis cannot be undone.`;
  if (!confirm(msg)) return;

  if (isCurrent) {
    const overlay = showLoading(`Switching to ${target.name}…`);
    const sw = target.remote
      ? await window.gitApp.checkoutRemote(state.repoPath, target.remote)
      : await window.gitApp.checkout(state.repoPath, target.name);
    overlay.remove();
    if (!sw.success) {
      alert(`Could not switch to ${target.name}, so "${branch}" was not deleted: ${sw.error}`);
      return;
    }
  }

  const result = await window.gitApp.deleteBranch(state.repoPath, branch);
  if (!result.success) {
    alert(`Delete failed: ${result.error}`);
    if (isCurrent) { resetDetailPanel(); await loadRepo(state.repoPath); }
    return;
  }
  if (isCurrent) resetDetailPanel();
  showToast(isCurrent ? `Deleted ${branch}; now on ${target.name}` : `Deleted branch ${branch}`);
  await loadRepo(state.repoPath);
}

// "3 modified · 2 staged · 5 untracked" chips shown after the subject of the
// Uncommitted changes row in the graph.
function wipChips(c) {
  c = c || {};
  const chip = (n, cls, label) => n > 0 ? html`<span class="chip ${cls}">${n} ${label}</span>` : '';
  return html`<span class="wip-chips">${chip(c.modified, 'modified', 'modified')}${chip(c.staged, 'staged', 'staged')}${chip(c.untracked, 'untracked', 'untracked')}</span>`;
}

// ─── Graph Layout Engine ──────────────────────────────────────────────────────
function computeGraphLayout(commits) {
  // Each commit gets assigned a lane (column).
  // Rules:
  //   - Lane 0 (leftmost) is reserved for main/master (or, if the repo has
  //     neither, its default branch): that branch's first-parent line always sits
  //     there and no other branch may use it.
  //   - If the repo's default branch is something else (e.g. "staging") and a
  //     main/master also exists, the default branch gets lane 1, also reserved.
  //   - Otherwise a commit takes the lane a child reserved for it, else the
  //     leftmost free lane; a merged-in (2nd+) parent gets a new lane.
  //   - A lane is released once the line that occupied it has reached its parent.
  const shaToIndex = new Map();
  commits.forEach((c, i) => shaToIndex.set(c.sha, i));

  const { main, second } = findTrunk(commits, shaToIndex);
  const reserved = main.size ? (second.size ? 2 : 1) : 0;
  const lanes = ['\0main', '\0second'].slice(0, reserved); // lanes[i] = owner sha, or null when free
  const rows  = [];
  // Fixed lane of a commit on a reserved branch, else -1.
  const fixedLane = sha => main.has(sha) ? 0 : second.has(sha) ? 1 : -1;

  function allocLane(sha) {
    // prefer an existing null slot (reserved lanes are non-null, so never picked)
    const empty = lanes.indexOf(null);
    if (empty !== -1) { lanes[empty] = sha; return empty; }
    lanes.push(sha);
    return lanes.length - 1;
  }

  // Open lanes for each commit (sha -> lane index), and lanes to free once a
  // given commit's row is reached (a line descending in them ends there).
  const openLanes = new Map();
  const releaseAt = new Map();
  const releaseLater = (sha, lane) => {
    if (!releaseAt.has(sha)) releaseAt.set(sha, []);
    releaseAt.get(sha).push(lane);
  };

  for (let i = 0; i < commits.length; i++) {
    const commit = commits[i];
    let lane = fixedLane(commit.sha);

    if (lane >= 0) {
      openLanes.delete(commit.sha);
    } else if (openLanes.has(commit.sha)) {
      // Already allocated a lane by a child
      lane = openLanes.get(commit.sha);
      openLanes.delete(commit.sha);
    } else {
      lane = allocLane(commit.sha);
    }

    // Lines that were descending to this commit have arrived: free their lanes.
    if (releaseAt.has(commit.sha)) {
      for (const l of releaseAt.get(commit.sha)) if (l !== lane && l >= reserved) lanes[l] = null;
      releaseAt.delete(commit.sha);
    }

    // Connections: lines from this commit to each parent
    const connections = [];

    commit.parents.forEach((parentSha, pi) => {
      const parentIdx = shaToIndex.get(parentSha);
      if (parentIdx === undefined) return; // parent not in visible range

      let parentLane;
      const fixed = fixedLane(parentSha);
      if (fixed >= 0) {
        parentLane = fixed;
        openLanes.set(parentSha, fixed);
        // A branch's line descends in its own lane until it reaches the reserved one.
        if (pi === 0 && lane >= reserved) releaseLater(parentSha, lane);
      } else if (openLanes.has(parentSha)) {
        parentLane = openLanes.get(parentSha);
        if (pi === 0 && lane !== parentLane && lane >= reserved) {
          // Converging into a lane that is already open: ours is free after the parent row.
          releaseLater(parentSha, lane);
        }
      } else {
        // Allocate a lane for this parent
        if (pi === 0 && lane >= reserved) {
          // First parent: reuse this commit's lane
          parentLane = lane;
          lanes[lane] = parentSha;
        } else {
          parentLane = allocLane(parentSha);
        }
        openLanes.set(parentSha, parentLane);
      }
      connections.push({ fromLane: lane, toLane: parentLane, parentSha, first: pi === 0 });
    });

    // If no parents (root commit), free the lane (never a reserved lane)
    if (commit.parents.length === 0 && lane >= reserved) {
      lanes[lane] = null;
    }

    const maxLane = Math.max(lane, ...connections.map(c => Math.max(c.fromLane, c.toLane)), 0);
    rows.push({ commit, lane, connections, maxLane, isMain: main.has(commit.sha), isSecond: second.has(commit.sha) });
  }

  return rows;
}

// The reserved branches' first-parent lines.
//   main   - main/master (preferring the repo's default if that is one of them);
//            if neither exists, the default branch itself.
//   second - the repo's default branch when it is neither (e.g. "staging") and
//            a main/master exists; only the part not already on main's line.
// Each walks from the branch tip (origin's and the local one, so unpushed local
// commits count). The uncommitted-changes row joins the line it sits on top of.
function findTrunk(commits, shaToIndex) {
  const main = new Set(), second = new Set();
  const shas = state.branchShas || {};
  const exists = n => !!(n && (shas['remotes/origin/' + n] || shas[n]));
  const def = state.defaultBranch;
  const primary = ['main', 'master'].includes(def) && exists(def)
    ? def
    : ['main', 'master'].find(exists) || (exists(def) ? def : null);
  if (!primary) return { main, second };

  const walk = (name, into, stopAt) => {
    for (const tip of [shas['remotes/origin/' + name], shas[name]]) {
      let i = tip ? shaToIndex.get(tip) : undefined;
      while (i !== undefined && !into.has(commits[i].sha) && !(stopAt && stopAt.has(commits[i].sha))) {
        into.add(commits[i].sha);
        const parent = commits[i].parents[0];
        i = parent ? shaToIndex.get(parent) : undefined;
      }
    }
  };
  walk(primary, main);
  if (def && def !== primary && exists(def)) walk(def, second, main);

  for (const c of commits) {
    if (!c.isWip || !c.parents[0]) continue;
    if (main.has(c.parents[0])) main.add(c.sha);
    else if (second.has(c.parents[0])) second.add(c.sha);
  }
  return { main, second };
}

// ─── Render Commit Rows (DOM) ─────────────────────────────────────────────────
function renderCommitRows(graphData) {
  const totalRows = graphData.length;
  commitRows.style.height = `${totalRows * ROW_H}px`;

  // Compute max lane for canvas width
  const maxLane = graphData.reduce((m, r) => Math.max(m, r.maxLane), 0);
  const canvasW = LANE_PAD + (maxLane + 1) * COL_W + COL_W;
  graphCanvas.width  = Math.min(canvasW, GRAPH_W);
  graphCanvas.height = totalRows * ROW_H;
  graphCanvas.style.width  = graphCanvas.width + 'px';
  graphCanvas.style.height = graphCanvas.height + 'px';

  const remoteNames = getRemoteNames();
  render(commitRows, graphData.map((row, i) => {
    const { commit } = row;
    const selected = (commit.sha === state.selectedSha || (state.multiSel || []).includes(commit.sha)) ? 'selected' : '';
    const branchRefs = filterSyncedRemotes(
      commit.refs.filter(r => !r.startsWith('tag: ')),
      remoteNames
    );
    const tagRefs    = commit.refs.filter(r =>  r.startsWith('tag: '));
    // Tint the graph cell to the right of this commit's graph line only.
    const lineX = LANE_PAD + row.lane * COL_W + COL_W / 2;
    const tint = raw(` style="--lane-tint: color-mix(in srgb, ${rowColor(row)} 12%, transparent); --line-x: ${lineX}px"`);
    if (commit.isWip) {
      // No author / date / SHA / tag cells: the message cell takes the whole rest of the row.
      return html`
        <div class="commit-row wip ${selected}" data-sha="${commit.sha}" data-idx="${i}"${tint}>
          <div class="commit-branch"></div>
          <div class="commit-graph-cell"></div>
          <div class="commit-msg">
            <span class="msg-text">${commit.subject}</span>${wipChips(commit.counts)}
          </div>
        </div>
      `;
    }
    return html`
      <div class="commit-row ${selected}" data-sha="${commit.sha}" data-idx="${i}"${tint}>
        <div class="commit-branch">${raw(buildRefBadges(branchRefs, rowColor(row), remoteNames))}</div>
        <div class="commit-graph-cell"></div>
        <div class="commit-msg">
          <span class="msg-text">${commit.subject}</span>
        </div>
        <div class="commit-author">${commit.authorName}</div>
        <div class="commit-date">${relativeDate(commit.timestamp)}</div>
        <div class="commit-sha">${commit.shortSha}</div>
        <div class="commit-tags">${raw(buildRefBadges(tagRefs))}</div>
      </div>
    `;
  }));
}

// The set of remote names in the repo (e.g. "origin"), derived from the
// "remotes/<name>/..." entries in the branch list.
function getRemoteNames() {
  const names = new Set();
  state.branches.forEach(b => {
    if (b.startsWith('remotes/')) {
      const remote = b.slice('remotes/'.length).split('/')[0];
      if (remote) names.add(remote);
    }
  });
  return names;
}

// Drop a remote ref (e.g. "origin/staging") when a local branch of the same
// name decorates the SAME commit — i.e. they're in sync, so show only the
// local. Refs on a commit share its SHA, so co-location means in-sync.
function filterSyncedRemotes(refs, remoteNames) {
  const localNames = new Set();
  refs.forEach(ref => {
    if (ref === 'HEAD') return;
    if (ref.startsWith('HEAD -> ')) { localNames.add(ref.slice(8)); return; }
    if (!remoteNames.has(ref.split('/')[0])) localNames.add(ref); // local branch
  });

  return refs.filter(ref => {
    if (ref === 'HEAD' || ref.startsWith('HEAD -> ')) return true;
    const remote = ref.split('/')[0];
    if (remoteNames.has(remote)) {
      const branchName = ref.slice(remote.length + 1); // strip "origin/"
      if (localNames.has(branchName)) return false; // in sync → hide remote
    }
    return true;
  });
}

// When `color` is given (a commit's graph lane colour), branch-type badges are
// tinted to match the graph; tag badges keep their own colour. Remote badges
// have their "<remote>/" prefix stripped for display, and the symbolic
// "<remote>/HEAD" ref is omitted entirely.
function buildRefBadges(refs, color, remoteNames) {
  const style = color
    ? ` style="color:${color};border-color:${color};background:color-mix(in srgb, ${color} 16%, transparent)"`
    : '';
  const remotes = remoteNames || new Set();
  return refs.map(ref => {
    let cls, label;
    let attrs = '', hint = ''; // double-click to check out (branches only)
    if (ref === 'HEAD') { cls = 'ref-head'; label = 'HEAD'; }
    else if (ref.startsWith('HEAD -> ')) { cls = 'ref-head'; label = ref.slice(8); }
    else if (ref.startsWith('tag: ')) { cls = 'ref-tag'; label = ref.slice(5); }
    else if (ref.startsWith('stash: ')) { cls = 'ref-stash'; label = ref.slice(7); }
    else {
      const remote = ref.split('/')[0];
      if (remotes.has(remote)) {
        label = ref.slice(remote.length + 1); // strip "origin/"
        if (label === 'HEAD' || label === '') return ''; // skip "origin/HEAD"
        cls = 'ref-remote';
        attrs = ` data-checkout="remote" data-ref="${escHtml('remotes/' + ref)}"`;
        hint = ' (double-click to check out)';
      } else {
        cls = 'ref-branch'; label = ref;
        attrs = ` data-checkout="local" data-ref="${escHtml(ref)}"`;
        hint = ' (double-click to check out)';
      }
    }
    const st = cls === 'ref-tag' ? '' : style; // tags keep their own colour
    const safe = escHtml(label);
    // title shows the full name on hover (badge text may be ellipsised in CSS)
    return `<span class="ref-badge ${cls}"${st}${attrs} title="${safe}${hint}">${safe}</span>`;
  }).join('');
}

// ─── Canvas Graph Painter ─────────────────────────────────────────────────────
function paintGraph(graphData) {
  if (!graphData) return;
  const canvas = graphCanvas;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;

  // Resize for DPR
  const cssW = canvas.width;
  const cssH = canvas.height;
  canvas.width  = cssW * dpr;
  canvas.height = cssH * dpr;
  canvas.style.width  = cssW + 'px';
  canvas.style.height = cssH + 'px';
  ctx.scale(dpr, dpr);

  ctx.clearRect(0, 0, cssW, cssH);

  // Only paint visible rows for performance
  const scrollTop = graphScroll.scrollTop;
  const scrollH   = graphScroll.clientHeight;
  const firstRow  = Math.max(0, Math.floor(scrollTop / ROW_H) - 2);
  const lastRow   = Math.min(graphData.length - 1, Math.ceil((scrollTop + scrollH) / ROW_H) + 2);

  const laneX = lane => LANE_PAD + lane * COL_W + COL_W / 2;
  const rowY  = idx  => idx * ROW_H + ROW_H / 2;
  const color = lane => LANE_COLORS[lane % LANE_COLORS.length];

  // Map sha → row index for O(1) parent lookups
  const shaToIndex = new Map();
  for (let i = 0; i < graphData.length; i++) shaToIndex.set(graphData[i].commit.sha, i);

  // Draw edges — orthogonal (right-angle) routing with rounded corners.
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Start from row 0, not firstRow: an edge runs from a child (above) down to its
  // parent (below), so a long line whose child is scrolled out of view above must
  // still be drawn through the visible area. Edges that end above the viewport
  // (parent before firstRow) are skipped.
  // Two passes: every other branch's lines first, then the default branch's green
  // trunk last, so the trunk is always on top and other lines (e.g. a merge line
  // running down the trunk's lane) only show where they leave it.
  for (const pass of [0, 1, 2])
  for (let i = 0; i <= lastRow; i++) {
    const row = graphData[i];
    row.connections.forEach(({ fromLane, toLane, parentSha, first }) => {
      const parentRow = shaToIndex.has(parentSha) ? shaToIndex.get(parentSha) : -1;
      if (parentRow < 0 || parentRow < firstRow) return;
      // Pass 0: everything else; 1: the second reserved branch; 2: main's line on top.
      const trunk = first && row.isMain && graphData[parentRow].isMain;
      const secondLine = !trunk && first && row.isSecond;
      if ((trunk ? 2 : secondLine ? 1 : 0) !== pass) return;

      const x1 = laneX(fromLane);
      const y1 = rowY(i);
      const x2 = laneX(toLane);
      const y2 = rowY(parentRow);

      ctx.beginPath();
      // Colour the line after the lane it mostly runs in.
      // The default branch's own first-parent line is the reserved green.
      ctx.strokeStyle = trunk ? MAIN_COLOR : secondLine ? SECOND_COLOR : color(first ? fromLane : toLane);
      ctx.lineWidth = 2;
      ctx.moveTo(x1, y1);

      if (x1 === x2) {
        ctx.lineTo(x2, y2);
      } else {
        const r = Math.min(7, Math.abs(x2 - x1), Math.abs(y2 - y1) / 2);
        if (first) {
          // Branch base / convergence: descend in the child's lane, then turn
          // into the parent's lane at the bottom (near the parent).
          ctx.arcTo(x1, y2, x2, y2, r);
        } else {
          // Merge: turn out of the child's lane at the top, then descend in the
          // parent's lane down to the parent.
          ctx.arcTo(x2, y1, x2, y2, r);
        }
        ctx.lineTo(x2, y2);
      }
      ctx.stroke();
    });
  }

  // Draw commit nodes as author-initial avatars
  ctx.font = NODE_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = firstRow; i <= lastRow; i++) {
    const row = graphData[i];
    const x = laneX(row.lane);
    const y = rowY(i);
    const c = rowColor(row);

    // WIP (uncommitted changes) node: hollow dashed ring, no initials
    if (row.commit.isWip) {
      ctx.beginPath();
      ctx.arc(x, y, NODE_R, 0, Math.PI * 2);
      ctx.fillStyle = '#2d2e28';
      ctx.fill();
      ctx.setLineDash([2.5, 2.5]);
      ctx.strokeStyle = '#a6e22e';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.setLineDash([]);
      if (row.commit.sha === state.selectedSha) {
        ctx.beginPath();
        ctx.arc(x, y, NODE_R + 2.5, 0, Math.PI * 2);
        ctx.strokeStyle = '#f8f8f2';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      continue;
    }

    // Filled avatar circle
    ctx.beginPath();
    ctx.arc(x, y, NODE_R, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.fill();

    // Merge commits: subtle dark inner ring
    if (row.commit.parents.length > 1) {
      ctx.beginPath();
      ctx.arc(x, y, NODE_R, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(30,31,28,0.55)';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Selection ring
    if (row.commit.sha === state.selectedSha) {
      ctx.beginPath();
      ctx.arc(x, y, NODE_R + 2.5, 0, Math.PI * 2);
      ctx.strokeStyle = '#f8f8f2';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Author initials
    ctx.fillStyle = textOn(c);
    ctx.fillText(authorInitials(row.commit.authorName), x, y + 0.5);
  }
}

// ─── Multi-select & squash ────────────────────────────────────────────────────
function applySelectionClasses() {
  const multi = state.multiSel || [];
  document.querySelectorAll('.commit-row').forEach(el => {
    el.classList.toggle('selected', el.dataset.sha === state.selectedSha || multi.includes(el.dataset.sha));
  });
}

function toggleMultiSelect(sha) {
  if (sha === '__WIP__') return;
  let multi = state.multiSel || [];
  if (!multi.length && state.selectedSha && state.selectedSha !== '__WIP__') multi = [state.selectedSha];
  multi = multi.includes(sha) ? multi.filter(s => s !== sha) : [...multi, sha];
  state.multiSel = multi;
  state.selectedSha = sha; // anchor for shift-range
  applySelectionClasses();
}

function rangeMultiSelect(sha) {
  if (sha === '__WIP__') return;
  const order = state.commits.map(c => c.sha);
  const a = order.indexOf(state.selectedSha);
  const b = order.indexOf(sha);
  if (a < 0 || b < 0) return selectCommit(sha, b);
  const [lo, hi] = a < b ? [a, b] : [b, a];
  state.multiSel = order.slice(lo, hi + 1).filter(s => s !== '__WIP__');
  applySelectionClasses(); // keep the anchor so further shift-clicks re-range
}

function showCommitCtxMenu(x, y) {
  const n = (state.multiSel || []).length || 1;
  const btn = $('ctx-squash-commits');
  btn.textContent = n > 1 ? `Squash ${n} commits` : 'Squash commits';
  btn.disabled = n < 2;
  btn.title = n < 2 ? 'Ctrl-click or Shift-click to select two or more commits first' : '';
  btn.onclick = () => { hideCommitCtxMenu(); showSquashModal(); };
  const cp = $('ctx-cherry-pick');
  const picks = cherryPickShas();
  cp.textContent = picks.length > 1 ? `Cherry-pick ${picks.length} commits` : 'Cherry-pick commit';
  cp.onclick = () => { hideCommitCtxMenu(); doCherryPick(picks); };
  const rv = $('ctx-revert');
  rv.textContent = picks.length > 1 ? `Revert ${picks.length} commits` : 'Revert commit';
  rv.onclick = () => { hideCommitCtxMenu(); doRevert(picks); };
  const dr = $('ctx-drop');
  dr.textContent = picks.length > 1 ? `Drop ${picks.length} commits` : 'Drop commit';
  dr.onclick = () => { hideCommitCtxMenu(); doDropCommits(picks); };
  const menu = $('commit-ctx-menu');
  menu.style.display = 'block';
  const vw = window.innerWidth, vh = window.innerHeight;
  menu.style.left = (x + 180 > vw ? vw - 184 : x) + 'px';
  menu.style.top  = (y + 140 > vh ? vh - 144 : y) + 'px';
}
// The commits a cherry-pick applies: the multi-selection, else the selected one,
// oldest first (the commit list is newest-first).
function cherryPickShas() {
  const multi = (state.multiSel || []).filter(s => s !== '__WIP__');
  const shas = multi.length ? multi : (state.selectedSha && state.selectedSha !== '__WIP__' ? [state.selectedSha] : []);
  const order = state.commits.map(c => c.sha);
  return [...shas].sort((a, b) => order.indexOf(b) - order.indexOf(a));
}

async function doCherryPick(shas) {
  if (!state.repoPath || !shas.length) return;
  const overlay = showLoading(`Cherry-picking onto ${state.currentBranch || 'HEAD'}…`);
  const res = await window.gitApp.cherryPick(state.repoPath, shas);
  overlay.remove();
  if (!res.success) {
    if (res.conflict) return conflictStopped('Cherry-pick');
    alert(`Cherry-pick failed: ${res.error}`);
    return;
  }
  state.multiSel = [];
  resetDetailPanel();
  await loadRepo(state.repoPath);
  showToast(`Cherry-picked ${shas.length} commit${shas.length === 1 ? '' : 's'} onto ${state.currentBranch || 'HEAD'}`);
}

// Drop these commits from the current branch's history (a rewrite: later commits get new ids).
async function doDropCommits(shas) {
  if (!state.repoPath || !shas.length) return;
  const subjectOf = sha => ((state.commits.find(c => c.sha === sha) || {}).subject || sha.slice(0, 7));
  const what = shas.length === 1 ? `"${subjectOf(shas[0])}"` : `${shas.length} commits`;
  const branch = state.currentBranch || 'the current branch';
  if (!confirm(`Drop ${what} from ${branch}?\n\nThis rewrites history: the commit${shas.length === 1 ? '' : 's'} (and ${shas.length === 1 ? 'its' : 'their'} changes) will be gone from ${branch}, and later commits get new ids. If ${branch} has already been pushed you will need to force-push afterwards.\n\nTo undo a commit without rewriting history, use Revert instead.`)) return;
  const overlay = showLoading(`Dropping from ${state.currentBranch || 'HEAD'}…`);
  const res = await window.gitApp.dropCommits(state.repoPath, shas);
  overlay.remove();
  if (!res.success) { alert(`Drop failed: ${res.error}`); return; }
  state.multiSel = [];
  resetDetailPanel();
  await loadRepo(state.repoPath);
  showToast(`Dropped ${shas.length === 1 ? 'the commit' : `${shas.length} commits`} from ${state.currentBranch || 'HEAD'}`);
}

// Add a new commit that undoes each of these commits (newest first, so later changes come off first).
async function doRevert(shas) {
  if (!state.repoPath || !shas.length) return;
  const subjectOf = sha => ((state.commits.find(c => c.sha === sha) || {}).subject || sha.slice(0, 7)).split('\n')[0];
  const what = shas.length === 1 ? `"${subjectOf(shas[0])}"` : `${shas.length} commits`;
  if (!confirm(`Revert ${what}?\n\nThis adds ${shas.length === 1 ? 'a new commit' : 'new commits'} on ${state.currentBranch || 'the current branch'} that undo${shas.length === 1 ? 'es' : ''} the changes. Nothing is removed from the history.`)) return;
  const overlay = showLoading(`Reverting on ${state.currentBranch || 'HEAD'}…`);
  const res = await window.gitApp.revert(state.repoPath, [...shas].reverse());
  overlay.remove();
  if (!res.success) {
    if (res.conflict) return conflictStopped('Revert');
    alert(`Revert failed: ${res.error}`);
    return;
  }
  state.multiSel = [];
  resetDetailPanel();
  await loadRepo(state.repoPath);
  showToast(`Reverted ${shas.length === 1 ? 'the commit' : `${shas.length} commits`} on ${state.currentBranch || 'HEAD'}`);
}

function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function showFileCtxMenu(x, y, path, { stash = false, dir = false } = {}) {
  const rel = path.replace(/\\/g, '/');
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  const copy = (text, what) => {
    hideFileCtxMenu();
    navigator.clipboard.writeText(text).then(() => showToast(`Copied ${what}`), () => alert('Could not copy to the clipboard'));
  };
  $('ctx-copy-filename').onclick = () => copy(name, 'file name');
  $('ctx-copy-relpath').onclick = () => copy(rel, 'relative path');
  $('ctx-copy-filename').textContent = dir ? 'Copy folder name' : 'Copy filename';
  // Uncommitted changes only: stash just this file / folder into its own stash.
  $('ctx-stash-path').style.display = stash ? '' : 'none';
  $('ctx-sep-stash-path').style.display = stash ? '' : 'none';
  $('ctx-stash-path').textContent = dir ? 'Stash this folder' : 'Stash this file';
  $('ctx-stash-path').onclick = () => { hideFileCtxMenu(); doStashPath(rel, dir); };
  const menu = $('file-ctx-menu');
  menu.style.display = 'block';
  const vw = window.innerWidth, vh = window.innerHeight;
  menu.style.left = (x + 190 > vw ? vw - 194 : x) + 'px';
  menu.style.top  = (y + 110 > vh ? vh - 114 : y) + 'px';
}
async function doStashPath(rel, isDir) {
  if (!state.repoPath) return;
  const res = await window.gitApp.stashPush(state.repoPath, `${rel}${isDir ? '/' : ''}`, true, [rel]);
  if (!res.success) { alert(`Stash failed: ${res.error}`); return; }
  showToast(`Stashed ${rel}`);
  await refreshStashes();
  await loadRepo(state.repoPath);
}
function hideFileCtxMenu() {
  const m = $('file-ctx-menu');
  if (m) m.style.display = 'none';
}

function hideCommitCtxMenu() {
  const m = $('commit-ctx-menu');
  if (m) m.style.display = 'none';
}

let _squashShas = [];
async function showSquashModal() {
  const shas = [...(state.multiSel || [])];
  if (shas.length < 2) return;
  _squashShas = shas;
  // Oldest first (commits list is newest-first).
  const order = state.commits.map(c => c.sha);
  const sorted = shas.sort((a, b) => order.indexOf(b) - order.indexOf(a));
  $('squash-title').textContent = `Squash ${shas.length} commits`;
  const ta = $('squash-message');
  ta.value = 'Loading messages…';
  $('squash-modal').style.display = 'flex';
  const msgs = [];
  for (const sha of sorted) {
    const r = await window.gitApp.commitMessage(state.repoPath, sha);
    if (r.success) msgs.push(r.message);
  }
  ta.value = msgs.join('\n\n');
  ta.focus();
  ta.setSelectionRange(0, 0);
}
function hideSquashModal() {
  const m = $('squash-modal');
  if (m) m.style.display = 'none';
}

async function doSquash() {
  const message = $('squash-message').value.trim();
  if (!message) return alert('Please enter a commit message.');
  const btn = $('squash-confirm');
  btn.disabled = true;
  const res = await window.gitApp.squash(state.repoPath, _squashShas, message);
  btn.disabled = false;
  if (!res.success) return alert(`Squash failed: ${res.error}`);
  hideSquashModal();
  state.multiSel = [];
  state.selectedSha = null;
  showToast(`Squashed ${_squashShas.length} commits`);
  await loadRepo(state.repoPath);
}

// ─── Conflicts: operation in progress (rebase / merge / cherry-pick) ──────────
// Whatever git has stopped half-way is shown as a banner under the toolbar, with
// Continue / Skip / Abort. The conflicted files themselves are listed (with
// one-click resolutions) at the top of the Uncommitted changes panel.
let _opSig = '';
async function refreshOpState() {
  if (!state.repoPath) return;
  const repo = state.repoPath;
  const r = await window.gitApp.opState(repo);
  if (repo !== state.repoPath) return;
  const op = r.success && r.op ? r : null;
  const sig = JSON.stringify(op);
  state.op = op;
  if (sig === _opSig) return;
  _opSig = sig;
  renderOpBanner();
  if (state.selectedSha === '__WIP__') renderWipDetail();
}

const OP_NAMES = { rebase: 'rebase', merge: 'merge', 'cherry-pick': 'cherry-pick', revert: 'revert' };
function renderOpBanner() {
  const el = $('op-banner');
  const op = state.op;
  if (!el) return;
  if (!op) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  const title = op.op === 'rebase' ? html`Rebasing <b>${op.branch}</b> onto <b>${op.onto}</b>`
    : op.op === 'merge' ? html`Merging <b>${op.theirLabel}</b> into <b>${op.ourLabel}</b>`
    : op.op === 'cherry-pick' ? html`Cherry-picking <b>${op.theirLabel}</b> onto <b>${op.ourLabel}</b>`
    : html`Reverting a commit on <b>${op.ourLabel}</b>`;
  const step = op.total ? ` · step ${op.step} of ${op.total}` : '';
  const left = op.conflicts > 0 ? `${op.conflicts} file${op.conflicts === 1 ? '' : 's'} need${op.conflicts === 1 ? 's' : ''} resolving` : 'all conflicts resolved';
  const goLabel = op.op === 'merge' ? 'Complete merge' : 'Continue';
  render('op-banner', html`
    <div class="op-inner">
      <span class="op-ico">⚠</span>
      <span class="op-text">${title}${step} · ${left}</span>
      <span class="op-actions">
        <button class="op-btn primary" data-op="continue"${op.conflicts > 0 ? raw(' disabled title="Resolve every conflicted file first"') : ''}>${goLabel}</button>
        ${op.canSkip ? html`<button class="op-btn" data-op="skip" title="Leave this commit's changes out">Skip commit</button>` : ''}
        <button class="op-btn danger" data-op="abort" title="Stop and put everything back how it was">Abort</button>
        ${op.op === 'rebase' && op.ontoIsRef ? html`<button class="op-link" data-op="abort-merge" title="Cancel the rebase, then merge ${op.onto} into ${op.branch} (conflicts are resolved once, not per commit)">Abort and merge instead</button>` : ''}
      </span>
    </div>`);
}

function selectWipRow() {
  if (state.commits && state.commits[0] && state.commits[0].isWip) selectCommit('__WIP__', 0);
}

// An operation stopped on conflicts: show the repo as it is now and point at the files.
async function conflictStopped(what) {
  await loadRepo(state.repoPath);
  await refreshOpState();
  showToast(`${what} stopped on conflicts. Resolve them in Uncommitted changes.`);
  selectWipRow();
}

async function doOpAction(action) {
  const op = state.op;
  if (!state.repoPath || !op) return;
  const name = OP_NAMES[op.op] || 'operation';
  if (action === 'abort' && !confirm(`Abort the ${name}?\n\nEverything goes back to how it was before it started.`)) return;
  if (action === 'skip' && !confirm("Skip this commit?\n\nIts changes are left out of the result.")) return;
  const overlay = showLoading(action === 'abort' ? `Aborting the ${name}…` : action === 'skip' ? 'Skipping…' : 'Continuing…');
  const res = await window.gitApp.opAction(state.repoPath, action);
  overlay.remove();
  if (!res.success) { alert(res.error); await refreshOpState(); return; }
  resetDetailPanel();
  await loadRepo(state.repoPath);
  await refreshOpState();
  if (!res.done && res.moreConflicts) { showToast('The next commit has conflicts too.'); selectWipRow(); return; }
  const cap = name[0].toUpperCase() + name.slice(1);
  showToast(action === 'abort' ? `${cap} aborted` : `${cap} complete`);
}

async function doAbortAndMerge() {
  const op = state.op;
  if (!state.repoPath || !op || op.op !== 'rebase' || !op.ontoIsRef) return;
  if (!confirm(`Abort the rebase and merge "${op.onto}" into "${op.branch}" instead?\n\nA merge resolves each conflict once, where a rebase can ask again for every commit.`)) return;
  const overlay = showLoading('Aborting the rebase…');
  const ab = await window.gitApp.opAction(state.repoPath, 'abort');
  if (!ab.success) { overlay.remove(); alert(ab.error); return; }
  overlay.remove();
  const o2 = showLoading(`Merging ${op.onto}…`);
  const res = await window.gitApp.merge(state.repoPath, op.onto);
  o2.remove();
  if (!res.success) {
    if (res.conflict) return conflictStopped('Merge');
    alert(`Merge failed: ${res.error}`);
    await loadRepo(state.repoPath);
    await refreshOpState();
    return;
  }
  resetDetailPanel();
  await loadRepo(state.repoPath);
  await refreshOpState();
  showToast(`Merged ${op.onto} into ${op.branch}`);
}

// One conflicted file: keep one side, open it in VS Code, or mark it resolved.
// Show the two versions of a conflicted file in the side-by-side diff viewer.
function viewConflict(file) {
  const op = state.op || {};
  state.fileDiff = { wip: true, conflict: true, file, staged: false, untracked: false, ourLabel: op.ourLabel, theirLabel: op.theirLabel };
  showFileDiff();
}

async function resolveConflictAction(act, file) {
  if (!state.repoPath || !file) return;
  const repo = state.repoPath;
  if (act === 'res-vscode') {
    const r = await window.gitApp.openFileInVscode(repo, file);
    if (!r.success) showToast(`Couldn't open VS Code: ${r.error}`);
    else showToast('Opened in VS Code. Fix the file, save it, then click Mark resolved.');
    return;
  }
  let res;
  if (act === 'res-mark') {
    res = await window.gitApp.resolveFile(repo, file, { action: 'mark' });
    if (!res.success && res.hasMarkers) {
      if (!confirm(`"${file}" still contains conflict markers (<<<<<<<  =======  >>>>>>>).\n\nMark it resolved anyway?`)) return;
      res = await window.gitApp.resolveFile(repo, file, { action: 'mark', force: true });
    }
  } else {
    res = await window.gitApp.resolveFile(repo, file, { action: 'take', side: act === 'res-ours' ? 'ours' : 'theirs' });
  }
  if (!res.success) alert(`Could not resolve ${file}: ${res.error}`);
  else if (state.fileDiff && state.fileDiff.conflict && state.fileDiff.file === file) closeFileDiff();
  await refreshStatus();
  await refreshOpState();
}

// ─── Select Commit ────────────────────────────────────────────────────────────
async function selectCommit(sha, idx) {
  state.selectedSha = sha;
  closeFileDiff();

  // Update row highlight
  applySelectionClasses();

  // Repaint to show selection dot
  paintGraph(state.graphData);

  // Show detail panel
  const commit = state.commits.find(c => c.sha === sha);
  if (!commit) return;

  detailPlaceholder.style.display = 'none';
  detailContent.style.display = 'block';
  $('stash-bar').hidden = !commit.isStash;
  $('stash-bar-menu').hidden = true;

  if (commit.isWip) {
    await renderWipDetail();
    return;
  }

  const initials = commit.authorName.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase();
  $('detail-avatar').textContent = initials;
  $('detail-subject').textContent = commit.subject;
  $('detail-body').textContent = '';
  // Load the full message; show only the part after the subject line.
  window.gitApp.commitMessage(state.repoPath, sha).then(r => {
    if (!r.success || state.selectedSha !== sha) return;
    const body = r.message.split('\n').slice(1).join('\n').replace(/^\s*\n/, '').trim();
    $('detail-body').textContent = body;
  });
  $('detail-author').textContent = commit.authorName + ' <' + commit.authorEmail + '>';
  $('detail-date').textContent = new Date(commit.timestamp * 1000).toLocaleString();
  $('detail-sha').textContent = commit.sha;
  $('detail-refs').innerHTML = buildRefBadges(commit.refs);
  // Only the current tip (HEAD) can be safely reworded (via amend, no rebase).
  render('detail-actions', commit.sha === state.head
    ? html`<button class="wd-bulk" data-act="edit-msg">Edit message</button>`
    : '');
  $('detail-diff').innerHTML = '<div style="color:var(--text-muted);font-family:var(--font);font-size:11px;">Loading diff…</div>';

  // Fetch diff
  const diff = await window.gitApp.commitDiff(state.repoPath, sha);
  if (diff.success && state.selectedSha === sha) {
    state.commitFiles = diff.files || [];
    renderDiff(diff.stat, state.commitFiles);
  }
}

// ─── Side-by-side file diff (commit view) ─────────────────────────────────────
const SBS_ROW_H = 18;          // keep in sync with .sr height in app.css
const SBS_MAX_FULL_ROWS = 8000; // above this, fall back to "changes only"
state.diffMode = 'full';

function openCommitFileDiff(idx) {
  const f = (state.commitFiles || [])[idx];
  if (!f || !state.selectedSha) return;
  state.fileDiff = { sha: state.selectedSha, file: f.path, oldFile: f.oldPath, idx };
  showFileDiff();
}

// While a diff is open the left-hand Repos/Branches panels are collapsed to give
// the diff room; their previous collapsed/expanded state is restored on exit.
const DIFF_COLLAPSE_PANELS = ['repos-panel', 'branches-panel'];

function collapseSidebarForDiff() {
  if (state.sidebarBeforeDiff) return; // already collapsed by an open diff (switching files)
  state.sidebarBeforeDiff = {};
  for (const id of DIFF_COLLAPSE_PANELS) {
    const el = $(id);
    if (!el) continue;
    state.sidebarBeforeDiff[id] = el.classList.contains('collapsed');
    el.classList.add('collapsed');
  }
}

function restoreSidebarAfterDiff() {
  const prev = state.sidebarBeforeDiff;
  if (!prev) return;
  state.sidebarBeforeDiff = null;
  for (const id of DIFF_COLLAPSE_PANELS) {
    const el = $(id);
    if (el) el.classList.toggle('collapsed', !!prev[id]);
  }
}

function closeFileDiff() {
  state.fileDiff = null;
  restoreSidebarAfterDiff();
  const v = $('diff-view');
  if (v) v.style.display = 'none';
  state.dvModel = null;
  document.querySelectorAll('.diff-stat-line.active, .wd-file.active').forEach(el => el.classList.remove('active'));
}

// Parse a unified diff into aligned left/right rows for side-by-side display.
function parseSideBySide(text) {
  const rows = [];
  let adds = 0, dels = 0, binary = false;
  let oldNo = 0, newNo = 0, inHunk = false;
  let delBuf = [], addBuf = [];

  const flush = () => {
    const n = Math.max(delBuf.length, addBuf.length);
    for (let i = 0; i < n; i++) {
      const l = delBuf[i], r = addBuf[i];
      const row = { t: 'chg', l: l || null, r: r || null, first: i === 0 };
      if (l && r) markIntraLine(row);
      rows.push(row);
    }
    delBuf = []; addBuf = [];
  };

  for (const line of text.split('\n')) {
    if (!inHunk && /^Binary files /.test(line)) { binary = true; continue; }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (h) {
      flush();
      oldNo = +h[1]; newNo = +h[2];
      // A hunk starting at line 1 needs no separator row.
      if (inHunk || oldNo > 1 || newNo > 1) rows.push({ t: 'hunk', text: line });
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    const c = line[0];
    if (c === '-') { delBuf.push({ n: oldNo++, s: line.slice(1) }); dels++; }
    else if (c === '+') { addBuf.push({ n: newNo++, s: line.slice(1) }); adds++; }
    else if (c === ' ') {
      flush();
      rows.push({ t: 'ctx', l: { n: oldNo++, s: line.slice(1) }, r: { n: newNo++, s: line.slice(1) } });
    }
    // '\ No newline at end of file' and blank trailer lines are ignored.
  }
  flush();
  return { rows, adds, dels, binary };
}

// Highlight the differing middle of a paired removed/added line.
function markIntraLine(row) {
  const a = row.l.s, b = row.r.s;
  let p = 0;
  const max = Math.min(a.length, b.length);
  while (p < max && a[p] === b[p]) p++;
  let s = 0;
  while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const longest = Math.max(a.length, b.length) || 1;
  if ((p + s) / longest < 0.3) return; // mostly different: whole-line colour is enough
  row.l.hl = [p, a.length - s];
  row.r.hl = [p, b.length - s];
}

function sbsText(side) {
  if (!side.hl || side.hl[0] >= side.hl[1]) return escHtml(side.s);
  const [a, b] = side.hl;
  return escHtml(side.s.slice(0, a)) + '<mark>' + escHtml(side.s.slice(a, b)) + '</mark>' + escHtml(side.s.slice(b));
}

function renderSideBySide(model) {
  const left = [], right = [];
  const cell = (cls, n, body) =>
    `<div class="sr ${cls}"><span class="sn">${n == null ? '' : n}</span><span class="st">${body}</span></div>`;
  const changes = [];
  model.rows.forEach((row, i) => {
    if (row.t === 'hunk') {
      const t = escHtml(row.text);
      left.push(cell('sr-hunk', '', t));
      right.push(cell('sr-hunk', '', t));
    } else if (row.t === 'ctx') {
      left.push(cell('', row.l.n, escHtml(row.l.s)));
      right.push(cell('', row.r.n, escHtml(row.r.s)));
    } else {
      if (row.first) changes.push(i);
      left.push(row.l ? cell('sr-del', row.l.n, sbsText(row.l)) : cell('sr-empty', '', ''));
      right.push(row.r ? cell('sr-add', row.r.n, sbsText(row.r)) : cell('sr-empty', '', ''));
    }
  });
  state.dvChanges = changes;
  state.dvPos = -1;
  return `<div class="sbs-pane"><div class="sbs-lines">${left.join('')}</div></div>` +
         `<div class="sbs-pane"><div class="sbs-lines">${right.join('')}</div></div>`;
}

// ── Mini map ──────────────────────────────────────────────────────────────────
// A narrow canvas showing the whole file at a glance: removed lines (left half,
// red) and added lines (right half, green), with the visible area outlined.
// Click or drag on it to scroll.
function drawMinimap() {
  const map = $('dv-map'), cv = $('dv-map-canvas');
  const model = state.dvModel;
  if (!map || !cv || !model) return;
  const W = map.clientWidth, H = map.clientHeight;
  if (!W || !H) return;
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const rows = model.rows, n = rows.length;
  const rowH = H / n;
  const h = Math.max(1.5, rowH); // keep single changed lines visible
  const half = Math.floor((W - 6) / 2);
  for (let i = 0; i < n; i++) {
    const r = rows[i];
    const y = i * rowH;
    if (r.t === 'ctx') {
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      ctx.fillRect(3, y, W - 6, Math.max(1, rowH - 0.2));
    } else if (r.t === 'hunk') {
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      ctx.fillRect(3, y, W - 6, Math.max(1, Math.min(h, 2)));
    } else {
      if (r.l) { ctx.fillStyle = '#f92672'; ctx.fillRect(3, y, half, h); }
      if (r.r) { ctx.fillStyle = '#a6e22e'; ctx.fillRect(3 + half, y, half, h); }
    }
  }
  updateMinimapView();
}

function updateMinimapView() {
  const map = $('dv-map'), box = $('dv-map-view');
  const pane = document.querySelector('#dv-body .sbs-pane');
  if (!map || !box || !pane || !pane.scrollHeight) return;
  const H = map.clientHeight;
  const ratio = pane.clientHeight / pane.scrollHeight;
  const hPx = Math.max(8, Math.min(H, ratio * H));
  box.style.height = hPx + 'px';
  box.style.top = Math.min(H - hPx, (pane.scrollTop / pane.scrollHeight) * H) + 'px';
  box.style.display = ratio >= 1 ? 'none' : ''; // whole file fits: nothing to scroll
}

function minimapScrollTo(clientY) {
  const map = $('dv-map');
  const pane = document.querySelector('#dv-body .sbs-pane');
  if (!map || !pane) return;
  const y = clientY - map.getBoundingClientRect().top;
  const target = (y / map.clientHeight) * pane.scrollHeight - pane.clientHeight / 2;
  pane.scrollTop = Math.max(0, target);
}

function initMinimap() {
  const map = $('dv-map');
  map.addEventListener('mousedown', e => {
    e.preventDefault();
    minimapScrollTo(e.clientY);
    const move = ev => minimapScrollTo(ev.clientY);
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
  // Redraw when the diff area resizes (sidebar collapse/expand, window resize).
  if (window.ResizeObserver) new ResizeObserver(() => { if (state.dvModel) drawMinimap(); }).observe(map);
}

// ── Word wrap ─────────────────────────────────────────────────────────────────
function diffWrapOn() {
  try { return localStorage.getItem('diffWrap') === '1'; } catch (e) { return false; }
}
// With wrapping, a long line gets taller on one side only; give each left/right
// pair the same height so the two panes stay aligned (and scroll together).
function syncWrapHeights() {
  const panes = document.querySelectorAll('#dv-body .sbs-pane');
  if (panes.length !== 2) return;
  const L = panes[0].querySelectorAll('.sr'), R = panes[1].querySelectorAll('.sr');
  L.forEach(r => { r.style.height = ''; }); R.forEach(r => { r.style.height = ''; });
  if (!diffWrapOn()) return;
  const hs = [];
  for (let i = 0; i < L.length; i++) hs.push(Math.max(L[i].offsetHeight, R[i] ? R[i].offsetHeight : 0));
  for (let i = 0; i < L.length; i++) { L[i].style.height = hs[i] + 'px'; if (R[i]) R[i].style.height = hs[i] + 'px'; }
}
function applyDiffWrap() {
  const on = diffWrapOn();
  $('dv-body').classList.toggle('wrap', on);
  const b = $('dv-wrap');
  b.textContent = on ? 'Wrap: on' : 'Wrap: off';
  b.classList.toggle('active', on);
  syncWrapHeights();
  updateMinimapView();
}

function stepDiffChange(dir) {
  const list = state.dvChanges || [];
  if (!list.length) return;
  let pos = (state.dvPos == null ? -1 : state.dvPos) + dir;
  pos = Math.max(0, Math.min(list.length - 1, pos));
  state.dvPos = pos;
  const pane = document.querySelector('#dv-body .sbs-pane');
  const rowEl = pane && pane.querySelectorAll('.sr')[list[pos]]; // row heights vary when wrapping
  if (pane) pane.scrollTop = Math.max(0, (rowEl ? rowEl.offsetTop : list[pos] * SBS_ROW_H) - 60);
}

async function showFileDiff() {
  const v = state.fileDiff;
  if (!v) return;
  const view = $('diff-view');
  collapseSidebarForDiff();
  view.style.display = 'flex';
  $('dv-title').textContent = v.conflict
    ? `${v.file}   ·   conflict: left = ${v.ourLabel || 'current'}, right = ${v.theirLabel || 'incoming'}`
    : v.oldFile && v.oldFile !== v.file ? `${v.oldFile}  →  ${v.file}` : v.file;
  $('dv-stats').innerHTML = '';
  $('dv-mode').textContent = state.diffMode === 'full' ? 'Changes only' : 'Full file';
  applyDiffWrap();
  $('dv-discard').style.display = v.wip && !v.conflict ? '' : 'none';
  $('dv-body').innerHTML = '<div class="dv-msg">Loading diff…</div>';
  $('dv-map').style.display = 'none';
  state.dvModel = null;
  document.querySelectorAll('.diff-stat-line').forEach(el => {
    el.classList.toggle('active', !v.wip && el.dataset.idx === String(v.idx));
  });
  document.querySelectorAll('.wd-file').forEach(el => {
    el.classList.toggle('active', !!v.wip && el.dataset.path === v.file &&
      (el.dataset.staged === 'true') === !!v.staged);
  });

  // Commit files and working-directory files load through different handlers.
  const fetchDiff = ctx => v.conflict
    ? window.gitApp.conflictDiff(state.repoPath, v.file, ctx)
    : v.wip
    ? window.gitApp.fileDiff(state.repoPath, v.file, v.staged, v.untracked, ctx)
    : window.gitApp.commitFileDiff(state.repoPath, v.sha, v.file, v.oldFile, ctx);

  let mode = state.diffMode;
  let res = await fetchDiff(mode);
  if (state.fileDiff !== v) return; // user moved on
  if (!res.success) {
    $('dv-body').innerHTML = `<div class="dv-msg">Could not load diff: ${escHtml(res.error)}</div>`;
    return;
  }
  let model = parseSideBySide(res.diff);
  let note = '';
  if (mode === 'full' && model.rows.length > SBS_MAX_FULL_ROWS) {
    res = await fetchDiff('hunks');
    if (state.fileDiff !== v) return;
    if (res.success) { model = parseSideBySide(res.diff); note = ' (large file: changes only)'; }
  }
  $('dv-stats').innerHTML = `<span class="add">+${model.adds}</span><span class="del">−${model.dels}</span>${escHtml(note)}`;
  if (model.binary) {
    $('dv-body').innerHTML = '<div class="dv-msg">Binary file — no textual diff to show.</div>';
    return;
  }
  if (!model.rows.length) {
    $('dv-body').innerHTML = '<div class="dv-msg">No textual changes in this file.</div>';
    return;
  }
  $('dv-body').innerHTML = renderSideBySide(model);
  // Keep the vertical scroll of the two panes in lockstep (and the mini map's
  // viewport box in step with them).
  const panes = $('dv-body').querySelectorAll('.sbs-pane');
  panes.forEach((pane, i) => pane.addEventListener('scroll', () => {
    const other = panes[1 - i];
    if (other.scrollTop !== pane.scrollTop) other.scrollTop = pane.scrollTop;
    if (i === 0) updateMinimapView();
  }));
  state.dvModel = model;
  $('dv-map').style.display = '';
  applyDiffWrap();
  drawMinimap();
  stepDiffChange(1); // jump to the first change
}

// ─── Working Directory (WIP) — staging & commit ───────────────────────────────
function statusLabel(ch, untracked) {
  if (untracked) return { ch: 'U', cls: 'new' };
  switch (ch) {
    case 'A': return { ch: 'A', cls: 'new' };
    case 'D': return { ch: 'D', cls: 'del' };
    case 'R': return { ch: 'R', cls: 'mod' };
    default:  return { ch: (ch || 'M').trim() || 'M', cls: 'mod' };
  }
}

// Inline height style for the commit/reword message boxes (user-resized height).
function msgBoxStyle() {
  if (state.msgBoxH == null) {
    const saved = parseInt(localStorage.getItem('msgBoxH') || '', 10);
    state.msgBoxH = saved > 20 ? saved : 0;
  }
  return state.msgBoxH ? raw(` style="height:${state.msgBoxH}px"`) : '';
}

async function renderWipDetail() {
  $('detail-avatar').textContent = '✎';
  $('detail-subject').textContent = 'Uncommitted changes';
  $('detail-body').textContent = '';
  $('detail-date').textContent = '';
  $('detail-sha').textContent = '';
  $('detail-refs').innerHTML = '';

  const res = await window.gitApp.status(state.repoPath);
  const files = res.success ? res.files : [];
  const conflicted = files.filter(f => f.conflicted);
  const staged = files.filter(f => f.staged && !f.conflicted);
  const unstaged = files.filter(f => f.unstaged && !f.conflicted);
  $('detail-author').textContent = conflicted.length ? `${conflicted.length} in conflict · ${staged.length} staged · ${unstaged.length} unstaged` : `${staged.length} staged · ${unstaged.length} unstaged`;
  const locked = conflicted.length > 0 || !!state.op; // no committing while a merge/rebase is unfinished
  const ourL = (state.op && state.op.ourLabel) || 'current branch';
  const theirL = (state.op && state.op.theirLabel) || 'incoming changes';
  const kindText = f => ({ UU: 'both modified', AA: 'both added', DD: 'both deleted', AU: `added on ${ourL}`, UA: `added on ${theirL}`, DU: `deleted on ${ourL}`, UD: `deleted on ${theirL}` }[f.index + f.working_dir] || 'conflict');
  // Does this side still have the file? (If not, keeping that side deletes it.)
  const sideHas = (xy, side) => ({ UU: 1, AA: 1, AU: side === 'ours', UA: side === 'theirs', DU: side === 'theirs', UD: side === 'ours' }[xy]) ? true : false;
  const keepBtn = (f, side, label, act) => html`<button class="wd-bulk" data-act="${act}" data-path="${f.path}" title="${sideHas(f.index + f.working_dir, side) ? 'Use the version from ' : 'Delete the file, as '}${label}">${sideHas(f.index + f.working_dir, side) ? 'Keep ' : 'Delete · '}${label}</button>`;
  const conflictRow = f => html`
    <div class="wd-conflict" data-path="${f.path}">
      <div class="wc-top"><span class="wd-status wd-del" title="In conflict">!</span><span class="wd-path" title="${f.path}">${f.path}</span></div>
      <div class="wc-kind">${kindText(f)}</div>
      <div class="wc-actions">
        <button class="wd-bulk" data-act="res-view" data-path="${f.path}" title="See both versions side by side: ${ourL} on the left, ${theirL} on the right">View conflict</button>
        ${keepBtn(f, 'ours', ourL, 'res-ours')}
        ${keepBtn(f, 'theirs', theirL, 'res-theirs')}
        <button class="wd-bulk" data-act="res-vscode" data-path="${f.path}" title="Open this file in VS Code to combine both versions">Open in VS Code</button>
        <button class="wd-bulk" data-act="res-mark" data-path="${f.path}" title="I fixed the file myself: stage it as resolved">Mark resolved</button>
      </div>
    </div>`;

  // Keep the file whose diff is open highlighted across re-renders of the list.
  const isViewed = (f, kind) => {
    const v = state.fileDiff;
    return !!(v && v.wip && v.file === f.path && v.staged === (kind === 'staged'));
  };
  const mode = fileViewMode('list');
  const fileRow = (f, kind, name) => {
    const label = statusLabel(kind === 'staged' ? f.index : f.working_dir, f.untracked && kind !== 'staged');
    const act = kind === 'staged' ? 'unstage' : 'stage';
    return html`
      <div class="wd-file${isViewed(f, kind) ? ' active' : ''}" data-path="${f.path}" data-staged="${kind === 'staged' ? 'true' : 'false'}" data-untracked="${f.untracked ? 'true' : 'false'}">
        <span class="wd-status wd-${label.cls}">${label.ch}</span>
        <span class="wd-path${name ? ' in-tree' : ''}" title="${f.path}">${name || f.path}</span>
        <button class="wd-act" data-act="${act}" data-path="${f.path}" title="${act}">
          ${act === 'stage' ? '+' : '−'}
        </button>
      </div>`;
  };

  // List mode: flat rows with the full path. Tree mode: folders, file names only.
  const fileRows = (list, kind) => mode === 'tree'
    ? html`<div class="wd-tree">${fileTreeHtml(list, kind === 'staged' ? 's' : 'u', (f, name) => fileRow(f, kind, name))}</div>`
    : list.map(f => fileRow(f, kind));

  render('detail-diff', html`
    <div class="wd${locked ? ' wd-locked' : ''}">
      ${conflicted.length ? html`
      <div class="wd-section wd-conflicts">
        <div class="wd-head"><span>Conflicts (${conflicted.length})</span></div>
        <p class="wd-conflict-hint">Keep one side, or open the file in VS Code to combine them by hand and then click Mark resolved.</p>
        ${conflicted.map(conflictRow)}
      </div>` : ''}
      <div class="wd-section">
        <div class="wd-head">
          <span>Changes (${unstaged.length})</span>
          <span class="wd-head-actions">
            <button class="wd-bulk" data-act="stash" title="Stash changes (and apply, pop or drop existing stashes)">Stash<span class="stash-count"${(state.stashes || []).length ? '' : raw(' style="display:none;"')}>${(state.stashes || []).length}</span></button>
            ${unstaged.length ? html`<button class="wd-bulk" data-act="stage-all">Stage all</button>` : ''}
            ${fileViewToggle(mode)}
          </span>
        </div>
        ${unstaged.length ? fileRows(unstaged, 'unstaged') : html`<div class="wd-empty">No changes</div>`}
      </div>
      <div class="wd-section">
        <div class="wd-head">
          <span>Staged (${staged.length})</span>
          <span class="wd-head-actions">
            ${staged.length ? html`<button class="wd-bulk" data-act="unstage-all">Unstage all</button>` : ''}
            ${fileViewToggle(mode)}
          </span>
        </div>
        ${staged.length ? fileRows(staged, 'staged') : html`<div class="wd-empty">Nothing staged</div>`}
      </div>
      ${locked ? html`<div class="wd-note">${state.op ? (conflicted.length ? 'Resolve the conflicted files above, then use Continue in the bar at the top.' : 'All conflicts are resolved. Use Continue in the bar at the top to finish.') : 'Resolve the conflicted files above, then stage and commit as usual.'}</div>` : ''}
      <div class="wd-commit">
        <div class="wd-commit-head">
          <span>Commit message</span>
          <button class="wd-bulk" data-act="suggest" ${staged.length ? '' : raw('disabled')} title="${staged.length ? 'Generate a message from the staged changes' : 'Stage some files first: the message is written from the staged changes'}">✨ Generate</button>
        </div>
        <div class="msg-box"><textarea id="commit-msg-input" placeholder="Commit message" rows="6"${msgBoxStyle()}>${state.commitMsg || ''}</textarea><div class="msg-resizer" title="Drag to resize"></div></div>
        <div class="commit-split-btn${staged.length ? '' : ' disabled'}">
          <button class="primary-btn commit-main-btn" data-act="commit" ${staged.length ? '' : raw('disabled')}>
            Commit ${staged.length} file${staged.length === 1 ? '' : 's'}
          </button>
          <button class="primary-btn commit-toggle-btn" data-act="commit-menu" ${staged.length ? '' : raw('disabled')} aria-label="More commit options">
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M2 3.5l3 3 3-3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="commit-dropdown" id="commit-dropdown" hidden>
            <button class="commit-dropdown-item" data-act="amend">Amend previous commit</button>
          </div>
        </div>
      </div>
    </div>
  `);
}

// Re-fetch status and refresh the WIP detail + toolbar chips (no graph change).
async function refreshStatus() {
  const res = await window.gitApp.status(state.repoPath);
  if (res.success) {
    state.status = res.counts;
    }
  await renderWipDetail();
}

async function handleWipAction(act, path) {
  if (!state.repoPath) return;
  if (act === 'stash') return showStashModal();
  if (act === 'res-view') return viewConflict(path);
  if (act === 'res-ours' || act === 'res-theirs' || act === 'res-mark' || act === 'res-vscode') return resolveConflictAction(act, path);
  if (act === 'toggle-file-view') return switchFileView(path); // `path` carries the current mode
  if (act === 'commit') return doCommit();
  if (act === 'amend')  return doAmend();
  if (act === 'suggest') return generateCommitMessage();
  if (act === 'commit-menu') {
    const dd = $('commit-dropdown');
    if (dd) dd.hidden = !dd.hidden;
    return;
  }
  if (act === 'stage' || act === 'unstage' || act === 'stage-all' || act === 'unstage-all') closeFileDiff(); // file moves between lists
  if (act === 'stage')        await window.gitApp.stage(state.repoPath, [path]);
  else if (act === 'unstage') await window.gitApp.unstage(state.repoPath, [path]);
  else if (act === 'stage-all')   await window.gitApp.stageAll(state.repoPath);
  else if (act === 'unstage-all') await window.gitApp.unstageAll(state.repoPath);
  await refreshStatus();
}

// Fill a message box with a heuristic message. Without `sha`, generates from
// the staged diff (new commit); with `sha`, from that commit's own diff.
async function generateCommitMessage(sha, inputId = 'commit-msg-input') {
  if (!state.repoPath) return;
  // Show a spinner on the button that was clicked while git/analysis runs.
  const btn = document.querySelector(sha ? '[data-act="reword-suggest"]' : '[data-act="suggest"]');
  if (btn && btn.disabled) return; // already running
  const original = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="btn-spinner"></span> Generating…';
  }
  try {
    const res = await window.gitApp.suggestCommit(state.repoPath, sha || undefined);
    if (!res.success) return showToast(`Couldn't generate a message: ${res.error}`);
    if (res.nothingStaged) return showToast('Stage some files first');
    if (!res.message) return showToast('No changes to describe');
    const input = $(inputId);
    if (input) input.value = res.message;
    if (!sha) state.commitMsg = res.message; // track only for the new-commit box
  } finally {
    // The panel may have re-rendered meanwhile; only restore a button still on screen.
    if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = original; }
  }
}

async function doCommit() {
  const msg = (state.commitMsg || '').trim();
  if (!msg) return alert('Please enter a commit message.');
  const res = await window.gitApp.commit(state.repoPath, msg);
  if (!res.success) return alert(`Commit failed: ${res.error}`);
  state.commitMsg = '';
  state.selectedSha = null;
  // New commit → reload the whole graph, and reset the detail panel.
  await loadRepo(state.repoPath);
  detailContent.style.display = 'none';
  detailPlaceholder.style.display = 'flex';
  showToast('Committed');
}

async function doAmend() {
  const msg = (state.commitMsg || '').trim();
  const res = await window.gitApp.commitAmend(state.repoPath, msg || null);
  if (!res.success) return alert(`Amend failed: ${res.error}`);
  state.commitMsg = '';
  state.selectedSha = null;
  await loadRepo(state.repoPath);
  detailContent.style.display = 'none';
  detailPlaceholder.style.display = 'flex';
  showToast('Amended previous commit');
}

// ─── Reword (edit) the latest commit's message ────────────────────────────────
function handleRewordAction(act) {
  if (act === 'edit-msg')        return openRewordEditor();
  if (act === 'reword-cancel')   return closeRewordEditor();
  if (act === 'reword-save')     return doReword();
  if (act === 'reword-suggest')  return generateCommitMessage(state.selectedSha, 'reword-input');
}

async function openRewordEditor() {
  const res = await window.gitApp.commitMessage(state.repoPath, state.selectedSha);
  const current = res.success ? res.message : '';
  render('detail-actions', html`
    <div class="reword">
      <div class="wd-commit-head">
        <span>Edit message</span>
        <button class="wd-bulk" data-act="reword-suggest" title="Generate a message from this commit's changes">✨ Generate</button>
      </div>
      <div class="msg-box"><textarea id="reword-input" rows="8"${msgBoxStyle()}>${current}</textarea><div class="msg-resizer" title="Drag to resize"></div></div>
      <div class="reword-btns">
        <button class="secondary-btn" data-act="reword-cancel">Cancel</button>
        <button class="primary-btn" data-act="reword-save">Save</button>
      </div>
    </div>
  `);
  const ta = $('reword-input');
  if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
}

function closeRewordEditor() {
  render('detail-actions', html`<button class="wd-bulk" data-act="edit-msg">Edit message</button>`);
}

async function doReword() {
  const ta = $('reword-input');
  const msg = ta ? ta.value.trim() : '';
  if (!msg) return alert('Commit message cannot be empty.');
  if ((state.status && state.status.staged) > 0) {
    return alert('You have staged changes.\n\nUnstage them first, or they would be folded into this commit when the message is amended.');
  }
  const res = await window.gitApp.commitAmend(state.repoPath, msg);
  if (!res.success) return alert(`Edit message failed: ${res.error}`);
  state.selectedSha = null;
  await loadRepo(state.repoPath); // HEAD sha changed → reload graph
  detailContent.style.display = 'none';
  detailPlaceholder.style.display = 'flex';
  showToast('Commit message updated');
}

// Discard all changes to the currently-viewed file (destructive → confirm).
async function discardViewedFile() {
  const v = state.fileDiff;
  if (!v || !v.wip) return;
  const ok = confirm(`Discard all changes to ${v.file}?\n\nThis cannot be undone.`);
  if (!ok) return;
  const res = await window.gitApp.discard(state.repoPath, v.file, v.untracked);
  if (!res.success) return alert(`Discard failed: ${res.error}`);
  closeFileDiff();
  showToast('Discarded changes');
  await refreshWorkingState(); // change count dropped → update graph WIP node too
}

// ─── File list: list view / tree view ─────────────────────────────────────────
// One preference ("fileView") shared by a commit's files and the uncommitted
// changes. Until the user picks one, each view keeps its original look
// (commit files: tree, uncommitted changes: list).
function fileViewMode(legacyDefault) {
  try {
    const v = localStorage.getItem('fileView');
    if (v === 'list' || v === 'tree') return v;
  } catch (e) { /* storage unavailable */ }
  return legacyDefault;
}
const ICON_VIEW_LIST = `<svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M2 3.5h10M2 7h10M2 10.5h10" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`;
const ICON_VIEW_TREE = `<svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M2 3h6M4.5 6h6M4.5 9h6M7 12h5M2.5 3.5v5.5M2.5 6h2M2.5 9h2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>`;
// The button shows the view you would switch TO. Its data-path carries the
// current mode so the click handler knows which way to flip.
function fileViewToggle(mode) {
  const next = mode === 'tree' ? 'list' : 'tree';
  return html`<button class="wd-bulk view-toggle" data-act="toggle-file-view" data-path="${mode}" title="Switch to ${next} view" aria-label="Switch to ${next} view">${raw(next === 'list' ? ICON_VIEW_LIST : ICON_VIEW_TREE)}</button>`;
}
async function switchFileView(currentMode) {
  try { localStorage.setItem('fileView', currentMode === 'tree' ? 'list' : 'tree'); } catch (e) { /* ignore */ }
  if (state.selectedSha === '__WIP__') await renderWipDetail();
  else if (state.lastDiff) renderDiff(state.lastDiff.stat, state.lastDiff.fileInfo);
}

// Folders the user has collapsed in a file tree (kept across redraws; the
// uncommitted-changes list redraws every couple of seconds).
const closedDirs = new Set();

// Render items ({path, ...}) as a folder tree. `scope` namespaces the collapsed
// state; leaf(item, displayName) renders one file. Folders come first, and chains
// of single-child folders are shown as one "a/b/c" row.
function fileTreeHtml(items, scope, leaf) {
  const makeNode = () => ({ children: {}, item: null });
  const root = makeNode();
  for (const it of items) {
    let node = root;
    const parts = it.path.replace(/\\/g, '/').split('/');
    parts.forEach((part, i) => {
      if (!node.children[part]) node.children[part] = makeNode();
      node = node.children[part];
      if (i === parts.length - 1) node.item = it;
    });
  }
  const draw = (node, prefix) => {
    const keys = Object.keys(node.children).sort((a, b) => {
      const af = !!node.children[a].item, bf = !!node.children[b].item;
      if (af !== bf) return af ? 1 : -1; // folders first
      return a.localeCompare(b);
    });
    return keys.map(key => {
      let child = node.children[key], name = key;
      // Merge "a/b/c" chains of folders that contain only one folder; stop at a file.
      for (;;) {
        const ks = Object.keys(child.children);
        if (child.item || ks.length !== 1 || child.children[ks[0]].item) break;
        name += '/' + ks[0];
        child = child.children[ks[0]];
      }
      const path = prefix ? `${prefix}/${name}` : name;
      if (child.item) return leaf(child.item, name);
      const dirKey = `${scope}:${path}`;
      return html`
        <details class="diff-folder" data-key="${dirKey}"${closedDirs.has(dirKey) ? '' : raw(' open')}>
          <summary class="diff-folder-label" data-dir="${path}">${raw(ICON_FOLDER)}${name}</summary>
          <div class="diff-tree-children">${draw(child, path)}</div>
        </details>`;
    });
  };
  return draw(root, '');
}

function renderDiff(stat, fileInfo = []) {
  const lines = stat.trim().split('\n');
  const el = $('detail-diff');

  // Collect file entries and summary line
  const files = [];
  let summary = '';
  lines.forEach(line => {
    if (line.match(/^\s*\d+ file/)) {
      summary = line.trim();
    } else if (line.includes('|')) {
      const pipeIdx = line.lastIndexOf('|');
      const filePart = line.slice(0, pipeIdx).trim();
      const addDel = line.slice(pipeIdx + 1);
      const adds = (addDel.match(/\+/g) || []).length;
      const dels = (addDel.match(/-/g) || []).length;
      // fileInfo (from --numstat) lists files in the same order as --stat and
      // has exact paths; --stat truncates long names and rewrites renames.
      const idx = files.length;
      const info = fileInfo[idx];
      files.push({ path: info ? info.path : filePart, adds, dels, idx: info ? idx : null });
    }
  });

  if (!files.length) {
    el.innerHTML = '<div style="color:var(--text-muted);font-family:var(--font);font-size:11px;">No changes</div>';
    return;
  }

  state.lastDiff = { stat, fileInfo }; // so the list/tree toggle can redraw without refetching
  const mode = fileViewMode('tree');
  const bars = f => html`<span class="diff-stat-add">${'+'.repeat(f.adds)}</span><span class="diff-stat-del">${'-'.repeat(f.dels)}</span>`;
  const idxAttr = f => raw(` data-path="${escAttr(f.path)}"` + (f.idx != null ? ` data-idx="${f.idx}" title="Click to view side-by-side diff"` : ''));

  let body;
  if (mode === 'list') {
    // Flat list: file name first, its folder dimmed after it.
    body = html`<div class="diff-tree-children file-list">${files.map(f => {
      const norm = f.path.replace(/\\/g, '/');
      const cut = norm.lastIndexOf('/');
      const name = cut < 0 ? norm : norm.slice(cut + 1);
      const dir = cut < 0 ? '' : norm.slice(0, cut);
      return html`
        <div class="diff-stat-line"${idxAttr(f)}>
          <span class="diff-tree-file">${raw(ICON_FILE)}<span class="fl-name">${name}</span>${dir ? html`<span class="fl-dir" title="${dir}">${dir}</span>` : ''}</span>
          <span>${bars(f)}</span>
        </div>`;
    })}</div>`;
  } else {
    body = html`<div class="diff-tree-children">${fileTreeHtml(files, 'c', (f, name) => html`
      <div class="diff-stat-line"${idxAttr(f)}>
        <span class="diff-tree-file">${raw(ICON_FILE)}${name}</span>
        <span>${bars(f)}</span>
      </div>`)}</div>`;
  }

  render(el, html`
    <div class="diff-tree-head">
      <div class="diff-tree-summary">${summary}</div>
      ${fileViewToggle(mode)}
    </div>
    ${body}`);
  // Re-apply the highlight on the file whose diff is open (the list was just redrawn).
  const v = state.fileDiff;
  if (v && !v.wip && v.sha === state.selectedSha) {
    el.querySelectorAll('.diff-stat-line').forEach(l => l.classList.toggle('active', l.dataset.idx === String(v.idx)));
  }
}

// ─── Fetch ────────────────────────────────────────────────────────────────────
// Turn a git remote URL into the repo's web page on GitHub, GitLab or Bitbucket.
// Returns { name, url } or null for any other host (or no remote). Handles
// https://[user@]host/owner/repo(.git), git@host:owner/repo(.git) and ssh://git@host[:port]/owner/repo.
function hostWebLink(remoteUrl) {
  if (!remoteUrl) return null;
  const m = remoteUrl.trim().match(/^(?:[a-z+]+:\/\/)?(?:[^@\/]+@)?([^\/:]+)(?::\d*)?[:\/](.+?)(?:\.git)?\/?$/i);
  if (!m) return null;
  const host = m[1].toLowerCase();
  const name = host.includes('github') ? 'GitHub' : host.includes('gitlab') ? 'GitLab' : host.includes('bitbucket') ? 'Bitbucket' : null;
  return name ? { name, url: `https://${host}/${m[2]}` } : null;
}

// Show/hide the hosting-site entry (GitHub / GitLab / Bitbucket) in the Open With menu.
function updateRepoLinks() {
  const link = hostWebLink(state.remoteUrl);
  state.hostLink = link;
  const btn = $('open-with-host');
  btn.style.display = link ? '' : 'none';
  if (link) btn.textContent = link.name;
}

// Name the file-manager entry after the OS: Explorer (Windows), Finder (macOS), Files (Linux).
// Version label at the bottom of the sidebar. Hover shows the platform. Once a day it
// asks GitHub for the latest release; clicking the number re-checks right away, and
// clicking the status opens that release on GitHub.
const RELEASES_URL = 'https://github.com/morgdenn/gitdenn/releases';
const UPDATE_CHECK_MS = 24 * 3600 * 1000;

// Is version a newer than b? ("1.10.0" > "1.9.2"; a leading "v" is ignored.)
function isNewerVersion(a, b) {
  const n = v => String(v).replace(/^v/i, '').split('-')[0].split('.').map(x => parseInt(x, 10) || 0);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}

// Latest release tag, from the once-a-day cache or GitHub (`force` skips the cache).
// null if it can't be determined.
async function latestReleaseTag(force) {
  if (!force) {
    try {
      const c = JSON.parse(localStorage.getItem('updateCheck') || 'null');
      if (c && c.tag && Date.now() - c.at < UPDATE_CHECK_MS) return c.tag;
    } catch (e) { /* no cache */ }
  }
  const r = await window.gitApp.latestRelease();
  if (!r || !r.success || !r.tag) return null;
  try { localStorage.setItem('updateCheck', JSON.stringify({ at: Date.now(), tag: r.tag })); } catch (e) { /* ignore */ }
  return r.tag;
}

// Check for a newer release and show the result next to the version number: a spinner
// while it runs, then "latest", "update available (vX)" or "couldn't check". Clicking the
// status opens that release on GitHub (or retries after a failed check).
async function checkForUpdate(force) {
  const num = $('app-ver-num'), st = $('app-ver-status');
  const info = state.appInfo;
  if (!num || !st || !info || state.updateChecking) return;
  state.updateChecking = true;
  const os = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[info.platform] || info.platform;
  const base = `GitDenn ${info.version} · ${os} ${info.arch}
Electron ${info.electron}`;
  num.title = `${base}
Click to check for updates`;
  st.hidden = false;
  st.className = 'checking';
  st.innerHTML = '<span class="btn-spinner"></span>';
  st.title = 'Checking for updates…';
  state.updateStatus = 'checking';
  let tag = null;
  // On a manual check keep the spinner up for a moment, so it is clear a check happened.
  const minSpin = force ? new Promise(r => setTimeout(r, 700)) : null;
  try { tag = await latestReleaseTag(force); } catch (e) { /* offline */ }
  if (minSpin) await minSpin;
  state.updateChecking = false;
  st.className = '';
  if (!tag) {
    state.updateStatus = 'failed';
    st.textContent = "couldn't check";
    st.title = 'Could not reach GitHub. Click to try again';
  } else if (isNewerVersion(tag, info.version)) {
    state.updateStatus = 'update';
    state.updateTag = tag;
    st.textContent = `update available (${tag})`;
    st.className = 'has-update';
    st.title = `Version ${tag} is available. Click to open it on GitHub`;
  } else {
    state.updateStatus = 'latest';
    st.textContent = 'latest ✓';
    st.title = `You have the latest version. Click to open v${info.version} on GitHub`;
  }
}

async function initVersionLabel() {
  let info;
  try { info = await window.gitApp.appInfo(); } catch (e) { return; }
  if (!info || !info.version) return;
  state.appInfo = info;
  $('app-version').hidden = false;
  $('app-ver-num').textContent = `v${info.version}`;
  // The version number re-checks right away (skipping the once-a-day cache).
  $('app-ver-num').addEventListener('click', () => checkForUpdate(true));
  // The status opens the release it names; after a failed check it retries.
  $('app-ver-status').addEventListener('click', () => {
    const s = state.updateStatus;
    if (s === 'update') window.gitApp.openExternal(`${RELEASES_URL}/tag/${state.updateTag}`);
    else if (s === 'latest') window.gitApp.openExternal(`${RELEASES_URL}/tag/v${info.version}`);
    else if (s === 'failed') checkForUpdate(true);
  });
  checkForUpdate(false);
}

function nameOpenWithItems() {
  // Lets the stylesheet treat platforms differently (e.g. no drag regions on Linux).
  document.documentElement.classList.add('plat-' + window.gitApp.platform);
  const label = { win32: 'Explorer', darwin: 'Finder' }[window.gitApp.platform] || 'Files';
  const el = document.querySelector('#open-with-menu [data-open="explorer"]');
  if (el) el.textContent = label;
  // macOS writes shortcuts with symbols (⇧⌘E), other platforms spell them out.
  const hint = $('vscode-hint');
  if (hint && window.gitApp.platform === 'darwin') hint.textContent = '⇧⌘E';
}

async function openRepoWith(target) {
  if (!state.repoPath) return;
  let res = { success: true };
  if (target === 'host') { if (state.hostLink) res = await window.gitApp.openExternal(state.hostLink.url); }
  else if (target === 'vscode') res = await window.gitApp.openInVscode(state.repoPath);
  else if (target === 'explorer') res = await window.gitApp.openExplorer(state.repoPath);
  else if (target === 'terminal') res = await window.gitApp.openTerminal(state.repoPath);
  if (res && !res.success) showToast(`Couldn't open: ${res.error}`);
}

async function doPull() {
  if (!state.repoPath) return;
  const btn = $('btn-pull');
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="btn-spinner"></span> Pulling…';
  const result = await window.gitApp.pull(state.repoPath);
  btn.disabled = false;
  btn.innerHTML = original;
  if (!result.success) {
    if (result.conflict) return conflictStopped('Pull');
    alert(`Pull failed: ${result.error}`);
    return;
  }
  showToast('Pulled');
  await loadRepo(state.repoPath);
}

// Pull any local branch (fast-forward only if it isn't checked out).
async function doPullBranch(branch) {
  if (!state.repoPath || !branch) return;
  showToast(`Pulling ${branch}…`);
  const result = await window.gitApp.pullBranch(state.repoPath, branch);
  if (!result.success) {
    if (result.conflict) return conflictStopped('Pull');
    alert(`Pull failed: ${result.error}`);
    return;
  }
  showToast(result.upToDate ? `${branch} is already up to date` : `Pulled ${branch}`);
  await loadRepo(state.repoPath);
}

async function doRebase() {
  if (!state.repoPath) return;
  const btn = $('btn-rebase');
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="btn-spinner"></span> Rebasing…';
  const result = await window.gitApp.pullRebase(state.repoPath);
  btn.disabled = false;
  btn.innerHTML = original;
  if (!result.success) {
    if (result.conflict) return conflictStopped('Rebase');
    alert(`Rebase failed: ${result.error}`);
    return;
  }
  showToast('Updated with rebase');
  await loadRepo(state.repoPath);
}

async function doRebaseOnto(branch) {
  if (!state.repoPath) return;
  const btn = $('btn-rebase');
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="btn-spinner"></span> Rebasing…';
  const result = await window.gitApp.rebaseOnto(state.repoPath, branch);
  btn.disabled = false;
  btn.innerHTML = original;
  if (!result.success) {
    if (result.conflict) return conflictStopped('Rebase');
    alert(`Rebase failed: ${result.error}`);
    return;
  }
  showToast(`Rebased onto ${branch}`);
  await loadRepo(state.repoPath);
}

async function doPush(force = false) {
  if (!state.repoPath) return;
  const btn = $('btn-push');
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="btn-spinner"></span> Pushing…';
  const result = force
    ? await window.gitApp.pushForce(state.repoPath)
    : await window.gitApp.push(state.repoPath);
  btn.disabled = false;
  btn.innerHTML = original;
  if (!result.success) {
    // Rejected because the remote moved on: offer force push instead of a raw error.
    if (!force && /rejected|non-fast-forward|fetch first|failed to push some refs/i.test(result.error || '')) {
      showPushModal();
      return;
    }
    alert(`Push failed: ${result.error}`);
    return;
  }
  showToast(force ? `Force pushed ${result.branch}` : `Pushed ${result.branch}`);
  await loadRepo(state.repoPath);
}

// Fetch all remotes of a repo (from the Repos list right-click menu).
async function fetchRepo(repoPath) {
  if (!repoPath) return;
  const r = state.recentRepos.find(x => x.path === repoPath);
  const name = r ? r.name : repoPath.split(/[\\/]/).pop();
  const overlay = state.repoPath === repoPath ? showLoading('Fetching…') : null;
  showToast(`Fetching ${name}…`);
  setRepoFetching(repoPath, true);
  // Refresh the open-PR markers alongside the fetch (only the repo on screen shows them).
  const [result] = await Promise.all([window.gitApp.fetch(repoPath), state.repoPath === repoPath ? refreshOpenPrs(true) : null]);
  setRepoFetching(repoPath, false);
  if (overlay) overlay.remove();
  if (!result.success) { alert(`Fetch failed: ${result.error}`); return; }
  showToast(`Fetched ${name}`);
  if (state.repoPath === repoPath) await loadRepo(repoPath);
}

// ─── Utilities ────────────────────────────────────────────────────────────────
function escHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function relativeDate(ts) {
  const now   = Date.now() / 1000;
  const delta = now - ts;
  if (delta < 60)          return 'just now';
  if (delta < 3600)        return `${Math.floor(delta / 60)}m ago`;
  if (delta < 86400)       return `${Math.floor(delta / 3600)}h ago`;
  if (delta < 86400 * 30)  return `${Math.floor(delta / 86400)}d ago`;
  if (delta < 86400 * 365) return `${Math.floor(delta / (86400 * 30))}mo ago`;
  return `${Math.floor(delta / (86400 * 365))}y ago`;
}
