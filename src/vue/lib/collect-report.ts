// 采集研报的纯统计与编排层：将当前纳入样本投影为样本脉冲、构念概览、
// 章节目录、内容感知宽度分级与基于证据门槛的确定性结论事实（屏幕与导出同源）。
import type { SurveyDefinition } from "../../contracts/index.js";
import type {
  SurveyDataset,
  SurveyDatasetRow,
  SurveyDatasetVariable,
} from "./dataset.js";
import {
  percentileFromSorted,
  sampleSd,
  summarizeDataset,
  type ChoiceSummary,
  type MatrixSummary,
  type OrdinalSummary,
  type QuestionSummary,
  type RankingSummary,
} from "./summary.js";

export type ChartWidthTier = "compact" | "standard" | "comparative";

export interface CollectCrossFilter {
  questionId: string;
  questionTitle: string;
  valueKey: string;
  valueLabel: string;
  kind: "choice" | "ordinal" | "nps-zone";
}

export function matchesCrossFilter(
  row: SurveyDatasetRow,
  filter: CollectCrossFilter,
): boolean {
  if (row.missing[filter.questionId]) return false;
  const val = row.values[filter.questionId];
  if (val === undefined || val === null) return false;
  if (filter.kind === "choice") {
    return Array.isArray(val) ? val.includes(filter.valueKey) : String(val) === filter.valueKey;
  }
  if (filter.kind === "ordinal") {
    return String(val) === filter.valueKey;
  }
  if (filter.kind === "nps-zone" && typeof val === "number") {
    if (filter.valueKey === "promoter") return val >= 9;
    if (filter.valueKey === "passive") return val >= 7 && val <= 8;
    if (filter.valueKey === "detractor") return val <= 6;
  }
  return false;
}

export function filterRowsByCrossFilters(
  rows: SurveyDatasetRow[],
  filters: CollectCrossFilter[],
  excludeQuestionId?: string,
): SurveyDatasetRow[] {
  const active = excludeQuestionId
    ? filters.filter((f) => f.questionId !== excludeQuestionId)
    : filters;
  if (!active.length) return rows;
  return rows.filter((row) => active.every((f) => matchesCrossFilter(row, f)));
}

export interface TimelineBucket {
  key: string;
  label: string;
  count: number;
  isOngoing: boolean;
}

export interface CollectionTimeline {
  granularity: "day" | "week";
  buckets: TimelineBucket[];
  totalSubmitted: number;
  activeBuckets: number;
  spanDays: number;
  timezone: string;
}

export interface DurationProfile {
  validCount: number;
  medianMs: number | null;
  q1Ms: number | null;
  q3Ms: number | null;
  minMs: number | null;
  maxMs: number | null;
  buckets: Array<{ label: string; count: number }>;
  sampleSec: number[];
}

export interface CollectionPulse {
  latestCompletedAt: string | null;
  timezone: string;
  timeline: CollectionTimeline | null;
  duration: DurationProfile | null;
  recentSpanDays: number;
  recentCount: number;
}

export interface ConstructScoreSummary {
  id: string;
  label: string;
  questionIds: string[];
  variableIds: string[];
  scored: boolean;
  method: "mean" | "sum" | null;
  n: number;
  mean: number | null;
  sd: number | null;
  median: number | null;
  q1: number | null;
  q3: number | null;
  scaleMin: number | null;
  scaleMax: number | null;
}

export interface ConstructOverview {
  items: ConstructScoreSummary[];
  comparableScale: boolean;
  sharedMin: number | null;
  sharedMax: number | null;
}

export type TakeawayFact =
  | { kind: "unreached" }
  | { kind: "all_missing"; exposed: number }
  | { kind: "high_missing_small"; unanswered: number; exposed: number }
  | { kind: "high_missing"; unanswered: number; exposed: number; pct: number }
  | { kind: "small_choice"; label: string; count: number; answered: number }
  | {
      kind: "choice_lead";
      answered: number;
      topLabel: string;
      topPct: number;
      secondLabel: string;
      leadPp: number;
    }
  | {
      kind: "choice_tie";
      answered: number;
      firstLabel: string;
      firstPct: number;
      secondLabel: string;
      secondPct: number;
    }
  | {
      kind: "multi_lead";
      answered: number;
      topLabel: string;
      topPct: number;
      medianPicks: number | null;
    }
  | { kind: "ordinal_top2"; answered: number; top2Pct: number; median: number | null }
  | { kind: "ordinal_bottom2"; answered: number; bottom2Pct: number; median: number | null }
  | { kind: "ordinal_polarized"; answered: number; top2Pct: number; bottom2Pct: number }
  | { kind: "nps_fact"; answered: number; promotersPct: number; detractorsPct: number; net: number }
  | { kind: "number_iqr"; answered: number; median: number; q1: number; q3: number }
  | {
      kind: "ranking_lead";
      answered: number;
      topLabel: string;
      firstPct: number;
      leadPp: number;
    }
  | {
      kind: "matrix_extremes";
      rowCount: number;
      highLabel: string;
      highMean: number;
      lowLabel: string;
      lowMean: number;
    }
  | {
      kind: "matrix_divergence";
      firstLabel: string;
      secondLabel: string;
      secondBottomPct: number;
    };

export interface CollectQuestionEntry {
  index: number;
  code: string;
  summary: QuestionSummary;
  takeaway: TakeawayFact | null;
  missingPct: number;
  highMissing: boolean;
  concentratedPct: number | null;
  widthTier: ChartWidthTier;
  analyzableVariableId: string | null;
}

export interface CollectReportChapter {
  id: string;
  indexLabel: string;
  title: string;
  entries: CollectQuestionEntry[];
}

export interface CollectReportModel {
  chapters: CollectReportChapter[];
  entries: CollectQuestionEntry[];
  showChapters: boolean;
  isShortSurvey: boolean;
  constructs: ConstructOverview | null;
  flaggedQuestionCount: number;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function localTimezoneName(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function localDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function localWeekStart(date: Date): Date {
  const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = copy.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  return copy;
}

function shortDateLabel(date: Date): string {
  return `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function formatDurationBucket(sec: number): string {
  if (sec < 60) return `${Math.round(sec)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem ? `${min}m${rem}s` : `${min}m`;
}

export function buildCollectionPulse(
  allRows: SurveyDatasetRow[],
  activeRows: SurveyDatasetRow[],
  options: { isSynthetic: boolean; now?: Date },
): CollectionPulse {
  const timezone = localTimezoneName();
  const now = options.now ?? new Date();
  const validDates = allRows
    .map((row) => (row.completedAt ? new Date(row.completedAt) : null))
    .filter((d): d is Date => Boolean(d && !Number.isNaN(d.getTime())))
    .sort((a, b) => a.getTime() - b.getTime());

  const latestCompletedAt = validDates.length
    ? validDates[validDates.length - 1]!.toISOString()
    : null;

  let timeline: CollectionTimeline | null = null;
  let recentSpanDays = 0;
  let recentCount = allRows.length;

  if (!options.isSynthetic && validDates.length > 0) {
    const first = validDates[0]!;
    const last = validDates[validDates.length - 1]!;
    const firstDay = new Date(first.getFullYear(), first.getMonth(), first.getDate());
    const lastDay = new Date(last.getFullYear(), last.getMonth(), last.getDate());
    const spanDays = Math.max(
      1,
      Math.round((lastDay.getTime() - firstDay.getTime()) / 86_400_000) + 1,
    );
    recentSpanDays = spanDays;
    recentCount = validDates.length;

    const todayKey = localDayKey(now);
    const currentWeekKey = localDayKey(localWeekStart(now));

    if (spanDays >= 2) {
      const granularity: "day" | "week" = spanDays <= 45 ? "day" : "week";
      const counts = new Map<string, number>();
      for (const date of validDates) {
        const key =
          granularity === "day" ? localDayKey(date) : localDayKey(localWeekStart(date));
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }

      const buckets: TimelineBucket[] = [];
      if (granularity === "day") {
        const cursor = new Date(firstDay);
        while (cursor <= lastDay && buckets.length < 60) {
          const key = localDayKey(cursor);
          buckets.push({
            key,
            label: shortDateLabel(cursor),
            count: counts.get(key) ?? 0,
            isOngoing: key === todayKey,
          });
          cursor.setDate(cursor.getDate() + 1);
        }
      } else {
        const cursor = localWeekStart(firstDay);
        const endWeek = localWeekStart(lastDay);
        while (cursor <= endWeek && buckets.length < 52) {
          const key = localDayKey(cursor);
          buckets.push({
            key,
            label: shortDateLabel(cursor),
            count: counts.get(key) ?? 0,
            isOngoing: key === currentWeekKey,
          });
          cursor.setDate(cursor.getDate() + 7);
        }
      }

      if (buckets.length >= 2) {
        timeline = {
          granularity,
          buckets,
          totalSubmitted: validDates.length,
          activeBuckets: buckets.filter((b) => b.count > 0).length,
          spanDays,
          timezone,
        };
      }
    }
  }

  let duration: DurationProfile | null = null;
  if (!options.isSynthetic) {
    const durationsMs = activeRows
      .map((r) => r.durationMs)
      .filter((ms): ms is number => typeof ms === "number" && Number.isFinite(ms) && ms >= 0)
      .sort((a, b) => a - b);

    if (durationsMs.length > 0) {
      const secValues = durationsMs.map((ms) => ms / 1000);
      const minSec = secValues[0]!;
      const maxSec = secValues[secValues.length - 1]!;
      const buckets: Array<{ label: string; count: number }> = [];
      if (secValues.length >= 5) {
        // 用 P95 上限避免极端挂机答卷把直方图全部压到首桶，末桶标「≥」。
        const p95 = percentileFromSorted(secValues, 0.95) ?? maxSec;
        const cap = Math.max(minSec + 1, p95);
        const binCount = 6;
        const width = (cap - minSec) / binCount;
        const edges = Array.from({ length: binCount }, (_, i) => minSec + i * width);
        for (let i = 0; i < binCount; i += 1) {
          const isLast = i === binCount - 1;
          const label =
            isLast && maxSec > cap * 1.05
              ? `≥${formatDurationBucket(edges[i]!)}`
              : `${formatDurationBucket(edges[i]!)}–${formatDurationBucket(isLast ? maxSec : edges[i + 1]!)}`;
          buckets.push({ label, count: 0 });
        }
        for (const s of secValues) {
          let at = binCount - 1;
          while (at > 0 && s < edges[at]!) at -= 1;
          buckets[at]!.count += 1;
        }
      }
      duration = {
        validCount: durationsMs.length,
        medianMs: percentileFromSorted(durationsMs, 0.5),
        q1Ms: percentileFromSorted(durationsMs, 0.25),
        q3Ms: percentileFromSorted(durationsMs, 0.75),
        minMs: durationsMs[0]!,
        maxMs: durationsMs[durationsMs.length - 1]!,
        buckets,
        sampleSec: secValues.length <= 25 ? secValues.map((v) => Math.round(v)) : [],
      };
    }
  }

  return {
    latestCompletedAt,
    timezone,
    timeline,
    duration,
    recentSpanDays,
    recentCount,
  };
}

export function buildConstructOverview(dataset: SurveyDataset): ConstructOverview | null {
  const constructs = dataset.constructs ?? [];
  if (!constructs.length) return null;

  const items: ConstructScoreSummary[] = constructs.map((construct) => {
    const matchedVars = dataset.variables.filter(
      (v) =>
        (v.kind === "ordinal" || v.kind === "number") &&
        construct.questionIds.some((qId) => v.id === qId || v.id.startsWith(`${qId}.`)),
    );
    const variableIds = matchedVars.map((v) => v.id);
    const scoring = construct.scoring;

    if (!scoring || matchedVars.length < 2) {
      return {
        id: construct.id,
        label: construct.label,
        questionIds: construct.questionIds,
        variableIds,
        scored: false,
        method: scoring?.method ?? null,
        n: 0,
        mean: null,
        sd: null,
        median: null,
        q1: null,
        q3: null,
        scaleMin: null,
        scaleMax: null,
      };
    }

    const reverseSet = new Set(scoring.reverseVariableIds ?? []);
    const boundsByVar = new Map<string, { min: number; max: number }>();
    let allBounded = true;
    let uniformMin: number | null = null;
    let uniformMax: number | null = null;

    for (const v of matchedVars) {
      // 与导出（export-spss.ts）和统计引擎（research-data/analysis.ts）统一口径：
      // ordinal 按选项序位 1..k 计分并支持反向 k+1-pos，number 按原值计分且不可反向。
      const b =
        v.kind === "ordinal" && (v.options?.length ?? 0) >= 2
          ? { min: 1, max: v.options!.length }
          : null;
      if (!b) {
        allBounded = false;
        continue;
      }
      boundsByVar.set(v.id, b);
      if (uniformMin === null) {
        uniformMin = b.min;
        uniformMax = b.max;
      } else if (uniformMin !== b.min || uniformMax !== b.max) {
        uniformMin = NaN;
        uniformMax = NaN;
      }
    }

    const canReverseAll = [...reverseSet].every((id) => boundsByVar.has(id));
    if (!canReverseAll) {
      return {
        id: construct.id,
        label: construct.label,
        questionIds: construct.questionIds,
        variableIds,
        scored: false,
        method: scoring.method,
        n: 0,
        mean: null,
        sd: null,
        median: null,
        q1: null,
        q3: null,
        scaleMin: null,
        scaleMax: null,
      };
    }

    const scores: number[] = [];
    const minValid = Math.max(1, scoring.minValid);
    for (const row of dataset.rows) {
      const vals: number[] = [];
      for (const v of matchedVars) {
        if (row.missing[v.id]) continue;
        const raw = row.values[v.id];
        if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
        if (v.kind === "number") {
          vals.push(raw);
          continue;
        }
        const options = v.options ?? [];
        const at = options.findIndex((option) => option.id === String(raw));
        if (at === -1) continue;
        const pos = at + 1;
        vals.push(reverseSet.has(v.id) ? options.length + 1 - pos : pos);
      }
      if (vals.length < minValid) continue;
      const sum = vals.reduce((acc, x) => acc + x, 0);
      scores.push(scoring.method === "sum" ? sum : sum / vals.length);
    }

    const sorted = [...scores].sort((a, b) => a - b);
    const mean = scores.length
      ? scores.reduce((acc, x) => acc + x, 0) / scores.length
      : null;
    const sd = mean !== null ? sampleSd(scores, mean) : null;
    const scaleMin =
      allBounded && uniformMin !== null && Number.isFinite(uniformMin)
        ? scoring.method === "sum"
          ? uniformMin * matchedVars.length
          : uniformMin
        : null;
    const scaleMax =
      allBounded && uniformMax !== null && Number.isFinite(uniformMax)
        ? scoring.method === "sum"
          ? uniformMax * matchedVars.length
          : uniformMax
        : null;

    return {
      id: construct.id,
      label: construct.label,
      questionIds: construct.questionIds,
      variableIds,
      scored: scores.length > 0,
      method: scoring.method,
      n: scores.length,
      mean,
      sd,
      median: percentileFromSorted(sorted, 0.5),
      q1: percentileFromSorted(sorted, 0.25),
      q3: percentileFromSorted(sorted, 0.75),
      scaleMin,
      scaleMax,
    };
  });

  const scoredItems = items.filter(
    (item) => item.scored && item.scaleMin !== null && item.scaleMax !== null,
  );
  const firstScored = scoredItems[0];
  const comparableScale =
    scoredItems.length >= 2 &&
    scoredItems.length === items.filter((i) => i.scored).length &&
    scoredItems.every(
      (i) =>
        i.method === firstScored!.method &&
        i.scaleMin === firstScored!.scaleMin &&
        i.scaleMax === firstScored!.scaleMax,
    );

  return {
    items,
    comparableScale,
    sharedMin: comparableScale ? firstScored!.scaleMin : null,
    sharedMax: comparableScale ? firstScored!.scaleMax : null,
  };
}

export function buildQuestionTakeaway(summary: QuestionSummary): TakeawayFact | null {
  if (summary.exposed === 0) return { kind: "unreached" };
  if (summary.answered === 0) return { kind: "all_missing", exposed: summary.exposed };

  const missingRatio = summary.unanswered / summary.exposed;
  if (summary.exposed >= 5 && missingRatio >= 0.3) {
    if (summary.exposed < 15) {
      return {
        kind: "high_missing_small",
        unanswered: summary.unanswered,
        exposed: summary.exposed,
      };
    }
    return {
      kind: "high_missing",
      unanswered: summary.unanswered,
      exposed: summary.exposed,
      pct: Math.round(missingRatio * 100),
    };
  }

  // 小样本（n < 15）严控措辞，仅在单选集中度明显时陈述精确计数，避免百分比误导。
  if (summary.answered < 15) {
    if (summary.view === "choice" && !summary.multi && summary.answered >= 5) {
      const sorted = [...summary.options].sort((a, b) => b.count - a.count);
      const top = sorted[0];
      if (top && top.count / summary.answered >= 0.6) {
        return {
          kind: "small_choice",
          label: top.label,
          count: top.count,
          answered: summary.answered,
        };
      }
    }
    return null;
  }

  switch (summary.view) {
    case "choice":
      return choiceTakeaway(summary);
    case "ordinal":
      return ordinalTakeaway(summary);
    case "nps": {
      const promotersPct = round1((summary.promoters / summary.answered) * 100);
      const detractorsPct = round1((summary.detractors / summary.answered) * 100);
      return {
        kind: "nps_fact",
        answered: summary.answered,
        promotersPct,
        detractorsPct,
        net: summary.netPercent,
      };
    }
    case "number": {
      if (summary.median !== null && summary.q1 !== null && summary.q3 !== null) {
        return {
          kind: "number_iqr",
          answered: summary.answered,
          median: round1(summary.median),
          q1: round1(summary.q1),
          q3: round1(summary.q3),
        };
      }
      return null;
    }
    case "ranking":
      return rankingTakeaway(summary);
    case "matrix":
      return matrixTakeaway(summary);
    case "text":
    case "date":
      return null;
  }
}

function choiceTakeaway(summary: ChoiceSummary): TakeawayFact | null {
  const sorted = [...summary.options].sort((a, b) => b.count - a.count);
  const first = sorted[0];
  const second = sorted[1];
  if (!first || first.count === 0) return null;

  const firstPct = (first.count / summary.answered) * 100;
  const secondPct = second ? (second.count / summary.answered) * 100 : 0;
  const leadPp = firstPct - secondPct;

  if (summary.multi) {
    if (firstPct >= 50 && (!second || leadPp >= 10)) {
      return {
        kind: "multi_lead",
        answered: summary.answered,
        topLabel: first.label,
        topPct: round1(firstPct),
        medianPicks: summary.medianSelectedCount,
      };
    }
    return null;
  }

  const minLead = summary.answered >= 30 ? 10 : 15;
  const countDiff = first.count - (second?.count ?? 0);
  if (second && leadPp >= minLead && (summary.answered < 30 || countDiff >= 5)) {
    return {
      kind: "choice_lead",
      answered: summary.answered,
      topLabel: first.label,
      topPct: round1(firstPct),
      secondLabel: second.label,
      leadPp: round1(leadPp),
    };
  }
  if (second && leadPp <= 3 && firstPct + secondPct >= 50) {
    return {
      kind: "choice_tie",
      answered: summary.answered,
      firstLabel: first.label,
      firstPct: round1(firstPct),
      secondLabel: second.label,
      secondPct: round1(secondPct),
    };
  }
  return null;
}

function ordinalTakeaway(summary: OrdinalSummary): TakeawayFact | null {
  if (summary.top2Percent === null || summary.bottom2Percent === null) return null;
  if (summary.top2Percent >= 30 && summary.bottom2Percent >= 30) {
    return {
      kind: "ordinal_polarized",
      answered: summary.answered,
      top2Pct: round1(summary.top2Percent),
      bottom2Pct: round1(summary.bottom2Percent),
    };
  }
  if (summary.top2Percent >= 60) {
    return {
      kind: "ordinal_top2",
      answered: summary.answered,
      top2Pct: round1(summary.top2Percent),
      median: summary.median,
    };
  }
  if (summary.bottom2Percent >= 50) {
    return {
      kind: "ordinal_bottom2",
      answered: summary.answered,
      bottom2Pct: round1(summary.bottom2Percent),
      median: summary.median,
    };
  }
  return null;
}

function rankingTakeaway(summary: RankingSummary): TakeawayFact | null {
  const sorted = [...summary.items].sort(
    (a, b) => (b.firstChoicePercent ?? -1) - (a.firstChoicePercent ?? -1),
  );
  const first = sorted[0];
  const second = sorted[1];
  if (!first || first.firstChoicePercent === null) return null;
  const leadPp = first.firstChoicePercent - (second?.firstChoicePercent ?? 0);
  if (first.firstChoicePercent >= 35 && leadPp >= 10) {
    return {
      kind: "ranking_lead",
      answered: summary.answered,
      topLabel: first.label,
      firstPct: round1(first.firstChoicePercent),
      leadPp: round1(leadPp),
    };
  }
  return null;
}

function matrixTakeaway(summary: MatrixSummary): TakeawayFact | null {
  if (summary.rowView !== "ordinal") return null;
  const scoredRows = summary.rows
    .map((row) => ({
      label: row.label,
      ordinal: row.summary as OrdinalSummary,
    }))
    .filter((r) => r.ordinal.answered >= 10 && r.ordinal.mean !== null);
  if (scoredRows.length < 2) return null;

  const byMean = [...scoredRows].sort((a, b) => b.ordinal.mean! - a.ordinal.mean!);
  const high = byMean[0]!;
  const low = byMean[byMean.length - 1]!;
  const meanDiff = high.ordinal.mean! - low.ordinal.mean!;
  const top2Diff =
    high.ordinal.top2Percent !== null && low.ordinal.top2Percent !== null
      ? Math.abs(high.ordinal.top2Percent - low.ordinal.top2Percent)
      : 0;

  if (meanDiff >= 0.45 || top2Diff >= 15) {
    return {
      kind: "matrix_extremes",
      rowCount: scoredRows.length,
      highLabel: high.label,
      highMean: Number(high.ordinal.mean!.toFixed(2)),
      lowLabel: low.label,
      lowMean: Number(low.ordinal.mean!.toFixed(2)),
    };
  }

  // 若两项最高两档接近但最低两档差距明显，点出分布差异（均值容易掩盖此特征）。
  for (let i = 0; i < scoredRows.length; i += 1) {
    for (let j = i + 1; j < scoredRows.length; j += 1) {
      const a = scoredRows[i]!;
      const b = scoredRows[j]!;
      if (
        a.ordinal.top2Percent !== null &&
        b.ordinal.top2Percent !== null &&
        a.ordinal.bottom2Percent !== null &&
        b.ordinal.bottom2Percent !== null
      ) {
        if (
          Math.abs(a.ordinal.top2Percent - b.ordinal.top2Percent) <= 8 &&
          Math.abs(a.ordinal.bottom2Percent - b.ordinal.bottom2Percent) >= 15
        ) {
          const moreNeg = a.ordinal.bottom2Percent > b.ordinal.bottom2Percent ? a : b;
          const other = moreNeg === a ? b : a;
          return {
            kind: "matrix_divergence",
            firstLabel: other.label,
            secondLabel: moreNeg.label,
            secondBottomPct: round1(moreNeg.ordinal.bottom2Percent!),
          };
        }
      }
    }
  }
  return null;
}

export function resolveWidthTier(summary: QuestionSummary): ChartWidthTier {
  if (summary.view === "choice" && !summary.multi && summary.options.length === 2) {
    return "compact";
  }
  if (summary.view === "matrix" || summary.view === "ranking") {
    return "comparative";
  }
  return "standard";
}

function findAnalyzableVariableId(
  dataset: SurveyDataset,
  summary: QuestionSummary,
): string | null {
  if (summary.view === "text" || summary.view === "date") return null;
  const match = dataset.variables.find(
    (v) =>
      (v.id === summary.questionId || v.id.startsWith(`${summary.questionId}.`)) &&
      v.kind !== "text" &&
      v.kind !== "date",
  );
  return match?.id ?? null;
}

function concentrationPercent(summary: QuestionSummary): number | null {
  if (summary.answered < 5) return null;
  if (summary.view === "ordinal") {
    const maxCount = Math.max(0, ...summary.buckets.map((b) => b.count));
    const ratio = maxCount / summary.answered;
    return ratio >= 0.9 ? Math.round(ratio * 100) : null;
  }
  if (summary.view === "choice" && !summary.multi) {
    const maxCount = Math.max(0, ...summary.options.map((o) => o.count));
    const ratio = maxCount / summary.answered;
    return ratio >= 0.9 ? Math.round(ratio * 100) : null;
  }
  return null;
}

export function organizeCollectReport(
  activeDataset: SurveyDataset,
  definition?: SurveyDefinition | null,
): CollectReportModel {
  const summaries = summarizeDataset(activeDataset);
  const entries: CollectQuestionEntry[] = summaries.map((summary, idx) => {
    const missingPct =
      summary.exposed > 0 && summary.unanswered > 0
        ? Math.round((summary.unanswered / summary.exposed) * 100)
        : 0;
    const highMissing = summary.exposed >= 5 && summary.unanswered / summary.exposed >= 0.3;
    return {
      index: idx + 1,
      code: `Q${idx + 1}`,
      summary,
      takeaway: buildQuestionTakeaway(summary),
      missingPct,
      highMissing,
      concentratedPct: concentrationPercent(summary),
      widthTier: resolveWidthTier(summary),
      analyzableVariableId: findAnalyzableVariableId(activeDataset, summary),
    };
  });

  const entryById = new Map(entries.map((entry) => [entry.summary.questionId, entry]));
  const pages = definition?.pages ?? [];
  const namedPages = pages.filter((p) => p.title.trim().length > 0);
  const showChapters = namedPages.length >= 2 && entries.length >= 4;

  const chapters: CollectReportChapter[] = [];
  if (showChapters) {
    const placed = new Set<string>();
    let chapterIdx = 0;
    for (const page of pages) {
      const pageEntries = page.questionIds
        .map((qId) => entryById.get(qId))
        .filter((e): e is CollectQuestionEntry => Boolean(e && !placed.has(e.summary.questionId)));
      if (!pageEntries.length) continue;
      for (const e of pageEntries) placed.add(e.summary.questionId);
      const title = page.title.trim();
      if (!title && chapters.length > 0) {
        // 仅作换页用途的无标题页并入上一章，避免产生空章节头。
        chapters[chapters.length - 1]!.entries.push(...pageEntries);
      } else {
        chapterIdx += 1;
        chapters.push({
          id: page.id,
          indexLabel: String(chapterIdx).padStart(2, "0"),
          title,
          entries: pageEntries,
        });
      }
    }
    const leftovers = entries.filter((e) => !placed.has(e.summary.questionId));
    if (leftovers.length) {
      if (chapters.length > 0) {
        chapters[chapters.length - 1]!.entries.push(...leftovers);
      } else {
        chapters.push({ id: "all", indexLabel: "01", title: "", entries: leftovers });
      }
    }
  } else if (entries.length) {
    chapters.push({
      id: "all",
      indexLabel: "01",
      title: "",
      entries,
    });
  }

  const flaggedQuestionCount = entries.filter(
    (e) => e.highMissing || e.concentratedPct !== null,
  ).length;

  return {
    chapters,
    entries,
    showChapters: chapters.length >= 2,
    isShortSurvey: entries.length <= 5,
    constructs: buildConstructOverview(activeDataset),
    flaggedQuestionCount,
  };
}
