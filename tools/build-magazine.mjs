#!/usr/bin/env node
// Renders assets/magazine.svg, the profile README, from live GitHub data.
//
// Everything on the page is data-driven. Change your GitHub name, bio, avatar,
// pinned repositories, repo descriptions or languages and the next run changes
// the page. Only the wording that is not on GitHub lives in magazine.json.
//
// Token: GITHUB_TOKEN, else `gh auth token`. The Actions token sees public data
// only, which is what the page reports ("public repos").

import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync, mkdirSync } from 'node:fs';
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
  login name bio avatarUrl(size:460) url
  followers{totalCount}
  repositories(privacy:PUBLIC,ownerAffiliations:OWNER,isFork:false,first:100){
    totalCount
    nodes{name description primaryLanguage{name color} stargazerCount languages(first:10,orderBy:{field:SIZE,direction:DESC}){edges{size node{name color}}}}}
  pinnedItems(first:6,types:REPOSITORY){nodes{...on Repository{
    name description stargazerCount url
    primaryLanguage{name color}
    object(expression:"HEAD:"){...on Tree{entries{name type}}}}}}
  contributionsCollection{contributionCalendar{totalContributions
    weeks{firstDay contributionDays{contributionLevel date}}}}}}`;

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

async function avatarDataUri(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`avatar fetch ${res.status}`);
  const type = res.headers.get('content-type') || 'image/png';
  return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

function escapesRoot(root, target) {
  const rel = relative(root, target);
  return !rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

/** Local cover override from magazine.json, as a data URI (null to fall back to readmeShot). */
function localCover(repo) {
  const covers = cfg.covers;
  if (!covers || typeof covers !== 'object' || Array.isArray(covers) || !Object.hasOwn(covers, repo)) return null;
  const rel = covers[repo];
  if (!rel || typeof rel !== 'string') {
    console.warn(`missing cover path for ${repo}`);
    return null;
  }
  const abs = resolve(ROOT, rel);
  if (isAbsolute(rel) || escapesRoot(ROOT, abs)) {
    console.warn(`cover path for ${repo} escapes repo root: ${rel}`);
    return null;
  }
  const mime = MIME[extname(abs).slice(1).toLowerCase()];
  if (!mime) {
    console.warn(`unsupported cover extension for ${repo}: ${rel}`);
    return null;
  }
  try {
    const realAbs = realpathSync(abs);
    if (escapesRoot(realpathSync(ROOT), realAbs)) {
      console.warn(`cover path for ${repo} escapes repo root: ${rel}`);
      return null;
    }
    return `data:${mime};base64,${readFileSync(realAbs).toString('base64')}`;
  } catch (err) {
    console.warn(`cannot read cover for ${repo}: ${err.message}`);
    return null;
  }
}

/** First still screenshot referenced by the repo README, as a data URI (null if none). */
async function readmeShot(owner, repo) {
  const headers = { Authorization: `bearer ${token()}`, 'User-Agent': 'profile-magazine' };
  try {
    const md = await (await fetch(`https://api.github.com/repos/${owner}/${repo}/readme`, { headers: { ...headers, Accept: 'application/vnd.github.raw' } })).text();
    const refs = [...md.matchAll(/!\[[^\]]*\]\(([^)\s]+)|<img[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1] || m[2]);
    const path = refs.find((r) => !/^(https?:)?\/\//.test(r) && /\.(png|jpe?g|webp)$/i.test(r) && !/icon|logo/i.test(r));
    if (!path) return null;
    const clean = path.replace(/^\.?\//, '');
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${clean}`, { headers: { ...headers, Accept: 'application/vnd.github.raw' } });
    if (!res.ok) return null;
    const ext = clean.split('.').pop().toLowerCase();
    return `data:${MIME[ext]};base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
  } catch (err) {
    console.warn(`no screenshot for ${repo}: ${err.message}`);
    return null;
  }
}

// ---------- helpers ----------
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const NUMBER_WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'];

function compact(n) {
  if (n < 1000) return String(n);
  return `${Math.round(n / 1000)}K`;
}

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

function languageMix(repos) {
  const totals = new Map();
  for (const r of repos) for (const e of r.languages.edges) {
    const cur = totals.get(e.node.name) || { name: e.node.name, color: e.node.color || '#8b949e', size: 0 };
    cur.size += e.size;
    totals.set(e.node.name, cur);
  }
  const all = [...totals.values()];
  const sum = all.reduce((s, l) => s + l.size, 0) || 1;
  return all.sort((a, b) => b.size - a.size).slice(0, 4).map((l) => ({ ...l, pct: Math.round((l.size / sum) * 100) }));
}

// ---------- palette & type ----------
const P = {
  text: '#f0f6fc', body: '#c9d1d9', muted: '#8b949e', green: '#3fb950', link: '#58a6ff',
  card: '#121722', cardLine: '#1f2633', rule: '#1c232e', page: '#0b0f14',
};
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI','Inter','Helvetica Neue',Arial,sans-serif";
const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";
const LEVEL = { NONE: '#161b22', FIRST_QUARTILE: '#0e4429', SECOND_QUARTILE: '#006d32', THIRD_QUARTILE: '#26a641', FOURTH_QUARTILE: '#39d353' };

const t = (x, y, str, o = {}) => {
  const { size = 16, fill = P.body, weight = 400, mono = false, anchor, ls, extra = '' } = o;
  return `<text x="${x}" y="${y}" font-family="${mono ? MONO : SANS}" font-size="${size}" font-weight="${weight}" fill="${fill}"${anchor ? ` text-anchor="${anchor}"` : ''}${ls ? ` letter-spacing="${ls}"` : ''}${extra}>${esc(str)}</text>`;
};

// ---------- sections ----------
const X0 = 68, CW = 843, PAD = 24; // content column in the reference layout

function profileCard(u, avatar, stats) {
  const [first, ...rest] = (u.name || u.login).split(/\s+/);
  const nameLines = rest.length ? [first, rest.join(' ')] : [first];
  const nameSize = Math.max(...nameLines.map((l) => l.length)) > 9 ? 66 : 81;
  // Shrink the bio until all of it fits in three lines (no ellipsis).
  let bioSize = 18, bio = wrap(u.bio || '', 44, 3);
  while (bio.at(-1)?.endsWith('…') && bioSize > 12) {
    bioSize -= 0.5;
    bio = wrap(u.bio || '', Math.floor((44 * 18) / bioSize), 3);
  }
  const cx = X0 + 681, cy = 187 + 127;
  let s = `<rect x="${X0}" y="127" width="${CW}" height="458" rx="16" fill="${P.card}" stroke="${P.cardLine}"/>`;
  s += t(107, 172, `${cfg.kicker}`, { size: 11, fill: P.muted, mono: true, ls: '1.6' });
  s += t(873, 172, `github.com/${u.login.toLowerCase()}`, { size: 11, fill: P.muted, mono: true, anchor: 'end' });
  s += `<line x1="${X0 + 38}" y1="187" x2="${X0 + CW - 38}" y2="187" stroke="${P.rule}"/>`;
  nameLines.forEach((l, i) => { s += t(103, 297 + i * 79, l, { size: nameSize, weight: 800, fill: P.text, ls: '-3' }); });
  bio.forEach((l, i) => { s += t(107, 413 + i * (bioSize + 7), l, { size: bioSize, fill: P.text }); });
  s += `<circle cx="${cx}" cy="${cy}" r="113" fill="#0d0f14"/>`;
  s += `<clipPath id="av"><circle cx="${cx}" cy="${cy}" r="113"/></clipPath>`;
  s += `<image href="${avatar}" x="${cx - 113}" y="${cy - 113}" width="226" height="226" clip-path="url(#av)" preserveAspectRatio="xMidYMid slice"/>`;
  s += `<line x1="${X0 + 38}" y1="482" x2="${X0 + CW - 38}" y2="482" stroke="${P.rule}"/>`;
  stats.forEach(([n, label], i) => {
    const x = 107 + i * 197;
    s += t(x, 538, n, { size: 44, weight: 700, fill: i === 0 ? P.green : P.text, ls: '-1.5' });
    s += t(x, 563, label, { size: 11, fill: P.muted, mono: true, ls: '0.4' });
  });
  return s;
}

/** The thumbnail: repo name, the repo's root folder listing, and its URL. */
function thumb(repo, x, y, uid, handle) {
  const w = 383, h = 239;
  const tint = repo.primaryLanguage?.color || '#8b949e';
  const top = mix('#0d1117', tint, 0.26), bot = mix('#0d1117', tint, 0.15), line = mix('#0d1117', tint, 0.5);
  const title = repo.name.replace(/[-_]+/g, ' ');
  const entries = (repo.object?.entries || [])
    .filter((e) => e.name !== '.git')
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'tree' ? -1 : 1));
  const ROWS = 6, COLS = 2, cap = ROWS * COLS;
  const shown = entries.length > cap ? entries.slice(0, cap - 1) : entries;
  const more = entries.length - shown.length;
  if (repo.shot) {
    let p = `<defs><clipPath id="c${uid}"><rect x="${x + 0.5}" y="${y + 0.5}" width="${w}" height="${h}" rx="8"/></clipPath>`;
    p += `<linearGradient id="s${uid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".85"/></linearGradient></defs>`;
    p += `<g clip-path="url(#c${uid})"><image href="${repo.shot}" x="${x}" y="${y}" width="${w + 1}" height="${h + 1}" preserveAspectRatio="xMidYMin slice"/>`;
    p += `<rect x="${x}" y="${y + h - 44}" width="${w + 1}" height="45" fill="#07090d" fill-opacity=".86"/></g>`;
    p += `<rect x="${x + 0.5}" y="${y + 0.5}" width="${w}" height="${h}" rx="8" fill="none" stroke="${line}"/>`;
    return p + t(x + 25, y + 221, `github.com/${handle}/${repo.name}`, { size: 12, fill: P.body, mono: true });
  }
  let s = `<defs><linearGradient id="g${uid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bot}"/></linearGradient></defs>`;
  s += `<rect x="${x + 0.5}" y="${y + 0.5}" width="${w}" height="${h}" rx="8" fill="url(#g${uid})" stroke="${line}"/>`;
  s += t(x + 25, y + 53, title, { size: 36, weight: 800, fill: P.text, ls: '-1.6' });
  shown.forEach((e, i) => {
    const col = Math.floor(i / ROWS), row = i % ROWS;
    const ex = x + 25 + col * 175, ey = y + 100 + row * 17;
    const isDir = e.type === 'tree';
    s += isDir
      ? `<path d="M${ex} ${ey - 8}h4l1.5 1.5h6.5v7.5h-12z" fill="${mix('#0d1117', tint, 0.85)}" opacity=".9"/>`
      : `<path d="M${ex + 1.5} ${ey - 8}h6l3 3v8h-9z" fill="none" stroke="${P.muted}" stroke-width="1"/>`;
    const name = e.name.length > 19 ? e.name.slice(0, 18) + '…' : e.name;
    s += t(ex + 18, ey, isDir ? `${name}/` : name, { size: 11, fill: isDir ? P.text : P.muted, mono: true });
  });
  if (more > 0) s += t(x + 25 + (COLS - 1) * 175, y + 100 + (ROWS - 1) * 17, `+${more} more`, { size: 11, fill: P.muted, mono: true });
  s += t(x + 25, y + 221, `github.com/${handle}/${repo.name}`, { size: 12, fill: P.muted, mono: true });
  return s;
}

function projectRow(repo, i, y, handle) {
  const lang = repo.primaryLanguage?.name || 'Repository';
  const desc = wrap(repo.description || '', 41, 3);
  let s = thumb(repo, X0, y, i, handle);
  s += t(490, y + 21, `CASE ${String(i + 1).padStart(2, '0')} · ${lang.toUpperCase()}`, { size: 11, fill: P.green, mono: true, ls: '1.4' });
  s += t(488, y + 62, repo.name, { size: 30, weight: 800, fill: P.text, ls: '-1.4' });
  desc.forEach((l, j) => { s += t(490, y + 106 + j * 24, l, { size: 16, fill: P.body }); });
  s += t(490, y + 234, `★ ${repo.stargazerCount}`, { size: 12, fill: P.muted, mono: true });
  return s;
}

function contributions(cal, y) {
  const weeks = cal.weeks;
  const pitch = CW / weeks.length, cell = pitch - 3;
  let s = t(X0, y, 'CONTRIBUTIONS', { size: 11, fill: P.muted, mono: true, ls: '1.6' });
  s += t(X0 + CW, y, `${cal.totalContributions.toLocaleString('en-CA')} in the last year`, { size: 11, fill: P.muted, mono: true, anchor: 'end' });
  let lastMonth = -1;
  weeks.forEach((w, c) => {
    const d = new Date(`${w.firstDay}T00:00:00Z`);
    const m = d.getUTCMonth();
    if (m !== lastMonth && d.getUTCDate() <= 7 && c < weeks.length - 2) {
      s += t(X0 + c * pitch, y + 26, d.toLocaleString('en-CA', { month: 'short', timeZone: 'UTC' }), { size: 10, fill: P.muted, mono: true });
    }
    if (m !== lastMonth) lastMonth = m;
    w.contributionDays.forEach((day, r) => {
      s += `<rect x="${(X0 + c * pitch).toFixed(1)}" y="${y + 36 + r * pitch}" width="${cell.toFixed(1)}" height="${cell.toFixed(1)}" rx="2.5" fill="${LEVEL[day.contributionLevel] || LEVEL.NONE}"/>`;
    });
  });
  return { svg: s, height: 36 + 7 * pitch };
}

function languages(langs, y) {
  let s = t(X0, y, 'MOST USED', { size: 11, fill: P.muted, mono: true, ls: '1.6' });
  langs.forEach((l, i) => {
    const x = X0 + i * 211;
    s += t(x, y + 71, `${l.pct}%`, { size: 52, weight: 800, fill: P.text, ls: '-2.4' });
    s += `<rect x="${x}" y="${y + 86}" width="13" height="13" rx="3" fill="${l.color}"/>`;
    s += t(x + 22, y + 98, l.name, { size: 16, fill: P.body });
  });
  return s;
}

// ---------- main ----------
const { user: u } = await gql(QUERY, { login });
if (!u) throw new Error(`no GitHub user "${login}"`);

const repos = u.repositories.nodes;
let pins = u.pinnedItems.nodes;
if (!pins.length) pins = [...repos].sort((a, b) => b.stargazerCount - a.stargazerCount).slice(0, 3);
// Keep featured projects visible without displacing or duplicating a GitHub pin.
for (const name of cfg.featured ?? []) {
  const project = repos.find((repo) => repo.name === name);
  if (project && !pins.some((repo) => repo.name === name)) pins.push(project);
}
pins = await Promise.all(pins.map(async (r) => ({ ...r, shot: localCover(r.name) ?? await readmeShot(u.login, r.name) })));
const cal = u.contributionsCollection.contributionCalendar;
const avatar = await avatarDataUri(u.avatarUrl);
const stars = repos.reduce((n, r) => n + r.stargazerCount, 0);
const stats = [
  [String(stars), 'stars earned'],
  [String(u.repositories.totalCount), 'public repos'],
  [String(u.followers.totalCount), 'followers'],
  [compact(cal.totalContributions), 'contributions, 12 mo'],
];
const heading = cfg.heading.replace('{count}', NUMBER_WORDS[pins.length] ?? String(pins.length));

let y = 715;
let body = profileCard(u, avatar, stats);
body += t(X0, 677, heading, { size: 38, weight: 800, fill: P.text, ls: '-2' });
const ROW = 291.5;
pins.forEach((repo, i) => {
  body += projectRow(repo, i, y, u.login.toLowerCase());
  const next = y + ROW;
  if (i < pins.length - 1) body += `<line x1="${X0 + 2}" y1="${y + 268}" x2="${X0 + CW - 2}" y2="${y + 268}" stroke="${P.rule}"/>`;
  y = next;
});
const rule = y - 35;
body += `<line x1="${X0 + 2}" y1="${rule}" x2="${X0 + CW - 2}" y2="${rule}" stroke="${P.rule}"/>`;
const graph = contributions(cal, rule + 52);
body += graph.svg;
const langY = rule + 52 + graph.height + 46;
body += languages(languageMix(repos), langY);
const H = Math.ceil(langY + 140);
const W = X0 + CW + X0;
const desc = `${u.name || u.login}'s GitHub profile: ${stats.map(([n, l]) => `${n} ${l}`).join(', ')}.`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="ti de">
<title id="ti">${esc(u.name || u.login)}</title><desc id="de">${esc(desc)}</desc>
<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0c1511"/><stop offset=".45" stop-color="#0b0f14"/><stop offset="1" stop-color="#0d1118"/></linearGradient></defs>
<rect width="${W}" height="${H}" rx="12" fill="url(#bg)"/>
<g transform="translate(0,-60)">${body}</g>
</svg>
`;
// The reference layout starts its content 127px down; trim 60px of that to the page edge.
const out = svg.replace(`viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"`, `viewBox="0 0 ${W} ${H - 60}" width="${W}" height="${H - 60}"`).replace(`<rect width="${W}" height="${H}"`, `<rect width="${W}" height="${H - 60}"`);

mkdirSync(join(ROOT, 'assets'), { recursive: true });
writeFileSync(join(ROOT, 'assets', 'magazine.svg'), out);
console.log(`wrote assets/magazine.svg (${W}x${H - 60}) for ${u.login}: ${pins.length} projects, ${stars} stars, ${cal.totalContributions} contributions`);
