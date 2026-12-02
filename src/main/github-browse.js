// "From GitHub" in the Clone dialog: find the GitHub owners (users / organisations) behind the
// repos already in the Repos list, then list the repos of one owner so one can be cloned.
//
// Private repos need a sign-in. Rather than ask for a token, this asks Git for the credential it
// already holds for github.com (`git credential fill`, never prompting) — the same login Git uses
// when it clones. That token is only ever sent to api.github.com. With no stored login the list
// still works, but only shows public repos (and GitHub limits anonymous use to 60 calls an hour).
const { spawn } = require('child_process');

const API = 'https://api.github.com';
const UA = { 'User-Agent': 'GitDenn', Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };

// "https://github.com/Owner/repo.git" or "git@github.com:Owner/repo" -> { owner, repo } (else null)
function parseGithubRemote(url) {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url || '');
  return m ? { owner: m[1], repo: m[2] } : null;
}

// Ask Git for its stored github.com login. Resolves to a token string, or null.
let _tokenCache = null; // { token, at }
function storedGithubToken() {
  if (_tokenCache && Date.now() - _tokenCache.at < 5 * 60 * 1000) return Promise.resolve(_tokenCache.token);
  return new Promise(resolve => {
    let out = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const m = /^password=(.+)$/m.exec(out);
      const token = m ? m[1].trim() : null;
      _tokenCache = { token, at: Date.now() };
      resolve(token);
    };
    let p;
    try {
      p = spawn('git', ['credential', 'fill'], {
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

class GhError extends Error {
  constructor(res) {
    const limited = res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0';
    super(limited
      ? 'GitHub rate limit reached. Sign in to GitHub through Git for a higher limit, or try again later.'
      : res.status === 404 ? 'Not found on GitHub (or you do not have access).'
        : `GitHub returned HTTP ${res.status}.`);
    this.status = res.status;
  }
}

// Follow GitHub's pagination (Link: <...>; rel="next").
async function ghPaged(url, token, maxPages) {
  const out = [];
  let next = url;
  for (let i = 0; i < maxPages && next; i++) {
    const res = await ghFetch(next, token);
    if (!res.ok) throw new GhError(res);
    out.push(...(await res.json()));
    const m = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') || '');
    next = m ? m[1] : null;
  }
  return { items: out, more: !!next };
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

  // Every repo of one owner that this user can see.
  ipcMain.handle('github:repos', async (event, { owner }) => {
    try {
      if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner || '')) return { success: false, error: 'Invalid owner name.' };
      let token = await storedGithubToken();
      let me = null;
      if (token) {
        const r = await ghFetch(`${API}/user`, token);
        if (r.ok) me = (await r.json()).login;
        else { token = null; _tokenCache = { token: null, at: Date.now() }; } // stale or revoked login
      }

      const who = await ghFetch(`${API}/users/${encodeURIComponent(owner)}`, token);
      if (!who.ok) throw new GhError(who);
      const ownerType = (await who.json()).type; // 'User' | 'Organization'

      const q = 'per_page=100&sort=pushed';
      let first;
      if (ownerType === 'Organization') {
        first = await ghPaged(`${API}/orgs/${encodeURIComponent(owner)}/repos?type=all&${q}`, token, 10);
      } else if (me && me.toLowerCase() === owner.toLowerCase()) {
        first = await ghPaged(`${API}/user/repos?affiliation=owner&${q}`, token, 10);
      } else {
        first = await ghPaged(`${API}/users/${encodeURIComponent(owner)}/repos?type=owner&${q}`, token, 10);
      }
      let repos = first.items;
      let more = first.more;

      // Someone else's account: also the repos there that this user was invited to (private ones).
      if (token && ownerType !== 'Organization' && !(me && me.toLowerCase() === owner.toLowerCase())) {
        try {
          const c = await ghPaged(`${API}/user/repos?affiliation=collaborator&${q}`, token, 5);
          const have = new Set(repos.map(r => r.id));
          for (const r of c.items) if (r.owner && r.owner.login.toLowerCase() === owner.toLowerCase() && !have.has(r.id)) repos.push(r);
        } catch (e) { /* the public list is still useful */ }
      }

      repos.sort((a, b) => String(b.pushed_at || '').localeCompare(String(a.pushed_at || '')));
      return { success: true, repos: repos.map(slim), signedInAs: me, ownerType, truncated: more };
    } catch (err) {
      return { success: false, error: err.message || String(err) };
    }
  });
}

module.exports = { registerGithubBrowse, parseGithubRemote };
