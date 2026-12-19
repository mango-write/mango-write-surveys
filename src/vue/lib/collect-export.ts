// 采集简报独立 HTML / A4 打印导出：消费与屏幕完全同源的统计模型，零外部依赖，
// 内联轻量 CSS/SVG，题干与选项纯文本转义，开放文本默认仅输出覆盖统计。
import type { SurveyDataset } from "./dataset.js";
import type { SurveyCollectHealth } from "./quality.js";
import type {
  CollectQuestionEntry,
  CollectReportModel,
  CollectionPulse,
  TakeawayFact,
} from "./collect-report.js";
import type {
  ChoiceSummary,
  MatrixSummary,
  NpsSummary,
  NumberSummary,
  OrdinalSummary,
  RankingSummary,
} from "./summary.js";

export interface CollectExportLabels {
  brandProduct: string;
  eyebrow: string;
  realSourceBadge: string;
  syntheticBadge: string;
  syntheticBoundary: string;
  revisionTag: (n: number) => string;
  goalLabel: string;
  populationLabel: string;
  includedLabel: string;
  submittedLabel: (n: number) => string;
  excludedLabel: (n: number) => string;
  medianDurationLabel: string;
  cutoffLabel: (time: string) => string;
  exportedAtLabel: (time: string, tz: string) => string;
  constructTitle: string;
  itemCol: string;
  meanLabel: string;
  medianLabel: string;
  sdLabel: string;
  firstChoiceLabel: string;
  avgRankLabel: string;
  answeredMeta: (n: number, exposed: number) => string;
  notDisplayedMeta: (n: number) => string;
  multiHint: string;
  textPrivacyNote: (answered: number, exposed: number) => string;
  kindLabel: (entry: CollectQuestionEntry) => string;
  formatTakeaway: (fact: TakeawayFact | null) => string;
  detractorsLabel: string;
  passivesLabel: string;
  promotersLabel: string;
  partialRankingNote: string;
  timelineTitle: (granularity: "day" | "week") => string;
  footerProvenance: string;
}

export interface RenderCollectBriefingInput {
  dataset: SurveyDataset;
  activeCount: number;
  excludedCount: number;
  revisionNumber: number | null;
  researchQuestion?: string;
  targetPopulation?: string;
  isSynthetic: boolean;
  syntheticBatchName?: string | null;
  health: SurveyCollectHealth | null;
  pulse: CollectionPulse;
  report: CollectReportModel;
  generatedAtText: string;
  cutoffText: string;
  labels: CollectExportLabels;
}

const COLLECT_EXPORT_CSS = `
:root{color-scheme:light;--page:oklch(0.978 0.004 72);--paper:oklch(1 0 0);--soft:oklch(0.985 0.004 72);--ink:oklch(0.22 0.01 70);--muted:oklch(0.45 0.012 70);--faint:oklch(0.6 0.012 70);--line:oklch(0.9 0.006 70);--line-strong:oklch(0.32 0.01 70);--brand:oklch(0.64 0.17 45);--brand-dark:oklch(0.5 0.15 45);--brand-soft:oklch(0.965 0.028 75);--gold:oklch(0.68 0.12 80);--slate:oklch(0.81 0.008 70);--neg-strong:oklch(0.57 0.13 30);--neg-soft:oklch(0.75 0.08 35);--mid:oklch(0.86 0.006 70);--pos-soft:oklch(0.75 0.11 55);--pos-strong:oklch(0.56 0.16 45);--warn:oklch(0.5 0.12 65);--warn-soft:oklch(0.97 0.035 88);--warn-line:oklch(0.86 0.08 82);--teal:oklch(0.52 0.11 175);--teal-soft:oklch(0.965 0.02 170);--radius:10px;--radius-sm:6px;--radius-xs:3px;--radius-pill:999px}
*{box-sizing:border-box}
html{background:var(--page);-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;color:var(--ink);background:var(--page);font:13.5px/1.65 "Inter","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif}
main{width:min(880px,calc(100% - 36px));margin:0 auto;padding:28px 0 56px}
h1,h2,h3,h4,p,dl{margin:0}
.brandbar{display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:16px;color:var(--muted);font-size:12px}
.brandbar strong{color:var(--ink)}
.hero{position:relative;overflow:hidden;background:var(--paper);border:1px solid var(--line);border-radius:var(--radius);padding:26px 30px;margin-bottom:18px}
.hero:before{content:"";position:absolute;inset:0 0 auto;height:4px;background:linear-gradient(90deg,var(--brand),var(--gold) 52%,var(--teal))}
.hero-meta{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px}
.eyebrow{color:var(--brand-dark);font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase}
.badge{display:inline-flex;padding:2px 9px;border-radius:var(--radius-pill);font-size:11.5px;font-weight:600;background:var(--teal-soft);color:var(--teal);border:1px solid color-mix(in oklch,var(--teal) 25%,var(--paper))}
.badge.is-syn{background:var(--warn-soft);color:var(--warn);border-color:var(--warn-line)}
.badge.is-rev{background:var(--soft);color:var(--muted);border-color:var(--line)}
.hero h1{font-size:clamp(20px,3vw,26px);line-height:1.28;font-weight:700}
.hero-ctx{margin-top:8px;color:var(--muted);font-size:13px;display:grid;gap:3px}
.hero-sample{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:10px 20px;margin-top:16px;padding-top:14px;border-top:1px solid var(--line)}
.hero-primary{display:inline-flex;align-items:baseline;gap:8px}
.hero-primary strong{font-size:32px;line-height:1;font-weight:750;font-variant-numeric:tabular-nums}
.hero-primary span{font-size:13px;color:var(--muted)}
.hero-facts{display:flex;flex-wrap:wrap;gap:6px 14px;color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}
.boundary{margin-top:12px;padding:9px 13px;border:1px solid var(--line);background-color:var(--paper);background-image:radial-gradient(340px 100px at 0% 0%,color-mix(in oklch,var(--warn) 14%,transparent),transparent 72%),linear-gradient(180deg,color-mix(in oklch,var(--warn) 5%,transparent),color-mix(in oklch,var(--warn) 5%,transparent));color:var(--warn);border-radius:var(--radius-sm);font-size:12.5px}
.pulse{margin-top:14px;padding-top:12px;border-top:1px solid var(--line);max-width:620px}
.pulse-title{font-size:12px;font-weight:600;color:var(--muted);margin-bottom:6px}
.box{background:var(--paper);border:1px solid var(--line);border-radius:var(--radius);padding:20px 28px;margin-bottom:18px}
.chapter-head{display:flex;align-items:baseline;gap:10px;padding-bottom:10px;border-bottom:1.5px solid var(--line-strong);margin-bottom:4px;break-after:avoid}
.chapter-idx{color:var(--brand-dark);font-size:12px;font-weight:700}
.chapter-head h2{font-size:17px;font-weight:700}
.finding{padding:18px 0;border-top:1px solid var(--line);break-inside:avoid}
.finding:first-of-type{border-top:0}
.finding-head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.qcode{color:var(--brand-dark);font-size:12px;font-weight:700}
.finding-head h3{font-size:15px;font-weight:650;line-height:1.4}
.finding-meta{margin-top:4px;display:flex;flex-wrap:wrap;gap:4px 12px;color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}
.takeaway{margin-top:10px;padding:8px 12px;border:1px solid var(--line);background:var(--soft);border-radius:var(--radius-sm);font-size:13px}
.takeaway.is-warn{background-color:var(--paper);background-image:radial-gradient(340px 100px at 0% 0%,color-mix(in oklch,var(--warn) 14%,transparent),transparent 72%),linear-gradient(180deg,color-mix(in oklch,var(--warn) 5%,transparent),color-mix(in oklch,var(--warn) 5%,transparent));color:var(--warn)}
.viz{margin-top:12px}
.viz-compact{max-width:460px}
.viz-std{max-width:660px}
.split-bar{display:flex;height:14px;border-radius:var(--radius-pill);overflow:hidden;gap:2px;background:var(--soft)}
.split-a{background:var(--brand)}
.split-b{background:var(--slate)}
.split-lbl{display:flex;justify-content:space-between;gap:10px;margin-top:6px;font-size:12.5px;font-variant-numeric:tabular-nums}
.bars{display:grid;gap:7px}
.bar-row{display:grid;grid-template-columns:160px minmax(0,1fr) 92px;align-items:center;gap:10px;font-size:12.5px}
.bar-track{height:10px;border-radius:var(--radius-xs);background:var(--soft);overflow:hidden}
.bar-fill{height:100%;background:var(--slate)}
.bar-row.is-top .bar-fill{background:var(--brand)}
.bar-row.is-top .bar-l{font-weight:600}
.bar-n{text-align:right;color:var(--muted);font-variant-numeric:tabular-nums}
.bar-n strong{color:var(--ink)}
.stat-strip{display:flex;flex-wrap:wrap;gap:8px 22px;margin-bottom:10px;font-size:12.5px;font-variant-numeric:tabular-nums}
.stat-strip span{color:var(--muted)}
.stat-strip strong{color:var(--ink);margin-left:4px}
.cols{display:grid;gap:8px;align-items:end;max-width:580px}
.col-item{display:grid;justify-items:center;gap:4px;font-size:11px;font-variant-numeric:tabular-nums}
.col-track{width:100%;max-width:48px;height:96px;display:flex;align-items:flex-end;border-bottom:1px solid var(--line-strong)}
.col-fill{width:100%;border-radius:var(--radius-xs) var(--radius-xs) 0 0;background:var(--slate)}
.col-item.is-hi .col-fill{background:var(--brand)}
.nps-band{display:flex;height:20px;border-radius:var(--radius-sm);overflow:hidden;margin:8px 0}
.nps-d{background:var(--neg-strong);color:var(--paper);font-size:10.5px;display:flex;align-items:center;justify-content:center}
.nps-p{background:var(--mid);color:var(--ink);font-size:10.5px;display:flex;align-items:center;justify-content:center}
.nps-g{background:var(--pos-strong);color:var(--paper);font-size:10.5px;display:flex;align-items:center;justify-content:center}
.legend{display:flex;flex-wrap:wrap;gap:6px 12px;margin-bottom:8px;font-size:11.5px;color:var(--muted)}
.legend-i{display:inline-flex;align-items:center;gap:5px}
.swatch{width:9px;height:9px;border-radius:var(--radius-xs);display:inline-block}
.mx-row{display:grid;grid-template-columns:180px minmax(0,1fr) 92px;align-items:center;gap:10px;margin-bottom:7px;font-size:12px}
.mx-bar{display:flex;height:18px;border-radius:var(--radius-xs);overflow:hidden;background:var(--soft)}
.mx-seg{height:100%;display:inline-flex;align-items:center;justify-content:center;font-size:10px;font-weight:600;color:var(--ink)}
.mx-seg.is-lt{color:var(--paper)}
.mx-stat{text-align:right;font-variant-numeric:tabular-nums}
table.tbl{width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums;border-top:1.5px solid var(--line-strong);border-bottom:1.5px solid var(--line-strong)}
table.tbl thead{display:table-header-group}
table.tbl th{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line-strong);color:var(--muted)}
table.tbl td{padding:6px 8px;border-bottom:1px solid var(--line)}
table.tbl tr:last-child td{border-bottom:0}
table.tbl th.num,table.tbl td.num{text-align:right}
.note{margin-top:6px;font-size:11.5px;color:var(--muted)}
.footer{margin-top:22px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;color:var(--faint);font-size:11.5px}
@page{size:A4;margin:14mm}
@media print{html,body{background:var(--paper)}main{width:100%;max-width:none;padding:0}.hero,.box{border-color:var(--line);padding:16px 18px}.finding{padding:12px 0}}
`;

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtPct(count: number, base: number): string {
  if (!base) return "0%";
  const v = Math.round((count / base) * 1000) / 10;
  return `${Number.isInteger(v) ? v : v.toFixed(1)}%`;
}

function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined) return "—";
  return Number(v.toFixed(digits)).toLocaleString("en-US", { useGrouping: false });
}

function renderTimelineSvg(pulse: CollectionPulse, labels: CollectExportLabels): string {
  const tl = pulse.timeline;
  if (!tl || tl.buckets.length < 2) return "";
  const w = 600;
  const h = 96;
  const max = Math.max(1, ...tl.buckets.map((b) => b.count));
  const step = (w - 12) / tl.buckets.length;
  const bw = Math.max(4, Math.min(22, step * 0.68));
  const rects = tl.buckets
    .map((b, i) => {
      const bh = b.count > 0 ? Math.max(3, Math.round((b.count / max) * 64)) : 1.5;
      const x = 6 + i * step + (step - bw) / 2;
      const y = 74 - bh;
      const fill = b.count === max && b.count > 0 ? "var(--brand)" : "var(--slate)";
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${fill}"/>`;
    })
    .join("");
  const first = tl.buckets[0]!;
  const last = tl.buckets[tl.buckets.length - 1]!;
  return `<div class="pulse"><div class="pulse-title">${esc(labels.timelineTitle(tl.granularity))} (n=${tl.totalSubmitted} · ${esc(tl.timezone)})</div><svg viewBox="0 0 ${w} ${h}" width="100%" style="max-width:600px;display:block"><line x1="4" y1="74" x2="${w - 4}" y2="74" stroke="var(--line)"/>${rects}<text x="6" y="90" font-size="10" fill="var(--muted)">${esc(first.label)}</text><text x="${w - 6}" y="90" text-anchor="end" font-size="10" fill="var(--muted)">${esc(last.label)}</text></svg></div>`;
}

function renderChoice(c: ChoiceSummary, labels: CollectExportLabels): string {
  if (!c.multi && c.options.length === 2) {
    const a = c.options[0]!;
    const b = c.options[1]!;
    const pa = c.answered ? (a.count / c.answered) * 100 : 0;
    const pb = c.answered ? (b.count / c.answered) * 100 : 0;
    return `<div class="viz viz-compact"><div class="split-bar"><span class="split-a" style="width:${pa.toFixed(1)}%"></span><span class="split-b" style="width:${pb.toFixed(1)}%"></span></div><div class="split-lbl"><span>${esc(a.label)}: <strong>${a.count} (${fmtPct(a.count, c.answered)})</strong></span><span>${esc(b.label)}: <strong>${b.count} (${fmtPct(b.count, c.answered)})</strong></span></div></div>`;
  }
  const max = Math.max(0, ...c.options.map((o) => o.count));
  const rows = c.options
    .map((o) => {
      const p = c.answered ? Math.min(100, (o.count / c.answered) * 100) : 0;
      const top = max > 0 && o.count === max;
      return `<div class="bar-row${top ? " is-top" : ""}"><span class="bar-l">${esc(o.label)}</span><span class="bar-track"><span class="bar-fill" style="width:${p.toFixed(1)}%"></span></span><span class="bar-n">${o.count} · <strong>${fmtPct(o.count, c.answered)}</strong></span></div>`;
    })
    .join("");
  const note = c.multi ? `<p class="note">${esc(labels.multiHint)}</p>` : "";
  return `<div class="viz viz-std"><div class="bars">${rows}</div>${note}</div>`;
}

function renderOrdinal(o: OrdinalSummary, labels: CollectExportLabels): string {
  const max = Math.max(1, ...o.buckets.map((b) => b.count));
  const len = o.buckets.length;
  const stats = [
    o.median !== null ? `<span>${esc(labels.medianLabel)}<strong>${fmtNum(o.median, 1)}</strong></span>` : "",
    o.top2Percent !== null ? `<span>Top-2<strong>${Math.round(o.top2Percent)}%</strong></span>` : "",
    o.mean !== null ? `<span>${esc(labels.meanLabel)}<strong>${fmtNum(o.mean)}${o.sd !== null ? ` ± ${fmtNum(o.sd)}` : ""}</strong></span>` : "",
  ]
    .filter(Boolean)
    .join("");
  const cols = o.buckets
    .map((b, i) => {
      const h = b.count > 0 ? Math.max(5, Math.round((b.count / max) * 100)) : 2;
      const hi = o.top2Percent !== null && i >= len - 2;
      return `<div class="col-item${hi ? " is-hi" : ""}"><span>${fmtPct(b.count, o.answered)}</span><span class="col-track"><span class="col-fill" style="height:${h}%"></span></span><span>${esc(b.label)}</span></div>`;
    })
    .join("");
  return `<div class="viz viz-std">${stats ? `<div class="stat-strip">${stats}</div>` : ""}<div class="cols" style="grid-template-columns:repeat(${Math.max(1, len)},minmax(0,1fr))">${cols}</div></div>`;
}

function renderNps(n: NpsSummary, labels: CollectExportLabels): string {
  const dp = n.answered ? (n.detractors / n.answered) * 100 : 0;
  const pp = n.answered ? (n.passives / n.answered) * 100 : 0;
  const gp = n.answered ? (n.promoters / n.answered) * 100 : 0;
  const net = n.netPercent > 0 ? `+${n.netPercent}` : String(n.netPercent);
  return `<div class="viz viz-std"><div class="stat-strip"><span>NPS<strong>${esc(net)}</strong></span><span>n<strong>${n.answered}</strong></span><span>${esc(labels.promotersLabel)}<strong>${n.promoters} (${fmtPct(n.promoters, n.answered)})</strong></span><span>${esc(labels.passivesLabel)}<strong>${n.passives} (${fmtPct(n.passives, n.answered)})</strong></span><span>${esc(labels.detractorsLabel)}<strong>${n.detractors} (${fmtPct(n.detractors, n.answered)})</strong></span></div><div class="nps-band"><span class="nps-d" style="width:${dp.toFixed(1)}%">${dp >= 14 ? `${Math.round(dp)}%` : ""}</span><span class="nps-p" style="width:${pp.toFixed(1)}%">${pp >= 14 ? `${Math.round(pp)}%` : ""}</span><span class="nps-g" style="width:${gp.toFixed(1)}%">${gp >= 14 ? `${Math.round(gp)}%` : ""}</span></div></div>`;
}

function renderNumber(n: NumberSummary, labels: CollectExportLabels): string {
  const stats = [
    `<span>${esc(labels.medianLabel)}<strong>${fmtNum(n.median)}</strong></span>`,
    n.q1 !== null && n.q3 !== null ? `<span>Q1–Q3<strong>${fmtNum(n.q1, 1)}–${fmtNum(n.q3, 1)}</strong></span>` : "",
    `<span>${esc(labels.meanLabel)}<strong>${fmtNum(n.mean)}${n.sd !== null ? ` ± ${fmtNum(n.sd)}` : ""}</strong></span>`,
    `<span>Range<strong>${fmtNum(n.min)}–${fmtNum(n.max)}</strong></span>`,
  ]
    .filter(Boolean)
    .join("");
  const max = Math.max(1, ...n.buckets.map((b) => b.count));
  const cols = n.buckets
    .map((b) => {
      const h = b.count > 0 ? Math.max(5, Math.round((b.count / max) * 100)) : 2;
      return `<div class="col-item is-hi"><span>${b.count}</span><span class="col-track"><span class="col-fill" style="height:${h}%"></span></span><span>${esc(b.label)}</span></div>`;
    })
    .join("");
  return `<div class="viz viz-std"><div class="stat-strip">${stats}</div><div class="cols" style="grid-template-columns:repeat(${Math.max(1, n.buckets.length)},minmax(0,1fr))">${cols}</div></div>`;
}

function renderRanking(r: RankingSummary, labels: CollectExportLabels): string {
  const sorted = [...r.items].sort(
    (a, b) => (a.averageRank ?? Infinity) - (b.averageRank ?? Infinity),
  );
  const rankHeaders = Array.from({ length: r.rankLevels }, (_, i) => `<th class="num">#${i + 1}</th>`).join("");
  const rows = sorted
    .map((item) => {
      const rankCells = item.rankCounts.map((c) => `<td class="num">${c || "—"}</td>`).join("");
      return `<tr><td>${esc(item.label)}</td><td class="num"><strong>${fmtNum(item.averageRank)}</strong></td><td class="num">${item.firstChoicePercent !== null ? `${Math.round(item.firstChoicePercent)}%` : "—"}</td>${rankCells}</tr>`;
    })
    .join("");
  const note = r.hasPartialRankings ? `<p class="note">${esc(labels.partialRankingNote)}</p>` : "";
  return `<div class="viz"><table class="tbl"><thead><tr><th>${esc(labels.itemCol)}</th><th class="num">${esc(labels.avgRankLabel)}</th><th class="num">${esc(labels.firstChoiceLabel)}</th>${rankHeaders}</tr></thead><tbody>${rows}</tbody></table>${note}</div>`;
}

function likertColor(index: number, total: number, bipolar: boolean): { bg: string; light: boolean } {
  if (!bipolar) {
    const ratio = total <= 1 ? 1 : index / (total - 1);
    if (ratio < 0.3) return { bg: "var(--brand-soft)", light: false };
    if (ratio < 0.6) return { bg: "var(--pos-soft)", light: false };
    if (ratio < 0.85) return { bg: "var(--brand)", light: true };
    return { bg: "var(--brand-dark)", light: true };
  }
  const mid = (total - 1) / 2;
  if (Math.abs(index - mid) < 0.01) return { bg: "var(--mid)", light: false };
  if (index < mid) {
    return (mid - index) / mid > 0.65
      ? { bg: "var(--neg-strong)", light: true }
      : { bg: "var(--neg-soft)", light: false };
  }
  return (index - mid) / mid > 0.65
    ? { bg: "var(--pos-strong)", light: true }
    : { bg: "var(--pos-soft)", light: false };
}

function renderMatrix(m: MatrixSummary, labels: CollectExportLabels): string {
  if (m.rowView === "ordinal") {
    const legend = m.scaleLabels
      .map((lbl, idx) => {
        const c = likertColor(idx, m.scaleLabels.length, m.isBipolarLikert);
        return `<span class="legend-i"><span class="swatch" style="background:${c.bg}"></span>${esc(lbl)}</span>`;
      })
      .join("");
    const rows = m.rows
      .map((row) => {
        const o = row.summary as OrdinalSummary;
        const segs = o.buckets
          .map((b, idx) => {
            const pct = o.answered ? (b.count / o.answered) * 100 : 0;
            const c = likertColor(idx, o.buckets.length, m.isBipolarLikert);
            return `<span class="mx-seg${c.light ? " is-lt" : ""}" style="width:${pct.toFixed(1)}%;background:${c.bg}">${pct >= 14 ? `${Math.round(pct)}%` : ""}</span>`;
          })
          .join("");
        return `<div class="mx-row"><span>${esc(row.label)} <small style="color:var(--muted)">n=${o.answered}</small></span><span class="mx-bar">${segs}</span><span class="mx-stat"><strong>${fmtNum(o.mean)}</strong>${o.top2Percent !== null ? ` · ${Math.round(o.top2Percent)}%` : ""}</span></div>`;
      })
      .join("");
    return `<div class="viz"><div class="legend">${legend}</div>${rows}</div>`;
  }
  if (m.rowView === "multi") {
    const ths = m.scaleLabels.map((c) => `<th class="num">${esc(c)}</th>`).join("");
    const trs = m.rows
      .map((row) => {
        const c = row.summary as ChoiceSummary;
        const tds = c.options
          .map((o) => `<td class="num">${o.count ? `${Math.round((o.count / c.answered) * 100)}% (${o.count})` : "—"}</td>`)
          .join("");
        return `<tr><td>${esc(row.label)}</td><td class="num">${c.answered}</td>${tds}</tr>`;
      })
      .join("");
    return `<div class="viz"><table class="tbl"><thead><tr><th>${esc(labels.itemCol)}</th><th class="num">n</th>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
  }
  const rows = m.rows
    .map((r) => `<tr><td>${esc(r.label)}</td><td class="num">${r.summary.answered}</td></tr>`)
    .join("");
  return `<div class="viz viz-std"><table class="tbl"><thead><tr><th>${esc(labels.itemCol)}</th><th class="num">n</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function renderEntry(
  entry: CollectQuestionEntry,
  activeTotal: number,
  labels: CollectExportLabels,
): string {
  const s = entry.summary;
  const takeawayText = labels.formatTakeaway(entry.takeaway);
  const isWarn =
    entry.takeaway?.kind === "high_missing" ||
    entry.takeaway?.kind === "high_missing_small" ||
    entry.takeaway?.kind === "all_missing";

  let body = "";
  if (s.exposed > 0 && s.answered > 0) {
    if (s.view === "choice") body = renderChoice(s, labels);
    else if (s.view === "ordinal") body = renderOrdinal(s, labels);
    else if (s.view === "nps") body = renderNps(s, labels);
    else if (s.view === "number") body = renderNumber(s, labels);
    else if (s.view === "ranking") body = renderRanking(s, labels);
    else if (s.view === "matrix") body = renderMatrix(s, labels);
    else body = `<p class="note">${esc(labels.textPrivacyNote(s.answered, s.exposed))}</p>`;
  }

  const skippedMeta =
    s.exposed < activeTotal
      ? `<span>${esc(labels.notDisplayedMeta(activeTotal - s.exposed))}</span>`
      : "";

  return `<article class="finding">
    <div class="finding-head"><span class="qcode">${esc(entry.code)}</span><h3>${esc(s.title)}</h3></div>
    <div class="finding-meta"><span>${esc(labels.kindLabel(entry))}</span><span>${esc(labels.answeredMeta(s.answered, s.exposed))}</span>${skippedMeta}</div>
    ${takeawayText ? `<p class="takeaway${isWarn ? " is-warn" : ""}">${esc(takeawayText)}</p>` : ""}
    ${body}
  </article>`;
}

export function renderCollectBriefingHtml(input: RenderCollectBriefingInput): string {
  const {
    dataset,
    activeCount,
    excludedCount,
    revisionNumber,
    researchQuestion,
    targetPopulation,
    isSynthetic,
    syntheticBatchName,
    health,
    pulse,
    report,
    generatedAtText,
    cutoffText,
    labels,
  } = input;

  const revBadge = revisionNumber
    ? `<span class="badge is-rev">${esc(labels.revisionTag(revisionNumber))}</span>`
    : "";
  const sourceBadge = `<span class="badge${isSynthetic ? " is-syn" : ""}">${esc(
    isSynthetic ? syntheticBatchName || labels.syntheticBadge : labels.realSourceBadge,
  )}</span>`;
  const ctxHtml = [
    researchQuestion ? `<p><strong>${esc(labels.goalLabel)}：</strong>${esc(researchQuestion)}</p>` : "",
    targetPopulation ? `<p><strong>${esc(labels.populationLabel)}：</strong>${esc(targetPopulation)}</p>` : "",
  ]
    .filter(Boolean)
    .join("");
  const facts = [
    `<span>${esc(labels.submittedLabel(dataset.responseCount))}</span>`,
    excludedCount > 0 ? `<span>${esc(labels.excludedLabel(excludedCount))}</span>` : "",
    !isSynthetic && health && health.medianDuration !== "—"
      ? `<span>${esc(labels.medianDurationLabel)} ${esc(health.medianDuration)}</span>`
      : "",
    cutoffText ? `<span>${esc(labels.cutoffLabel(cutoffText))}</span>` : "",
  ]
    .filter(Boolean)
    .join("");

  const constructsHtml = report.constructs
    ? `<section class="box"><div class="chapter-head"><h2>${esc(labels.constructTitle)}</h2></div><table class="tbl"><thead><tr><th>${esc(labels.itemCol)}</th><th class="num">n</th><th class="num">${esc(labels.meanLabel)}</th><th class="num">${esc(labels.sdLabel)}</th><th class="num">${esc(labels.medianLabel)}</th></tr></thead><tbody>${report.constructs.items
        .map(
          (c) =>
            `<tr><td>${esc(c.label)}</td><td class="num">${c.scored ? c.n : "—"}</td><td class="num">${c.scored ? `<strong>${fmtNum(c.mean)}</strong>` : "—"}</td><td class="num">${c.scored ? fmtNum(c.sd) : "—"}</td><td class="num">${c.scored ? fmtNum(c.median, 1) : "—"}</td></tr>`,
        )
        .join("")}</tbody></table></section>`
    : "";

  const chaptersHtml = report.chapters
    .map((chapter) => {
      const heading =
        report.showChapters && chapter.title
          ? `<div class="chapter-head"><span class="chapter-idx">${esc(chapter.indexLabel)}</span><h2>${esc(chapter.title)}</h2></div>`
          : "";
      const items = chapter.entries
        .map((entry) => renderEntry(entry, activeCount, labels))
        .join("");
      return `<section class="box">${heading}${items}</section>`;
    })
    .join("");

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(dataset.title)} · ${esc(labels.eyebrow)}</title>
<style>${COLLECT_EXPORT_CSS}</style>
</head>
<body>
<main>
  <div class="brandbar">
    <strong>${esc(labels.brandProduct)}</strong>
    <span>${esc(labels.exportedAtLabel(generatedAtText, pulse.timezone))}</span>
  </div>
  <header class="hero">
    <div class="hero-meta"><span class="eyebrow">${esc(labels.eyebrow)}</span>${revBadge}${sourceBadge}</div>
    <h1>${esc(dataset.title)}</h1>
    ${ctxHtml ? `<div class="hero-ctx">${ctxHtml}</div>` : ""}
    <div class="hero-sample">
      <div class="hero-primary"><strong>${activeCount}</strong><span>${esc(labels.includedLabel)}</span></div>
      <div class="hero-facts">${facts}</div>
    </div>
    ${isSynthetic ? `<p class="boundary">${esc(labels.syntheticBoundary)}</p>` : ""}
    ${!isSynthetic ? renderTimelineSvg(pulse, labels) : ""}
  </header>
  ${constructsHtml}
  ${chaptersHtml}
  <footer class="footer">
    <span>${esc(labels.footerProvenance)}</span>
    <span>${esc(generatedAtText)} (${esc(pulse.timezone)})</span>
  </footer>
</main>
</body>
</html>`;
}
