#!/usr/bin/env node
// Render the linked projects in the profile README.
// Project order, descriptions and cover files live in magazine.json.
// Token: GITHUB_TOKEN, else `gh auth token`.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdirSync, unlinkSync, readFileSync, realpathSync, writeFileSync, mkdirSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const cfg = JSON.parse(readFileSync(join(ROOT, 'magazine.json'), 'utf8'));
const login = process.env.PROFILE_LOGIN || cfg.login || process.env.GITHUB_REPOSITORY_OWNER;
if (!login) throw new Error('set "login" in magazine.json');

// ---------- data ----------
function token() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  try { return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim(); }
  catch { throw new Error('no GITHUB_TOKEN and `gh auth token` failed'); }
}

const QUERY = `query($login:String!){user(login:$login){
  login url
  repositories(privacy:PUBLIC,ownerAffiliations:OWNER,isFork:false,first:100){
    nodes{name stargazerCount primaryLanguage{name color}}
  }
}}`;

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `bearer ${token()}`, 'Content-Type': 'application/json', 'User-Agent': 'profile-magazine' },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  const body = await res.json();
  if (body.errors) throw new Error(`GitHub API: ${JSON.stringify(body.errors)}`);
  return body.data;
}

const MIME = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

function escapesRoot(root, target) {
  const rel = relative(root, target);
  return !rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

function localCover(rel) {
  const abs = resolve(ROOT, rel);
  const mime = MIME[extname(abs).slice(1).toLowerCase()];
  if (!mime || isAbsolute(rel) || escapesRoot(realpathSync(ROOT), realpathSync(abs))) {
    throw new Error(`Invalid cover file: ${rel}`);
  }
  return `data:${mime};base64,${readFileSync(abs).toString('base64')}`;
}

// ---------- helpers ----------
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** Greedy wrap by character budget; the last line gets an ellipsis if text is cut. */
function wrap(text, maxChars, maxLines) {
  const lines = [];
  let line = '';
  for (const word of String(text || '').split(/\s+/).filter(Boolean)) {
    if (!line) line = word;
    else if (`${line} ${word}`.length <= maxChars) line += ` ${word}`;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const out = lines.slice(0, maxLines);
  out[maxLines - 1] = out[maxLines - 1].replace(/[\s.,•·-]+$/, '') + '…';
  return out;
}

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (base, tint, t) => {
  const [a, b] = [hex(base), hex(tint)];
  return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, '0')).join('');
};

// ---------- palette & type ----------
const P = {
  text: '#f0f6fc', body: '#c9d1d9', muted: '#8b949e', green: '#3fb950', rule: '#1c232e',
};
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI','Inter','Helvetica Neue',Arial,sans-serif";
const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";
const t = (x, y, str, o = {}) => {
  const { size = 16, fill = P.body, weight = 400, mono = false, anchor, ls, extra = '' } = o;
  return `<text x="${x}" y="${y}" font-family="${mono ? MONO : SANS}" font-size="${size}" font-weight="${weight}" fill="${fill}"${anchor ? ` text-anchor="${anchor}"` : ''}${ls ? ` letter-spacing="${ls}"` : ''}${extra}>${esc(str)}</text>`;
};

// ---------- sections ----------
const X0 = 68;

function thumb(repo, x, y, uid, handle) {
  const line = mix('#0d1117', repo.primaryLanguage?.color || P.muted, 0.5);
  const picker = repo.name === 'Emojio';
  const art = picker
    ? `<rect x="${x}" y="${y}" width="384" height="195" fill="#202941"/>
       ${t(x + 178, y + 92, ':heart', { size: 24, mono: true, anchor: 'end', fill: P.text })}
       <path d="M${x + 181} ${y + 70}v28" stroke="#70abff" stroke-width="2"/>
       <image href="${repo.shot}" x="${x + 191}" y="${y + 23}" width="172" height="149"/>`
    : `<image href="${repo.shot}" x="${x}" y="${y}" width="384" height="195" preserveAspectRatio="xMidYMin slice"/>`;
  return `<clipPath id="c${uid}"><rect x="${x}" y="${y}" width="384" height="240" rx="8"/></clipPath>
    <g clip-path="url(#c${uid})"><rect x="${x}" y="${y}" width="384" height="240" fill="#090d13"/>${art}</g>
    <rect x="${x}" y="${y}" width="384" height="240" rx="8" fill="none" stroke="${line}"/>`
    + t(x + 20, y + 222, `github.com/${handle}/${repo.name}`, { size: 12, mono: true });
}

function projectRow(repo, i, y, handle) {
  const lang = repo.label || repo.primaryLanguage?.name || 'Repository';
  const desc = wrap(repo.description, 42, 5);
  let s = thumb(repo, X0, y, i, handle);
  s += t(490, y + 21, `CASE ${String(i + 1).padStart(2, '0')} · ${lang.toUpperCase()}`, { size: 11, fill: P.green, mono: true, ls: '1.4' });
  s += t(488, y + 62, repo.title || repo.name, { size: 30, weight: 800, fill: P.text, ls: '-1.4' });
  desc.forEach((l, j) => { s += t(490, y + 98 + j * 24, l, { size: 16, fill: P.body }); });
  s += t(490, y + 234, `★ ${repo.stargazerCount}`, { size: 12, fill: P.muted, mono: true });
  return s;
}

// ---------- main ----------
const { user: u } = await gql(QUERY, { login });
if (!u) throw new Error(`no GitHub user "${login}"`);

const repos = u.repositories.nodes;
const pins = cfg.projects.map(project => {
  const repo = repos.find(r => r.name === project.name);
  if (!repo) throw new Error(`Missing public repository: ${project.name}`);
  return { ...repo, ...project, shot: localCover(project.cover) };
});
// Separate linked images share one gradient in page coordinates.
const width = 979, row = 292, height = pins.length * row;
const rule = `<path d="M70 0H909" stroke="${P.rule}"/>`;
const links = [];
function section(file, target, alt, offset, h, body) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${h}" width="${width}" height="${h}" role="img">
<title>${esc(alt)}</title>
<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0c1511"/><stop offset=".45" stop-color="#0b0f14"/><stop offset="1" stop-color="#0d1118"/></linearGradient></defs>
<rect y="-${offset}" width="${width}" height="${height}" rx="12" fill="url(#bg)"/>
${body}
</svg>
`;
  // A query string alone can still serve an older image on the profile.
  const version = createHash('sha256').update(svg).digest('hex').slice(0, 12);
  const path = `assets/cards/${file}.${version}.svg`;
  writeFileSync(join(ROOT, path), svg);
  currentCards.add(path);
  links.push(`<a href="${target}"><img src="https://raw.githubusercontent.com/${u.login}/${u.login}/main/${path}" alt="${esc(alt)}" width="100%" align="left"></a>`);
}

const currentCards = new Set();
const cards = join(ROOT, 'assets', 'cards');
mkdirSync(cards, { recursive: true });
pins.forEach((repo, i) => {
  section(repo.name, `${u.url}/${repo.name}`, `${repo.title || repo.name}. ${repo.description}`,
    i * row, row, (i ? rule : '') + projectRow(repo, i, 26, u.login.toLowerCase()));
});
writeFileSync(join(ROOT, 'README.md'), links.join('\n') + '\n<br clear="all">\n');
for (const name of readdirSync(cards)) {
  if (/\.[0-9a-f]{12}\.svg$/.test(name) && !currentCards.has(`assets/cards/${name}`)) {
    unlinkSync(join(cards, name));
  }
}
console.log(`Built ${pins.length} project links for ${u.login}`);
