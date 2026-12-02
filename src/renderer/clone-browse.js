// Clone dialog, "From GitHub" tab: pick one of the GitHub users / organisations behind the repos
// already in the Repos list, see every repo of theirs you can access, and pick one to clone.
// Selecting a repo fills the shared URL box (#clone-url), so the normal Clone button does the work;
// a repo that is already in the Repos list turns the button into "Open".
// Loaded after app.js (uses its $, state, loadRepo, hideCloneModal) and ui.js (html / render / on).

const ghBrowse = {
  tab: 'url',
  owners: [],      // [{ owner, count }]
  cloned: {},      // 'owner/repo' (lower case) -> local path
  owner: '',
  repos: [],
  selected: null,  // the chosen repo object
  cache: {},       // owner (lower case) -> API result, for this app session
  loadingOwners: false,
  seq: 0,          // guards against out-of-order responses
};

function ghTimeAgo(iso) {
  const t = Date.parse(iso);
  if (!t) return '';
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days < 1) return 'today';
  if (days < 2) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  if (days < 365) return `${Math.floor(days / 30)} mo ago`;
  return `${Math.floor(days / 365)} yr ago`;
}

function initCloneBrowse() {
  on('clone-tabs', 'click', '.clone-tab', el => setCloneTab(el.dataset.tab));
  $('gh-owner').addEventListener('change', () => {
    const v = $('gh-owner').value;
    if (v === '__other__') {
      $('gh-owner-other').hidden = false;
      $('gh-owner-other').focus();
    } else {
      $('gh-owner-other').hidden = true;
      loadGhRepos(v, false);
    }
  });
  $('gh-owner-other').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); const v = $('gh-owner-other').value.trim(); if (v) loadGhRepos(v, false); }
  });
  $('gh-refresh').addEventListener('click', () => { if (ghBrowse.owner) loadGhRepos(ghBrowse.owner, true); });
  $('gh-filter').addEventListener('input', renderGhRepos);
  on('gh-list', 'click', '.gh-repo', el => selectGhRepo(Number(el.dataset.i)));
  on('gh-list', 'dblclick', '.gh-repo', el => { selectGhRepo(Number(el.dataset.i)); if (!$('clone-confirm').disabled) $('clone-confirm').click(); });
}

// Called by showCloneModal / hideCloneModal.
function cloneBrowseOpened() {
  let tab = 'url';
  try { tab = localStorage.getItem('cloneTab') === 'github' ? 'github' : 'url'; } catch (e) { /* ignore */ }
  setCloneTab(tab, true);
}
function cloneBrowseClosed() {
  ghBrowse.selected = null;
  $('clone-confirm').textContent = 'Clone';
}

function setCloneTab(tab, noFocus) {
  ghBrowse.tab = tab;
  try { localStorage.setItem('cloneTab', tab); } catch (e) { /* ignore */ }
  document.querySelectorAll('#clone-tabs .clone-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  $('clone-pane-url').hidden = tab !== 'url';
  $('clone-pane-github').hidden = tab !== 'github';
  document.querySelector('#clone-modal .modal').classList.toggle('modal-wide', tab === 'github');
  refreshCloneButton();
  if (tab === 'github') {
    if (!ghBrowse.owners.length && !ghBrowse.loadingOwners) loadGhOwners();
  } else if (!noFocus) {
    $('clone-url').focus();
  }
}

// If the chosen repo is already in the Repos list, return where it lives (else null).
function cloneBrowseLocalPath() {
  if (ghBrowse.tab !== 'github' || !ghBrowse.selected) return null;
  return ghBrowse.cloned[ghBrowse.selected.fullName.toLowerCase()] || null;
}
function refreshCloneButton() {
  $('clone-confirm').textContent = cloneBrowseLocalPath() ? 'Open' : 'Clone';
  updateCloneDestGhost();
}

async function loadGhOwners() {
  ghBrowse.loadingOwners = true;
  render('gh-status', html`<span class="btn-spinner"></span> Looking at your repos…`);
  const paths = state.recentRepos.map(r => r.path);
  const res = await window.gitApp.githubLocalOwners(paths);
  ghBrowse.loadingOwners = false;
  ghBrowse.owners = res && res.success ? res.owners : [];
  ghBrowse.cloned = res && res.success ? res.cloned : {};
  render('gh-owner', [
    ghBrowse.owners.map(o => html`<option value="${o.owner}">${o.owner} (${o.count} ${o.count === 1 ? 'repo' : 'repos'})</option>`),
    html`<option value="__other__">Another user or organisation…</option>`,
  ]);
  if (ghBrowse.owners.length) {
    $('gh-owner').value = ghBrowse.owners[0].owner;
    $('gh-owner-other').hidden = true;
    loadGhRepos(ghBrowse.owners[0].owner, false);
  } else {
    $('gh-owner').value = '__other__';
    $('gh-owner-other').hidden = false;
    render('gh-status', 'None of the repos in your list are on GitHub yet. Type a user or organisation name below, then press Enter.');
    render('gh-list', '');
  }
}

async function loadGhRepos(owner, force) {
  ghBrowse.owner = owner;
  ghBrowse.selected = null;
  refreshCloneButton();
  $('gh-filter').value = '';
  const key = owner.toLowerCase();
  const mySeq = ++ghBrowse.seq;
  let res = force ? null : ghBrowse.cache[key];
  if (!res) {
    render('gh-status', html`<span class="btn-spinner"></span> Loading ${owner}'s repositories… (large organisations can take a few seconds)`);
    render('gh-list', '');
    res = await window.gitApp.githubRepos(owner, !!force);
    if (mySeq !== ghBrowse.seq) return; // a newer request replaced this one
    if (res && res.success) ghBrowse.cache[key] = res;
  }
  if (!res || !res.success) {
    ghBrowse.repos = [];
    render('gh-status', html`<span class="gh-err">${(res && res.error) || 'Could not load repositories.'}</span>`);
    render('gh-list', '');
    return;
  }
  ghBrowse.repos = res.repos;
  const accts = res.signedInAs || [];
  const who = accts.length
    ? `Signed in to GitHub as ${accts.join(' and ')}: private repos any of them can access are included.`
    : 'Not signed in, so only public repos are shown. Git signs in to GitHub the first time you clone a private repo.';
  const n = res.repos.length;
  render('gh-status', html`${n} ${n === 1 ? 'repo' : 'repos'}${res.truncated ? ' (the most recent ones)' : ''}. ${who}`);
  renderGhRepos();
}

function renderGhRepos() {
  const q = $('gh-filter').value.trim().toLowerCase();
  const rows = ghBrowse.repos
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => !q || r.name.toLowerCase().includes(q) || r.description.toLowerCase().includes(q));
  if (!rows.length) {
    render('gh-list', html`<div class="gh-empty">${ghBrowse.repos.length ? 'No repositories match.' : 'No repositories to show.'}</div>`);
    return;
  }
  render('gh-list', rows.map(({ r, i }) => html`
    <div class="gh-repo ${ghBrowse.selected === r ? 'selected' : ''}" data-i="${i}">
      <div class="gh-top">
        <span class="gh-name">${r.name}</span>
        ${r.private && html`<span class="gh-badge">private</span>`}
        ${r.fork && html`<span class="gh-badge">fork</span>`}
        ${r.archived && html`<span class="gh-badge">archived</span>`}
        ${ghBrowse.cloned[r.fullName.toLowerCase()] && html`<span class="gh-badge gh-have">in your repos</span>`}
      </div>
      ${r.description && html`<div class="gh-desc">${r.description}</div>`}
      <div class="gh-meta">${[r.language, r.pushedAt && `updated ${ghTimeAgo(r.pushedAt)}`].filter(Boolean).join(' · ')}</div>
    </div>`));
}

function selectGhRepo(i) {
  const r = ghBrowse.repos[i];
  if (!r) return;
  ghBrowse.selected = r;
  $('clone-url').value = r.cloneUrl;
  refreshCloneButton();
  updateCloneDestGhost();
  renderGhRepos();
}
