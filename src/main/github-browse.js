// "From GitHub" in the Clone dialog: find the GitHub owners (users / organisations) behind the
// repos already in the Repos list, then list the repos of one owner so one can be cloned.
//
// Private repos need a sign-in. Rather than ask for a token, this asks Git for the credentials it
// already holds for github.com (`git credential fill`, never prompting) — the same logins Git uses
// when it clones. Tokens are only ever sent to api.github.com. With no stored login the list still
// works, but only shows public repos (and GitHub limits anonymous use to 60 calls an hour).
//
// Git can hold several GitHub accounts and pick one per folder, e.g. a work account chosen by an
//   [includeIf "gitdir:~/work/"] path = ~/.gitconfig-work
// that sets credential.https://github.com.username. Those settings only apply inside that folder, so
// they would be invisible from here. So every file pulled in by an include is read for its credential
// settings, and each distinct account is asked for its token too. Repos are merged across accounts.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const API = 'https://api.github.com';
const UA = { 'User-Agent': 'GitDenn', Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };

// "https://github.com/Owner/repo.git" or "git@github.com:Owner/repo" -> { owner, repo } (else null)
function parseGithubRemote(url) {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url || '');
  return m ? { owner: m[1], repo: m[2] } : null;
}

// `git config ...` with NUL-separated "key\nvalue" output -> [{ key, value }]
function gitConfigList(args) {
  return new Promise(resolve => {
    execFile('git', ['config', ...args], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve([]);
      const out = [];
      for (const rec of String(stdout).split('\0')) {
        if (!rec) continue;
        const i = rec.indexOf('\n');
        out.push(i < 0 ? { key: rec, value: '' } : { key: rec.slice(0, i), value: rec.slice(i + 1) });
      }
      resolve(out);
    });
  });
}

// Every different set of github.com credential settings Git could use: the default (none) plus the
// credential.* settings of each file pulled in by [include] / [includeIf] in the global config.
// Each is returned as a list of `-c key=value` arguments.
async function credentialIdentities() {
  const ids = [[]];
  const seen = new Set(['[]']);
  const includes = await gitConfigList(['--global', '-z', '--get-regexp', '^(include|includeif\\..*)\\.path$']);
  for (const inc of includes) {
    let p = inc.value.trim();
    if (!p) continue;
    if (p === '~' || p.startsWith('~/')) p = path.join(os.homedir(), p.slice(1));
    else if (!path.isAbsolute(p)) p = path.resolve(os.homedir(), p);
    if (!fs.existsSync(p)) continue;
    const creds = await gitConfigList(['--file', p, '-z', '--get-regexp', '^credential\\.']);
    // Only settings that can apply to github.com: a bare credential.<name>, or one for its URL.
    const cfg = creds
      .filter(c => !c.key.includes('://') || /^credential\.https?:\/\/(www\.)?github\.com/i.test(c.key))
      .flatMap(c => ['-c', `${c.key}=${c.value}`]);
    const sig = JSON.stringify(cfg);
    if (!cfg.length || seen.has(sig)) continue;
    seen.add(sig);
    ids.push(cfg);
  }
  return ids;
}

// Ask Git for its stored github.com login under the given extra `-c` settings. -> token or null
function fillGithubToken(cfgArgs) {
  return new Promise(resolve => {
    let out = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const m = /^password=(.+)$/m.exec(out);
      resolve(m ? m[1].trim() : null);
    };
    let p;
    try {
      p = spawn('git', [...cfgArgs, 'credential', 'fill'], {
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
        windowsHide: true,
      });
    } catch (e) { return finish(); }
    p.stdout.on('data', d => { out += d; });
    p.on('error', finish);
    p.on('close', finish);
    p.stdin.on('error', () => { /* git exited early */ });
    p.stdin.end('protocol=https\nhost=github.com\n\n');
    setTimeout(() => { try { p.kill(); } catch (e) { /* already gone */ } finish(); }, 8000);
  });
}

async function ghFetch(url, token) {
  const headers = { ...UA };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(url, { headers, signal: AbortSignal.timeout(15000) });
}

// Every GitHub account Git can sign in to: [{ login, token }] (empty when none). Cached briefly.
let _accounts = null; // { list, at }
async function githubAccounts() {
  if (_accounts && Date.now() - _accounts.at < 5 * 60 * 1000) return _accounts.list;
  const tokens = [];
  for (const cfg of await credentialIdentities()) {
    const t = await fillGithubToken(cfg);
    if (t && !tokens.includes(t)) tokens.push(t);
  }
  const list = [];
  for (const token of tokens) {
    try {
      const r = await ghFetch(`${API}/user`, token);
      if (!r.ok) continue; // stale or revoked login
      const login = (await r.json()).login;
      if (login && !list.some(a => a.login.toLowerCase() === login.toLowerCase())) list.push({ login, token });
    } catch (e) { /* offline: treated as signed out */ }
  }
  _accounts = { list, at: Date.now() };
  return list;
}

class GhError extends Error {
  constructor(res) {
    const limited = res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0';
    const sso = res.status === 403 && res.headers.get('x-github-sso');
    super(limited
      ? 'GitHub rate limit reached. Sign in to GitHub through Git for a higher limit, or try again later.'
      : sso ? 'This organisation requires single sign-on. Authorise your GitHub login for it (GitHub > Settings > Applications), then reload.'
        : res.status === 404 ? 'Not found on GitHub (or you do not have access).'
          : `GitHub returned HTTP ${res.status}.`);
    this.status = res.status;
  }
}

// Fetch a paginated list. The first page tells us (Link: rel="last") how many pages there are,
// and the rest are then fetched a few at a time, which is much quicker for big organisations.
async function ghPaged(url, token, maxPages) {
  const res = await ghFetch(url, token);
  if (!res.ok) throw new GhError(res);
  const out = [...(await res.json())];
  const link = res.headers.get('link') || '';
  const last = /<[^>]*[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(link);
  const lastPage = last ? Number(last[1]) : 1;
  const upTo = Math.min(lastPage, maxPages);
  const pages = [];
  for (let n = 2; n <= upTo; n++) pages.push(n);
  const results = {};
  let cursor = 0;
  const worker = async () => {
    while (cursor < pages.length) {
      const n = pages[cursor++];
      const u = new URL(url);
      u.searchParams.set('page', String(n));
      const r = await ghFetch(u.toString(), token);
      if (!r.ok) throw new GhError(r);
      results[n] = await r.json();
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, pages.length) }, worker));
  for (const n of pages) out.push(...(results[n] || []));
  return { items: out, more: lastPage > upTo };
}

const slim = r => ({
  name: r.name,
  fullName: r.full_name,
  owner: r.owner && r.owner.login,
  description: r.description || '',
  private: !!r.private,
  fork: !!r.fork,
  archived: !!r.archived,
  language: r.language || '',
  pushedAt: r.pushed_at || '',
  cloneUrl: r.clone_url,
});

// The repos of `owner` that one account (or nobody, for { login: null, token: null }) can see.
async function listAs(owner, ownerType, acct) {
  const { login: me, token } = acct;
  const q = 'per_page=100&sort=pushed';
  const mine = me && me.toLowerCase() === owner.toLowerCase();
  let first;
  if (ownerType === 'Organization') {
    first = await ghPaged(`${API}/orgs/${encodeURIComponent(owner)}/repos?type=all&${q}`, token, 30);
  } else if (mine) {
    first = await ghPaged(`${API}/user/repos?affiliation=owner&${q}`, token, 10);
  } else {
    first = await ghPaged(`${API}/users/${encodeURIComponent(owner)}/repos?type=owner&${q}`, token, 10);
  }
  const repos = first.items;
  // Someone else's account: also the repos there that this account was invited to (private ones).
  if (token && ownerType !== 'Organization' && !mine) {
    try {
      const c = await ghPaged(`${API}/user/repos?affiliation=collaborator&${q}`, token, 5);
      const have = new Set(repos.map(r => r.id));
      for (const r of c.items) if (r.owner && r.owner.login.toLowerCase() === owner.toLowerCase() && !have.has(r.id)) repos.push(r);
    } catch (e) { /* the public list is still useful */ }
  }
  return { repos, more: first.more };
}

function registerGithubBrowse({ ipcMain, gitRun }) {
  // Owners behind the given local repos: [{ owner, count }] (most repos first) plus a map of
  // "owner/repo" (lower case) -> local path, so already-cloned repos can be marked.
  ipcMain.handle('github:localOwners', async (event, { paths }) => {
    const owners = new Map(); // lower -> { owner, count }
    const cloned = {};
    await Promise.all((paths || []).map(async p => {
      const r = await gitRun(p, ['config', '--get', 'remote.origin.url']);
      const g = r.code === 0 ? parseGithubRemote(r.stdout.trim()) : null;
      if (!g) return;
      const key = g.owner.toLowerCase();
      const o = owners.get(key) || { owner: g.owner, count: 0 };
      o.count++;
      owners.set(key, o);
      cloned[`${key}/${g.repo.toLowerCase()}`] = p;
    }));
    const list = [...owners.values()].sort((a, b) => b.count - a.count || a.owner.localeCompare(b.owner, undefined, { sensitivity: 'base' }));
    return { success: true, owners: list, cloned };
  });

  // Open pull requests of a repo's GitHub origin, keyed by head branch name:
  // { "feature/x": { number, title, url, draft } }. Only PRs whose branch lives in the repo itself
  // (not from forks) are included, since those are the ones that match local branch names.
  // Cached for a minute per repo so frequent refreshes don't use up the API limit.
  const prCache = new Map(); // repoPath -> { at, result }
  ipcMain.handle('github:openPrs', async (event, { repoPath, force }) => {
    try {
      const hit = prCache.get(repoPath);
      if (!force && hit && Date.now() - hit.at < 60 * 1000) return hit.result;
      const r = await gitRun(repoPath, ['config', '--get', 'remote.origin.url']);
      const g = r.code === 0 ? parseGithubRemote(r.stdout.trim()) : null;
      if (!g) return { success: true, github: false, prs: {} };

      const url = `${API}/repos/${encodeURIComponent(g.owner)}/${encodeURIComponent(g.repo)}/pulls?state=open&per_page=100`;
      const accounts = await githubAccounts();
      // A private repo is only visible to one of the accounts, so try each, then anonymous.
      const tokens = [...accounts.map(a => a.token), null];
      let items = null, lastErr = null;
      for (const token of tokens) {
        try { items = (await ghPaged(url, token, 3)).items; break; }
        catch (e) { lastErr = e; }
      }
      if (!items) return { success: false, error: lastErr ? lastErr.message : 'Could not read pull requests.' };

      const prs = {};
      for (const pr of items) {
        const head = pr.head || {};
        if (!head.repo || !pr.base || !pr.base.repo || head.repo.full_name !== pr.base.repo.full_name) continue;
        if (!prs[head.ref]) prs[head.ref] = { number: pr.number, title: pr.title, url: pr.html_url, draft: !!pr.draft };
      }
      const result = { success: true, github: true, prs };
      prCache.set(repoPath, { at: Date.now(), result });
      return result;
    } catch (err) {
      return { success: false, error: err.message || String(err) };
    }
  });

  // Every repo of one owner that any of the signed-in accounts can see.
  ipcMain.handle('github:repos', async (event, { owner, refreshAccounts }) => {
    try {
      if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner || '')) return { success: false, error: 'Invalid owner name.' };
      if (refreshAccounts) _accounts = null;
      const accounts = await githubAccounts();

      const who = await ghFetch(`${API}/users/${encodeURIComponent(owner)}`, accounts[0] && accounts[0].token);
      if (!who.ok) throw new GhError(who);
      const ownerType = (await who.json()).type; // 'User' | 'Organization'

      const asks = accounts.length ? accounts : [{ login: null, token: null }];
      const byId = new Map();
      let more = false, firstErr = null;
      for (const acct of asks) {
        try {
          const r = await listAs(owner, ownerType, acct);
          more = more || r.more;
          for (const repo of r.repos) if (!byId.has(repo.id)) byId.set(repo.id, repo);
        } catch (e) {
          // Prefer an informative error (SSO, rate limit) over a plain "not found".
          if (!firstErr || firstErr.status === 404) firstErr = e;
        }
      }
      if (!byId.size && firstErr) throw firstErr;

      const repos = [...byId.values()].sort((a, b) => String(b.pushed_at || '').localeCompare(String(a.pushed_at || '')));
      return { success: true, repos: repos.map(slim), signedInAs: accounts.map(a => a.login), ownerType, truncated: more };
    } catch (err) {
      return { success: false, error: err.message || String(err) };
    }
  });
}

module.exports = { registerGithubBrowse, parseGithubRemote };
