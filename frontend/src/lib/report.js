// Data-log exports: CSV of every 1 Hz row, and a PDF report of a time window.
import { api } from './api';
import { postureOf, TIERS } from '../postures';

export const RANGES = [5, 15, 30, 60];

const COLUMNS = [
  ['time', (r) => new Date(r.t).toISOString()],
  ['mode', (r) => r.mode],
  ['sitting', (r) => (r.sitting ? 1 : 0)],
  ['posture', (r) => r.posture],
  ['posture_name', (r) => postureOf(r.posture).name],
  ['confidence', (r) => r.confidence],
  ['score', (r) => r.score],
  ['total_load', (r) => r.total],
  ['contact_cells', (r) => r.contact],
  ['balance_lr_pct', (r) => r.balanceLR],
  ['balance_fb_pct', (r) => r.balanceFB],
  ['cop_x', (r) => r.copX],
  ['cop_y', (r) => r.copY],
  ['back_total', (r) => r.backTotal],
  ['back_touching', (r) => (r.backTouching == null ? '' : r.backTouching ? 1 : 0)],
];

/** Rows (and alerts) for the last `minutes`, from the server log; falls back to what this tab holds. */
export async function fetchLog(minutes, localRows = [], localAlerts = []) {
  try {
    return await api(`/api/log?minutes=${minutes}`);
  } catch {
    const since = Date.now() - minutes * 60_000;
    return {
      minutes, rows: localRows.filter((r) => r.t >= since),
      alerts: localAlerts.filter((a) => a.at >= since).reverse(),
    };
  }
}

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/^(\d{8})/, '$1-');

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const csvCell = (v) => {
  if (v == null) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function exportCSV(rows, minutes) {
  const lines = [COLUMNS.map(([h]) => h).join(',')];
  for (const r of rows) lines.push(COLUMNS.map(([, f]) => csvCell(f(r))).join(','));
  download(new Blob([lines.join('\n')], { type: 'text/csv' }), `posture-log-${minutes}min-${stamp()}.csv`);
}

/* ── summary maths ── */

export function summarize(rows) {
  const seated = rows.filter((r) => r.sitting);
  const scores = seated.map((r) => r.score).filter((s) => typeof s === 'number');
  const good = seated.filter((r) => postureOf(r.posture).tier === 'good').length;
  const by = {};
  for (const r of seated) by[r.posture] = (by[r.posture] ?? 0) + 1;
  const mix = Object.entries(by).sort((a, b) => b[1] - a[1])
    .map(([key, n]) => ({ key, n, pct: seated.length ? (100 * n) / seated.length : 0 }));
  let switches = 0;
  for (let i = 1; i < seated.length; i++) if (seated[i].posture !== seated[i - 1].posture) switches++;
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  return {
    rows: rows.length,
    seatedS: seated.length,
    uprightPct: seated.length ? (100 * good) / seated.length : null,
    avgScore: avg(scores),
    minScore: scores.length ? Math.min(...scores) : null,
    avgLR: avg(seated.map((r) => r.balanceLR ?? 0)),
    avgFB: avg(seated.map((r) => r.balanceFB ?? 0)),
    switches,
    mix,
  };
}

/** Average rows into `stepS`-second buckets for the PDF table. */
function bucket(rows, stepS) {
  const out = [];
  let cur = null;
  for (const r of rows) {
    const k = Math.floor(r.t / (stepS * 1000));
    if (!cur || cur.k !== k) { cur = { k, t: r.t, list: [] }; out.push(cur); }
    cur.list.push(r);
  }
  return out.map(({ t, list }) => {
    const seated = list.filter((r) => r.sitting);
    const by = {};
    for (const r of seated) by[r.posture] = (by[r.posture] ?? 0) + 1;
    const top = Object.entries(by).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'empty_seat';
    const avg = (f) => (seated.length ? seated.reduce((s, r) => s + (f(r) ?? 0), 0) / seated.length : null);
    return { t, posture: top, sitting: seated.length > 0, score: avg((r) => r.score),
      confidence: avg((r) => r.confidence), lr: avg((r) => r.balanceLR), fb: avg((r) => r.balanceFB),
      total: avg((r) => r.total) };
  });
}

/* ── PDF ── */

const NAVY = [30, 42, 59], BLUE = [15, 118, 110], SKY = [124, 92, 219], PALE = [240, 237, 230], MUTED = [102, 112, 133];
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hhmm = (t, sec = false) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(sec ? { second: '2-digit' } : {}) });
const fmt = (v, d = 0, suf = '') => (v == null || Number.isNaN(v) ? '—' : `${v.toFixed(d)}${suf}`);
const mins = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s)} s`);

export async function exportPDF({ rows, alerts = [], minutes, mode, source }) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth(), M = 14;
  const s = summarize(rows);
  const from = rows[0]?.t ?? Date.now() - minutes * 60_000, to = rows.at(-1)?.t ?? Date.now();

  // Header band
  doc.setFillColor(...NAVY); doc.rect(0, 0, W, 30, 'F');
  doc.setFillColor(...SKY); doc.rect(0, 30, W, 1.2, 'F');
  doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(17);
  doc.text('PostureGuard — Session report', M, 14);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5);
  doc.text(`${new Date(from).toLocaleDateString()}  ·  ${hhmm(from)} – ${hhmm(to)}  ·  last ${minutes} min`, M, 22);
  doc.text(`Mat: ${mode ?? '—'}   Source: ${source ?? '—'}`, W - M, 22, { align: 'right' });

  // Summary tiles
  const tiles = [
    ['Seated', mins(s.seatedS)],
    ['Upright', fmt(s.uprightPct, 0, '%')],
    ['Avg score', fmt(s.avgScore, 0)],
    ['Lowest score', fmt(s.minScore, 0)],
    ['Alerts', String(alerts.length)],
    ['Posture changes', String(s.switches)],
  ];
  let y = 38;
  const tw = (W - 2 * M - 5 * 3) / 6;
  tiles.forEach(([label, val], i) => {
    const x = M + i * (tw + 3);
    doc.setFillColor(...PALE); doc.roundedRect(x, y, tw, 18, 2, 2, 'F');
    doc.setTextColor(...MUTED); doc.setFontSize(7.5); doc.text(label.toUpperCase(), x + 3, y + 6);
    doc.setTextColor(...NAVY); doc.setFont('helvetica', 'bold'); doc.setFontSize(12.5); doc.text(val, x + 3, y + 14);
    doc.setFont('helvetica', 'normal');
  });
  y += 26;

  if (!rows.length) {
    doc.setTextColor(...MUTED); doc.setFontSize(11);
    doc.text('No data was recorded in this period. Keep the app connected to the mat and try again.', M, y + 4);
    doc.save(`posture-report-${minutes}min-${stamp()}.pdf`);
    return;
  }

  // Score chart
  doc.setTextColor(...NAVY); doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
  doc.text('Posture score over time', M, y); doc.setFont('helvetica', 'normal');
  y += 4;
  const cx = M + 8, cw = W - 2 * M - 8, ch = 42;
  doc.setDrawColor(230, 225, 215); doc.setLineWidth(0.2);
  doc.setFontSize(7); doc.setTextColor(...MUTED);
  for (const v of [0, 50, 100]) {
    const yy = y + ch - (v / 100) * ch;
    doc.line(cx, yy, cx + cw, yy); doc.text(String(v), cx - 2, yy + 1, { align: 'right' });
  }
  const span = Math.max(1, to - from);
  const X = (t) => cx + ((t - from) / span) * cw, Y = (v) => y + ch - (Math.max(0, Math.min(100, v)) / 100) * ch;
  // Tier ribbon under the chart: colour of each row's posture
  for (const r of rows) {
    const tier = r.sitting ? postureOf(r.posture).tier : 'idle';
    doc.setFillColor(...hex(TIERS[tier]?.color ?? '#E2DDD2'));
    doc.rect(X(r.t), y + ch + 1.5, Math.max(0.3, cw / rows.length + 0.1), 2.2, 'F');
  }
  doc.setDrawColor(...BLUE); doc.setLineWidth(0.5);
  let prev = null;
  for (const r of bucket(rows, Math.max(1, Math.round(span / 1000 / 240)))) {
    if (r.score == null) { prev = null; continue; }
    const p = [X(r.t), Y(r.score)];
    if (prev) doc.line(prev[0], prev[1], p[0], p[1]);
    prev = p;
  }
  doc.setTextColor(...MUTED);
  doc.text(hhmm(from), cx, y + ch + 8); doc.text(hhmm(to), cx + cw, y + ch + 8, { align: 'right' });
  y += ch + 14;

  // Posture breakdown + alerts side by side
  const half = (W - 2 * M - 6) / 2;
  autoTable(doc, {
    startY: y, margin: { left: M, right: W - M - half }, tableWidth: half,
    head: [['Posture', 'Time', 'Share']],
    body: s.mix.length ? s.mix.map((m) => [postureOf(m.key).name, mins(m.n), `${m.pct.toFixed(0)}%`]) : [['Not seated', '—', '—']],
    theme: 'grid', styles: { fontSize: 8, cellPadding: 1.6, textColor: NAVY, lineColor: [230, 225, 215] },
    headStyles: { fillColor: BLUE, textColor: 255 },
    didParseCell: (d) => {
      if (d.section === 'body' && d.column.index === 0 && s.mix[d.row.index]) {
        d.cell.styles.textColor = hex(TIERS[postureOf(s.mix[d.row.index].key).tier]?.color ?? '#1E2A3B');
        d.cell.styles.fontStyle = 'bold';
      }
    },
  });
  const leftEnd = doc.lastAutoTable.finalY;
  autoTable(doc, {
    startY: y, margin: { left: M + half + 6, right: M }, tableWidth: half,
    head: [['Time', 'Alert']],
    body: alerts.length ? alerts.slice(-14).map((a) => [hhmm(a.at, true), a.title]) : [['—', 'No alerts in this period']],
    theme: 'grid', styles: { fontSize: 8, cellPadding: 1.6, textColor: NAVY, lineColor: [230, 225, 215] },
    headStyles: { fillColor: BLUE, textColor: 255 }, columnStyles: { 0: { cellWidth: 20 } },
  });
  y = Math.max(leftEnd, doc.lastAutoTable.finalY) + 10;

  // Data rows, averaged so 30 min fits a few pages
  const step = minutes <= 5 ? 5 : minutes <= 15 ? 10 : minutes <= 30 ? 15 : 30;
  doc.setTextColor(...NAVY); doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
  if (y > 260) { doc.addPage(); y = 18; }
  doc.text(`Data log (${step}-second averages)`, M, y); doc.setFont('helvetica', 'normal');
  const buckets = bucket(rows, step);
  autoTable(doc, {
    startY: y + 3, margin: { left: M, right: M },
    head: [['Time', 'Posture', 'Score', 'Confidence', 'Left/right %', 'Front/back %', 'Load']],
    body: buckets.map((b) => [
      hhmm(b.t, true), b.sitting ? postureOf(b.posture).name : 'Not seated', fmt(b.score, 0),
      b.confidence == null ? '—' : `${(b.confidence * 100).toFixed(0)}%`, fmt(b.lr, 1), fmt(b.fb, 1), fmt(b.total, 0),
    ]),
    theme: 'striped', styles: { fontSize: 7.5, cellPadding: 1.3, textColor: NAVY },
    headStyles: { fillColor: NAVY, textColor: 255 }, alternateRowStyles: { fillColor: PALE },
    didParseCell: (d) => {
      if (d.section === 'body' && d.column.index === 1) {
        const b = buckets[d.row.index];
        d.cell.styles.textColor = hex(TIERS[b.sitting ? postureOf(b.posture).tier : 'idle']?.color ?? '#1E2A3B');
        if (!b.sitting) d.cell.styles.textColor = MUTED;
      }
    },
  });

  // Footer on every page
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setFontSize(7.5); doc.setTextColor(...MUTED);
    doc.text(`Generated ${new Date().toLocaleString()}`, M, 290);
    doc.text(`Page ${i} of ${pages}`, W - M, 290, { align: 'right' });
  }
  doc.save(`posture-report-${minutes}min-${stamp()}.pdf`);
}
