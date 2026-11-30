#!/usr/bin/env node
// Usage report renderer: <run>/report.json (+ <run>/data.json) -> report.html -> report.pdf
//   node render.mjs <run-folder>
//   node render.mjs selftest
// Zero dependencies. Charts are inline SVG/HTML; the PDF comes from headless Chrome or Edge.
// Works for any product: it knows nothing about where the data came from. Widgets either carry
// their numbers inline (`data`) or point at a table in data.json (`from`), so numbers are not retyped.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Categorical order is fixed and never cycled (it is what keeps neighbours apart for colour-blind readers).
const SERIES = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100'];
const SOFT = '#9ec5f4'; // de-emphasis step of the first hue

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const md = (v) => esc(v).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>'); // the only markup report text may use
const n = (v) => Number(v ?? 0);
const num = (v) => {
  const x = n(v);
  return Math.abs(x) >= 100 || Number.isInteger(x) ? Math.round(x).toLocaleString('en-US') : x.toLocaleString('en-US', { maximumFractionDigits: 1 });
};
const change = (now, before) => {
  if (!n(before)) return '';
  const pct = Math.round((100 * (n(now) - n(before))) / n(before));
  return `${pct > 0 ? '+' : ''}${pct}%`;
};
const dayLabel = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function niceTop(max) {
  const raw = Math.max(max, 1) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const ticks = Math.max(Math.ceil(Math.max(max, 1) / step), 2);
  return { step, ticks, top: step * ticks };
}

// ----- data lookup -----

function matches(row, where = {}) {
  return Object.entries(where).every(([field, want]) => [].concat(want).map(String).includes(String(row[field])));
}

function table(w, data) {
  if (w.data) return w.data;
  const rows = data[w.from];
  if (!Array.isArray(rows)) throw new Error(`widget "${w.title ?? w.type}": data.json has no table "${w.from}"`);
  return rows.filter((row) => matches(row, w.where));
}

// A KPI value is a literal, or { from, field, where } pointing at one cell of data.json.
function cell(ref, data) {
  if (ref === undefined || ref === null || typeof ref !== 'object') return ref;
  const row = table({ ...ref, title: `kpi ${ref.field}` }, data)[0];
  return row?.[ref.field];
}

// Problems that still render but give a wrong or ugly chart. Printed to stderr after the PDF path.
const warnings = new Set();
const warn = (w, message) => warnings.add(`widget "${w.title ?? w.type}": ${message}`);
// A label nobody would see on screen: camelCase/PascalCase, snake_case or kebab-case with no spaces.
// One capital mid-word is allowed, so brand names like "GitHub" pass.
const looksRaw = (label) => /^[A-Za-z0-9]+([_-][A-Za-z0-9]+)+$/.test(label)
  || (/^[A-Za-z0-9]+$/.test(label) && (/^[a-z]+[A-Z]/.test(label) || (label.match(/[a-z0-9][A-Z]/g) ?? []).length >= 2));

// Rows for a ranked widget: [{ label, value, note }], biggest first.
function ranked(w, data, labels) {
  const fill = (template, row) => template.replace(/\{(\w+)\}/g, (_, field) => (row[field] === undefined ? '' : num(row[field]))).replace(/^1 people$/, '1 person');
  const source = table(w, data);
  if (!source.length) warn(w, `no rows${w.where ? ` match where ${JSON.stringify(w.where)}` : ''}`);
  for (const [option, field] of [['label', w.label ?? 'label'], ['value', w.value ?? 'value']]) {
    if (source.length && source.every((row) => row[field] === undefined)) warn(w, `no row has the ${option} field "${field}" (rows have: ${Object.keys(source[0]).join(', ')})`);
  }
  let rows = source.map((row) => ({
    raw: String(row[w.label ?? 'label']),
    value: n(row[w.value ?? 'value']),
    note: w.data ? row.note : w.note ? fill(w.note, row) : '',
  }));
  if (w.exclude) rows = rows.filter((row) => !w.exclude.includes(row.raw));
  if (w.sort !== false) rows.sort((a, b) => b.value - a.value);
  const shown = rows.slice(0, w.top ?? 8).map((row) => ({ ...row, label: labels[row.raw] ?? row.raw }));
  const raw = shown.filter((row) => labels[row.raw] === undefined && looksRaw(row.raw)).map((row) => row.raw);
  if (raw.length) warn(w, `raw ids shown as labels, add them to "labels": ${raw.join(', ')}`);
  return shown;
}

// ----- widgets -----

function bars(w, data, labels) {
  const rows = ranked(w, data, labels);
  const max = Math.max(...rows.map((row) => row.value), 1);
  const strong = w.highlight ? [].concat(w.highlight) : null;
  return `<div class="bars">${rows.map((row) => `
    <span class="bl">${esc(row.label)}</span>
    <span class="bt"><i style="width:${Math.max((100 * row.value) / max, 0.6).toFixed(1)}%;background:${strong && !strong.includes(row.raw) ? SOFT : SERIES[0]}"></i></span>
    <span class="bv">${num(row.value)}${esc(w.unit ?? '')}</span>
    <span class="bn">${esc(row.note ?? '')}</span>`).join('')}
  </div>`;
}

// One axis only. Series come from `series: [{ field, name }]`, or from pivoting `group` (max 4, in the order given by `only`).
function line(w, data, labels) {
  const rows = table(w, data);
  const days = [...new Set(rows.map((row) => String(row[w.x])))].sort();
  let series;
  if (w.group) {
    const keys = (w.only ?? [...new Set(rows.map((row) => String(row[w.group])))]).slice(0, SERIES.length);
    series = keys.map((key) => ({
      name: labels[key] ?? key,
      values: days.map((day) => n(rows.find((row) => String(row[w.x]) === day && String(row[w.group]) === key)?.[w.value])),
    }));
  } else {
    series = w.series.slice(0, SERIES.length).map((s) => ({
      name: s.name,
      values: days.map((day) => n(rows.find((row) => String(row[w.x]) === day)?.[s.field])),
    }));
  }
  const W = w.span === 1 ? 350 : 726, H = 190, left = 34, right = 14, topPad = 12, bottom = 24;
  const { step, ticks: steps, top } = niceTop(Math.max(...series.flatMap((s) => s.values)));
  const x = (i) => left + (i * (W - left - right)) / Math.max(days.length - 1, 1);
  const y = (v) => topPad + (H - topPad - bottom) * (1 - v / top);
  const grid = Array.from({ length: steps + 1 }, (_, t) => t).map((t) => `<line x1="${left}" x2="${W - right}" y1="${y(t * step)}" y2="${y(t * step)}" class="${t ? 'grid' : 'base'}"/><text x="${left - 6}" y="${y(t * step) + 3.5}" class="tick" text-anchor="end">${num(t * step)}</text>`).join('');
  const every = Math.ceil(days.length / (w.span === 1 ? 4 : 8));
  const ticks = days.map((day, i) => (i % every === 0 ? `<text x="${x(i)}" y="${H - 6}" class="tick" text-anchor="middle">${esc(dayLabel(day))}</text>` : '')).join('');
  const paths = series.map((s, k) => {
    const pts = s.values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const area = series.length === 1 ? `<polygon points="${left},${y(0)} ${pts} ${x(days.length - 1)},${y(0)}" fill="${SERIES[k]}" opacity="0.10"/>` : '';
    return `${area}<polyline points="${pts}" fill="none" stroke="${SERIES[k]}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${x(days.length - 1)}" cy="${y(s.values.at(-1))}" r="4" fill="${SERIES[k]}" stroke="#fff" stroke-width="2"/>`;
  }).join('');
  // A single series is named by the title; label only its peak. Two or more get a legend.
  let extra = '';
  if (series.length === 1) {
    const peak = series[0].values.indexOf(Math.max(...series[0].values));
    extra = `<text x="${x(peak)}" y="${y(series[0].values[peak]) - 7}" class="pt" text-anchor="${peak > days.length - 3 ? 'end' : 'middle'}">${num(series[0].values[peak])}</text>`;
  }
  const legend = series.length > 1 ? `<div class="legend">${series.map((s, k) => `<span><i style="background:${SERIES[k]}"></i>${esc(s.name)}</span>`).join('')}</div>` : '';
  return `${legend}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(w.title)}">${grid}${ticks}${paths}${extra}</svg>`;
}

// Small multiples: one card per group with its total and a trend. Each trend is on its own scale (said in the caption).
function sparks(w, data, labels) {
  const rows = table(w, data);
  const days = [...new Set(rows.map((row) => String(row[w.x])))].sort();
  const groups = new Map();
  for (const row of rows) {
    const key = String(row[w.group]);
    if (w.exclude?.includes(key)) continue;
    const g = groups.get(key) ?? groups.set(key, { key, byDay: {}, total: 0, also: 0 }).get(key);
    g.byDay[String(row[w.x])] = n(row[w.value]);
    g.total += n(row[w.value]);
    if (w.also) g.also += n(row[w.also.field]);
  }
  const picked = (w.only ? w.only.map((key) => groups.get(key)).filter(Boolean) : [...groups.values()].sort((a, b) => b.total - a.total)).slice(0, w.top ?? 8);
  const W = 160, H = 40;
  return `<div class="sparks">${picked.map((g) => {
    const values = days.map((day) => g.byDay[day] ?? 0);
    const max = Math.max(...values, 1);
    const pts = values.map((v, i) => `${((i * W) / Math.max(days.length - 1, 1)).toFixed(1)},${(H - 3 - (v / max) * (H - 8)).toFixed(1)}`).join(' ');
    return `<div class="spark"><span class="sl">${esc(labels[g.key] ?? g.key)}</span><b>${num(g.total)}</b><span class="su">${esc(w.unit ?? '')}${w.also ? ` · ${num(g.also)} ${esc(w.also.unit)}` : ''}</span>
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polygon points="0,${H} ${pts} ${W},${H}" fill="${SERIES[0]}" opacity="0.10"/><polyline points="${pts}" fill="none" stroke="${SERIES[0]}" stroke-width="1.6" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg></div>`;
  }).join('')}</div>`;
}

// One whole split into parts (at most 4). The share is printed inside a block only where it fits.
function split(w, data, labels) {
  const parts = table(w, data).length;
  if (parts > SERIES.length) warn(w, `split has ${parts} parts but draws ${SERIES.length}; the smallest are dropped, add them up first`);
  const rows = ranked({ ...w, top: SERIES.length }, data, labels);
  const total = rows.reduce((sum, row) => sum + row.value, 0) || 1;
  const share = (row) => Math.round((100 * row.value) / total);
  return `<div class="split">${rows.map((row, k) => `<i style="flex:${row.value};background:${SERIES[k]};color:${k === 3 ? '#0b0b0b' : '#fff'}">${share(row) >= 9 ? `${share(row)}%` : ''}</i>`).join('')}</div>
  <div class="legend">${rows.map((row, k) => `<span><i style="background:${SERIES[k]}"></i>${esc(row.label)} <b>${num(row.value)}</b>${share(row) < 9 ? ` (${share(row)}%)` : ''}${row.note ? ` <em>${esc(row.note)}</em>` : ''}</span>`).join('')}</div>`;
}

const stats = (w) => `<div class="stats">${w.items.map((item) => `<div><b>${esc(item.value)}</b><span>${md(item.label)}</span>${item.note ? `<em>${md(item.note)}</em>` : ''}</div>`).join('')}</div>`;

const grid = (w) => `<table><thead><tr>${w.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${w.rows.map((row) => `<tr>${row.map((c) => `<td>${md(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

const WIDGETS = { bars, line, sparks, split, stats, table: grid };

const isFull = (w) => w.span !== 1 || w.type === 'sparks' || w.type === 'stats';

function widget(w, data, labels) {
  const draw = WIDGETS[w.type];
  if (!draw) throw new Error(`unknown widget type "${w.type}" (use ${Object.keys(WIDGETS).join(', ')})`);
  const full = isFull(w);
  return `<figure class="w${full ? ' full' : ''}"><h3>${md(w.title)}</h3>${w.takeaway ? `<p class="take">${md(w.takeaway)}</p>` : ''}${draw(w, data, labels)}${w.caption ? `<figcaption>${md(w.caption)}</figcaption>` : ''}</figure>`;
}

// ----- proposals -----

const LEVELS = { low: 1, small: 1, medium: 2, high: 3, large: 3 };
const dots = (level) => `<span class="dots">${[1, 2, 3].map((i) => `<i class="${i <= (LEVELS[level] ?? 0) ? 'on' : ''}"></i>`).join('')}</span>`;

// Impact against effort, every proposal by its number. Top left is what to do first.
function priorityMap(proposals) {
  const cellAt = (impact, effort) => proposals.map((p, i) => (LEVELS[p.impact] === impact && LEVELS[p.effort] === effort ? `<b>${i + 1}</b>` : '')).join('');
  return `<figure class="w full"><h3>Where to start</h3><p class="take">Each number is a proposal below. Top left is high impact for little work.</p>
  <div class="map"><span class="ax y">Impact</span>
    ${[3, 2, 1].map((impact) => `<span class="rl">${['', 'Low', 'Medium', 'High'][impact]}</span>${[1, 2, 3].map((effort) => `<div class="${impact === 3 && effort === 1 ? 'first' : ''}">${cellAt(impact, effort)}</div>`).join('')}`).join('')}
    <span></span><span class="cl">Small</span><span class="cl">Medium</span><span class="cl">Large</span>
    <span class="ax x">Effort</span></div></figure>`;
}

const proposal = (p, i) => `<article class="prop"><div class="ph"><span class="pn">${i + 1}</span><h3>${md(p.title)}</h3>
  <span class="chips"><span>Impact ${dots(p.impact)}</span><span>Effort ${dots(p.effort)}</span><span>Confidence ${dots(p.confidence)}</span></span></div>
  <div class="pb"><div><h4>What we see</h4><p>${md(p.problem)}</p><p class="ev">${md(p.evidence)}</p>${p.who ? `<p class="who"><b>Helps:</b> ${md(p.who)}</p>` : ''}</div>
  <div><h4>What to build</h4><ol>${[].concat(p.how).map((step) => `<li>${md(step)}</li>`).join('')}</ol>${p.measure ? `<p class="who"><b>We will know it worked when:</b> ${md(p.measure)}</p>` : ''}</div></div></article>`;

// ----- page -----

const CSS = `
@page { size: Letter; margin: 13mm 12mm; }
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font: 9.5pt/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: #0b0b0b; margin: 0; background: #fff; }
p { margin: 0 0 5pt; } em { font-style: normal; color: #898781; }
.cover { border-top: 4pt solid #2a78d6; padding-top: 11pt; }
.eyebrow { font-size: 8pt; letter-spacing: .08em; text-transform: uppercase; color: #52514e; }
h1 { font-size: 25pt; line-height: 1.12; margin: 3pt 0 4pt; letter-spacing: -.01em; }
.scope { color: #52514e; font-size: 9pt; }
.headline { font-size: 13.5pt; line-height: 1.35; margin: 12pt 0 12pt; max-width: 165mm; }
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(0, 1fr)); gap: 7pt; }
.kpi { border: .75pt solid #e1e0d9; border-radius: 6pt; padding: 8pt 9pt 7pt; background: #fcfcfb; }
.kpi span { display: block; font-size: 8pt; color: #52514e; } .kpi b { display: block; font-size: 19pt; font-weight: 600; line-height: 1.2; }
.kpi em { font-size: 7.5pt; } .kpi .up { color: #006300; } .kpi .down { color: #d03b3b; }
.findings { margin: 13pt 0 0; padding: 0; list-style: none; counter-reset: f; display: grid; gap: 5pt; }
.findings li { counter-increment: f; padding-left: 19pt; position: relative; }
.findings li::before { content: counter(f); position: absolute; left: 0; top: 1pt; width: 13pt; height: 13pt; border-radius: 50%; background: #0b0b0b; color: #fff; font-size: 7.5pt; font-weight: 600; text-align: center; line-height: 13pt; }
section { margin-top: 17pt; } .keep { break-inside: avoid; } .keep + .grid { margin-top: 9pt; }
h2 { font-size: 14pt; margin: 0 0 3pt; break-after: avoid; } h2 span { color: #898781; font-weight: 400; margin-right: 6pt; }
.lead { color: #52514e; max-width: 170mm; margin-bottom: 8pt; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 9pt; }
.w { margin: 0; border: .75pt solid #e1e0d9; border-radius: 6pt; padding: 10pt 11pt; background: #fcfcfb; break-inside: avoid; } .w.full { grid-column: 1 / -1; }
h3 { font-size: 10.5pt; margin: 0 0 1pt; break-after: avoid; } .take { color: #52514e; font-size: 8.5pt; margin-bottom: 7pt; }
figcaption { color: #898781; font-size: 7.5pt; margin-top: 6pt; }
.bars { display: grid; grid-template-columns: minmax(70pt, max-content) 1fr auto auto; column-gap: 7pt; row-gap: 5pt; align-items: center; font-size: 8.5pt; }
.bl { overflow-wrap: anywhere; max-width: 150pt; } .bt { height: 10pt; } .bt i { display: block; height: 100%; border-radius: 0 4px 4px 0; }
.bv { font-weight: 600; text-align: right; font-variant-numeric: tabular-nums; } .bn { color: #898781; font-size: 7.5pt; white-space: nowrap; }
svg { display: block; width: 100%; height: auto; } .grid line, line.grid { stroke: #e1e0d9; stroke-width: 1; } line.base { stroke: #c3c2b7; stroke-width: 1; }
text.tick { font-size: 8px; fill: #898781; font-variant-numeric: tabular-nums; } text.pt { font-size: 9px; font-weight: 600; fill: #0b0b0b; }
.legend { display: flex; flex-wrap: wrap; gap: 3pt 12pt; font-size: 8pt; color: #52514e; margin: 0 0 5pt; } .legend i { display: inline-block; width: 8pt; height: 8pt; border-radius: 2pt; margin-right: 4pt; vertical-align: -1pt; } .legend b { color: #0b0b0b; }
.split { display: flex; gap: 2px; height: 21pt; margin-bottom: 7pt; } .split i { border-radius: 4px; font-style: normal; font-size: 8pt; font-weight: 600; padding: 4pt 0 0 5pt; min-width: 2px; overflow: visible; white-space: nowrap; }
.sparks { display: grid; grid-template-columns: repeat(4, 1fr); gap: 7pt; } .spark { border: .75pt solid #e1e0d9; border-radius: 5pt; padding: 6pt 7pt 0; background: #fff; overflow: hidden; }
.spark .sl { display: block; font-size: 8pt; color: #52514e; } .spark b { font-size: 13pt; font-weight: 600; } .spark .su { font-size: 7.5pt; color: #898781; margin-left: 3pt; } .spark svg { height: 26pt; margin: 2pt -7pt 0; width: calc(100% + 14pt); }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(0, 1fr)); gap: 12pt; } .stats b { display: block; font-size: 17pt; font-weight: 600; line-height: 1.2; } .stats span { display: block; font-size: 8.5pt; } .stats em { display: block; font-size: 7.5pt; margin-top: 1pt; }
table { width: 100%; border-collapse: collapse; font-size: 8.5pt; } th { text-align: left; color: #52514e; font-weight: 600; border-bottom: .75pt solid #c3c2b7; padding: 2pt 6pt 3pt 0; } td { border-bottom: .5pt solid #e1e0d9; padding: 3pt 6pt 3pt 0; vertical-align: top; } tr:last-child td { border-bottom: 0; }
.map { display: grid; grid-template-columns: 34pt 44pt repeat(3, 1fr); gap: 3pt; align-items: stretch; font-size: 8pt; color: #52514e; }
.map > div { min-height: 30pt; background: #f1f0ec; border-radius: 4pt; padding: 5pt; display: flex; flex-wrap: wrap; gap: 4pt; align-content: center; } .map > div.first { background: #cde2fb; }
.map b, .pn { display: inline-block; width: 16pt; height: 16pt; border-radius: 50%; background: #0b0b0b; color: #fff; font-size: 8.5pt; font-weight: 600; text-align: center; line-height: 16pt; flex: none; }
.map .rl { grid-column: 2; align-self: center; } .map .ax.y { grid-row: 1 / span 3; grid-column: 1; align-self: center; font-weight: 600; } .map .cl { text-align: center; } .map .ax.x { grid-column: 3 / -1; text-align: center; font-weight: 600; }
.map > span:nth-last-child(5) { grid-column: 1 / span 2; }
.prop { border: .75pt solid #e1e0d9; border-radius: 6pt; margin-top: 9pt; break-inside: avoid; background: #fff; overflow: hidden; }
.ph { display: flex; align-items: center; gap: 8pt; padding: 8pt 11pt; background: #fcfcfb; border-bottom: .75pt solid #e1e0d9; } .ph h3 { flex: 1; font-size: 11pt; margin: 0; }
.chips { display: flex; gap: 10pt; font-size: 7.5pt; color: #52514e; white-space: nowrap; } .dots i { display: inline-block; width: 5pt; height: 5pt; border-radius: 50%; border: .75pt solid #898781; margin-left: 1.5pt; } .dots i.on { background: #0b0b0b; border-color: #0b0b0b; }
.pb { display: grid; grid-template-columns: 1fr 1fr; gap: 14pt; padding: 9pt 11pt 8pt; } h4 { font-size: 7.5pt; letter-spacing: .07em; text-transform: uppercase; color: #898781; margin: 0 0 3pt; }
.ev { color: #52514e; font-size: 8.5pt; border-left: 2pt solid #2a78d6; padding-left: 7pt; } .who { font-size: 8.5pt; color: #52514e; } ol { margin: 0 0 5pt; padding-left: 14pt; } li { margin-bottom: 2pt; }
.foot { margin-top: 16pt; padding-top: 7pt; border-top: .75pt solid #e1e0d9; color: #898781; font-size: 7.5pt; } .foot ul { margin: 3pt 0 0; padding-left: 12pt; }
`;

function buildHtml(report, data = {}) {
  const labels = report.labels ?? {};
  const kpis = (report.kpis ?? []).map((k) => {
    const value = cell(k.value, data);
    const delta = k.prev === undefined ? '' : change(value, cell(k.prev, data));
    const good = delta.startsWith('+') === (k.upIsGood !== false);
    return `<div class="kpi"><span>${esc(k.label)}</span><b>${typeof value === 'string' && Number.isNaN(Number(value)) ? esc(value) : num(value)}${esc(k.unit ?? '')}</b><em>${delta ? `<span class="${Math.abs(parseInt(delta, 10)) < 5 ? '' : good ? 'up' : 'down'}" style="display:inline">${delta}</span> vs previous period` : esc(k.note ?? '')}</em></div>`;
  }).join('');
  let count = 0;
  // A heading must never be left at the foot of a page: it is kept in one unbreakable block with its lead and first row of widgets.
  const firstRow = (ws) => ws.slice(0, ws.length > 1 && !isFull(ws[0]) && !isFull(ws[1]) ? 2 : 1);
  const rest = (ws, d, l) => { const more = ws.slice(firstRow(ws).length); return more.length ? `<div class="grid">${more.map((w) => widget(w, d, l)).join('')}</div>` : ''; };
  const sections = (report.sections ?? []).map((s) => `<section><div class="keep"><h2><span>${String(++count).padStart(2, '0')}</span>${md(s.title)}</h2>${s.lead ? `<p class="lead">${md(s.lead)}</p>` : ''}<div class="grid">${firstRow(s.widgets ?? []).map((w) => widget(w, data, labels)).join('')}</div></div>${rest(s.widgets ?? [], data, labels)}</section>`).join('');
  const proposals = report.proposals?.length
    ? `<section><div class="keep"><h2><span>${String(++count).padStart(2, '0')}</span>What to improve, and how</h2>${report.proposalsLead ? `<p class="lead">${md(report.proposalsLead)}</p>` : ''}<div class="grid">${priorityMap(report.proposals)}</div></div>${report.proposals.map(proposal).join('')}</section>`
    : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(report.title)}</title><style>${CSS}</style></head><body>
<header class="cover"><div class="eyebrow">${esc(report.product ?? 'Usage report')} · ${esc(report.period ?? '')}</div><h1>${md(report.title)}</h1>
<p class="scope">${md(report.scope ?? '')}</p><p class="headline">${md(report.headline ?? '')}</p><div class="kpis">${kpis}</div>
${report.findings?.length ? `<ol class="findings">${report.findings.map((f) => `<li>${md(f)}</li>`).join('')}</ol>` : ''}</header>
${sections}${proposals}
<footer class="foot">${md(report.method ?? '')}${report.gaps?.length ? `<br><b>What this report cannot see:</b><ul>${report.gaps.map((g) => `<li>${md(g)}</li>`).join('')}</ul>` : ''}</footer>
</body></html>`;
}

function findBrowser() {
  const found = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].find((path) => path && existsSync(path));
  if (!found) throw new Error('No Chrome or Edge found. Set CHROME_PATH to a Chromium-based browser.');
  return found;
}

// Windows has a PDF rasteriser built in (Windows.Data.Pdf); it needs Windows PowerShell 5.1, not pwsh.
const WINDOWS_PDF_TO_PNG = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$ext = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
$asOp = $ext | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } | Select-Object -First 1
$asAct = $ext | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
function Wait-Op($op, $type) { $t = $asOp.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(); $t.Result }
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
[void][Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$file = Wait-Op ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:UA_PDF)) ([Windows.Storage.StorageFile])
$doc = Wait-Op ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
for ($i = 0; $i -lt $doc.PageCount; $i++) {
  $page = $doc.GetPage($i)
  $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
  $asAct.Invoke($null, @($page.RenderToStreamAsync($stream))).Wait()
  $in = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream.GetInputStreamAt(0))
  $out = [System.IO.File]::Create((Join-Path $env:UA_OUT ('page-{0}.png' -f ($i + 1))))
  $in.CopyTo($out); $out.Close(); $page.Dispose()
}`;

// One PNG per PDF page, so the pages can be looked at without a PDF viewer. Returns the files written.
function pageImages(pdfPath, dir) {
  const pages = () => readdirSync(dir).filter((name) => /^page-\d+\.png$/.test(name)).sort((a, b) => parseInt(a.slice(5), 10) - parseInt(b.slice(5), 10));
  for (const old of pages()) unlinkSync(join(dir, old)); // a shorter report must not leave stale pages behind
  const poppler = spawnSync('pdftoppm', ['-png', '-r', '80', pdfPath, join(dir, 'page')], { encoding: 'utf8' });
  if ((poppler.error || poppler.status !== 0) && process.platform === 'win32') {
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS_PDF_TO_PNG, 'utf16le').toString('base64')],
      { encoding: 'utf8', env: { ...process.env, UA_PDF: pdfPath, UA_OUT: dir } });
  }
  return pages().map((name) => join(dir, name));
}

function render(dirArg) {
  const dir = resolve(dirArg);
  const reportPath = join(dir, 'report.json');
  if (!existsSync(reportPath)) throw new Error(`No report.json in ${dir}. Write it first (see SKILL.md, "Write report.json").`);
  const dataPath = join(dir, 'data.json');
  const html = buildHtml(JSON.parse(readFileSync(reportPath, 'utf8')), existsSync(dataPath) ? JSON.parse(readFileSync(dataPath, 'utf8')) : {});
  const htmlPath = join(dir, 'report.html');
  const pdfPath = join(dir, 'report.pdf');
  writeFileSync(htmlPath, html);
  const result = spawnSync(findBrowser(), ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', `--print-to-pdf=${pdfPath}`, pathToFileURL(htmlPath).href], { encoding: 'utf8' });
  if (result.error || !existsSync(pdfPath)) throw new Error(`PDF render failed: ${result.error?.message ?? result.stderr}`);
  console.log(pdfPath);
  const images = pageImages(pdfPath, dir);
  if (images.length) console.log(`${images.length} pages to look at: ${join(dir, 'page-1.png')} ... page-${images.length}.png`);
  else warnings.add('could not make page images (needs pdftoppm from poppler, or Windows); open report.pdf yourself to check the pages');
  for (const message of warnings) console.error(`warning: ${message}`);
}

function selftest() {
  assert.deepEqual(niceTop(19), { step: 5, ticks: 4, top: 20 });
  assert.deepEqual(niceTop(11), { step: 5, ticks: 3, top: 15 });
  assert.deepEqual(niceTop(1500), { step: 500, ticks: 3, top: 1500 });
  assert.equal(ranked({ from: 't', label: 'a', value: 'v', note: '{u} people' }, { t: [{ a: 'x', v: 1, u: 1 }] }, {})[0].note, '1 person');
  assert.equal(change('15', '10'), '+50%');
  assert.equal(change('5', '0'), '');
  const data = {
    overview: [{ users: '50', users_prev: '40' }],
    tabs: [{ tab: 'search', clicks: '2400', users: '10' }, { tab: 'export', clicks: '180', users: '7' }, { tab: 'setup', clicks: '9999', users: '1' }],
    daily: [{ day: '2026-11-01', users: '9' }, { day: '2026-11-02', users: '19' }],
  };
  assert.equal(cell({ from: 'overview', field: 'users' }, data), '50');
  assert.deepEqual(ranked({ from: 'tabs', label: 'tab', value: 'clicks', note: '{users} people', exclude: ['setup'] }, data, { search: 'Search' }),
    [{ raw: 'search', value: 2400, note: '10 people', label: 'Search' }, { raw: 'export', value: 180, note: '7 people', label: 'export' }]);
  assert.throws(() => table({ from: 'nope', title: 'x' }, data), /no table "nope"/);
  const html = buildHtml({
    title: 'T', kpis: [{ label: 'People', value: { from: 'overview', field: 'users' }, prev: { from: 'overview', field: 'users_prev' } }],
    sections: [{ title: 'S', widgets: [
      { type: 'bars', title: '<Clicks>', from: 'tabs', label: 'tab', value: 'clicks', top: 2 },
      { type: 'line', title: 'L', from: 'daily', x: 'day', series: [{ field: 'users', name: 'People' }] },
      { type: 'split', title: 'P', data: [{ label: 'a', value: 3 }, { label: 'b', value: 1 }] },
    ] }],
    proposals: [{ title: 'Do **it**', problem: 'p', evidence: 'e', how: ['one'], impact: 'high', effort: 'small', confidence: 'medium' }],
  }, data);
  assert.ok(html.includes('&lt;Clicks&gt;') && html.includes('+25%') && html.includes('75%') && html.includes('Do <b>it</b>'));
  assert.ok(html.includes('<div class="first"><b>1</b></div>'), 'high impact, small effort lands in the do-first cell');
  assert.ok(html.indexOf('9,999') < html.indexOf('2,400'), 'bars are ranked biggest first');
  assert.equal(warnings.size, 0, [...warnings].join('; '));
  split({ title: 'W', from: 'tabs', label: 'tab', value: 'nope' }, { tabs: [1, 2, 3, 4, 5].map((i) => ({ tab: `SomeRawId${i}Here`, clicks: i })) }, {});
  const said = [...warnings].join('\n');
  assert.match(said, /no row has the value field "nope" \(rows have: tab, clicks\)/);
  assert.match(said, /split has 5 parts but draws 4/);
  assert.match(said, /raw ids shown as labels.*SomeRawId1Here/);
  assert.ok(!looksRaw('Team settings') && !looksRaw('export') && !looksRaw('GitHub') && looksRaw('team-settings') && looksRaw('user_count'));
  assert.match(html, /<div class="keep"><h2>.*?<.h2><div class="grid"><figure/s, 'a section heading is kept with its first widget');
  console.log('selftest ok');
}

const arg = process.argv[2];
try {
  if (arg === 'selftest') selftest();
  else if (arg) render(arg);
  else throw new Error('usage: render.mjs <run-folder> | selftest');
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
