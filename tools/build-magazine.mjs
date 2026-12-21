#!/usr/bin/env node
// Renders assets/magazine.svg, the profile README, from live GitHub data.
//
// Project order, descriptions and cover files live in magazine.json.
// Token: GITHUB_TOKEN, else `gh auth token`. The Actions token sees public data
// only, which is what the page reports ("public repos").

import { createHash } from 'node:crypto';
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
    nodes{name stargazerCount primaryLanguage{name color} languages(first:10,orderBy:{field:SIZE,direction:DESC}){edges{size node{name color}}}}}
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
function compact(n) {
  if (n < 1000) return String(n);
  return `${(n / 1000).toFixed(1)}k`;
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
const X0 = 68, CW = 843; // content column in the reference layout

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
const pins = cfg.projects.map(project => {
  const repo = repos.find(r => r.name === project.name);
  if (!repo) throw new Error(`Missing public repository: ${project.name}`);
  return { ...repo, ...project, shot: localCover(project.cover) };
});
const cal = u.contributionsCollection.contributionCalendar;
const avatar = await avatarDataUri(u.avatarUrl);
const stars = repos.reduce((n, r) => n + r.stargazerCount, 0);
const stats = [
  [String(stars), 'stars earned'],
  [String(u.repositories.totalCount), 'public repos'],
  [String(u.followers.totalCount), 'followers'],
  [compact(cal.totalContributions), 'contributions, 12 mo'],
];
// Separate linked images share one gradient in page coordinates.
const width = 979, top = 560, row = 292;
const graph = contributions(cal, 52);
const langY = 52 + graph.height + 46;
const footer = top + pins.length * row;
const height = footer + Math.ceil(langY + 108);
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
  const path = `assets/${file}.svg`;
  writeFileSync(join(ROOT, path), svg);
  // Invalidate cached profile images only when their contents change.
  const version = createHash('sha256').update(svg).digest('hex').slice(0, 12);
  links.push(`<a href="${target}"><img src="https://raw.githubusercontent.com/${u.login}/${u.login}/main/${path}?v=${version}" alt="${esc(alt)}" width="100%" align="left"></a>`);
}

mkdirSync(join(ROOT, 'assets'), { recursive: true });
section('magazine', u.url, `${u.name}. ${u.bio}. ${stats.map(([n,l]) => n + ' ' + l).join(', ')}.`,
  0, top, `<g transform="translate(0,-60)">${profileCard(u, avatar, stats)}</g>`);
pins.forEach((repo, i) => {
  section(repo.name, `${u.url}/${repo.name}`, `${repo.title || repo.name}. ${repo.description}`,
    top + i * row, row, (i ? rule : '') + projectRow(repo, i, 26, u.login.toLowerCase()));
});
const langs = languageMix(repos);
section('activity', u.url, `${cal.totalContributions} contributions in the last year. ${langs.map(l => l.name + ' ' + l.pct + '%').join(', ')}.`,
  footer, height - footer, rule + graph.svg + languages(langs, langY));
writeFileSync(join(ROOT, 'README.md'), links.join('\n') + '\n<br clear="all">\n');
console.log(`Built ${pins.length} project links for ${u.login}, ${cal.totalContributions} contributions`);
