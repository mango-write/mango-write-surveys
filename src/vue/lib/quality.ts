// 样本质量体检单一真相：统一给顶部采集健康栏、答卷列表筛选与一键清洗使用，
// 避免汇总页与表格页各自复制极速/直线判定阈值而产生口径漂移。
import {
  formatDurationSeconds,
  type SurveyDataset,
  type SurveyDatasetRow,
  type SurveySampleExclusion,
} from "./dataset.js";

export type RowQualityFlag = "fast" | "straightline";

export interface SurveyCollectHealth {
  total: number;
  valid: number;
  excluded: number;
  medianDuration: string;
  fastCount: number;
  straightlineCount: number;
  flaggedCount: number;
  /** 刚通过「一键排除」批处理的份数（支持就地 1 步撤销）。 */
  recentBatchExcluded: number;
  isSynthetic: boolean;
  isHistorical: boolean;
  syntheticBatchName: string | null;
}

export function detectRowQualityFlags(
  dataset: SurveyDataset,
  row: SurveyDatasetRow,
  isSynthetic = false,
): RowQualityFlag[] {
  const flags: RowQualityFlag[] = [];
  const questionCount =
    Object.keys(dataset.questionTypes ?? {}).length || dataset.variables.length;
  if (
    !isSynthetic &&
    questionCount >= 5 &&
    typeof row.durationMs === "number" &&
    row.durationMs < 15_000
  ) {
    flags.push("fast");
  }
  const ordinalVars = dataset.variables.filter((v) => v.kind === "ordinal");
  if (ordinalVars.length >= 3) {
    const vals = ordinalVars
      .map((v) => row.values[v.id])
      .filter((v): v is number => typeof v === "number");
    if (vals.length >= 3 && new Set(vals).size === 1) {
      flags.push("straightline");
    }
  }
  return flags;
}

export function summarizeDatasetHealth(
  dataset: SurveyDataset,
  exclusions: SurveySampleExclusion[],
  options: {
    isSynthetic: boolean;
    isHistorical: boolean;
    syntheticBatchName: string | null;
    recentBatchExcluded: number;
  },
): SurveyCollectHealth {
  const excludedIds = new Set(exclusions.map((item) => item.responseId));
  const activeRows = dataset.rows.filter((row) => !excludedIds.has(row.responseId));
  const total = dataset.responseCount;
  const excluded = excludedIds.size;
  const valid = Math.max(0, total - excluded);

  const durations = options.isSynthetic
    ? []
    : activeRows
        .map((row) => row.durationMs)
        .filter((ms): ms is number => typeof ms === "number" && Number.isFinite(ms))
        .sort((a, b) => a - b);
  const mid = Math.floor(durations.length / 2);
  const medianMs = durations.length
    ? durations.length % 2 === 1
      ? durations[mid]
      : (durations[mid - 1]! + durations[mid]!) / 2
    : undefined;

  let fastCount = 0;
  let straightlineCount = 0;
  let flaggedCount = 0;
  for (const row of activeRows) {
    const flags = detectRowQualityFlags(dataset, row, options.isSynthetic);
    if (flags.length > 0) flaggedCount += 1;
    if (flags.includes("fast")) fastCount += 1;
    if (flags.includes("straightline")) straightlineCount += 1;
  }

  return {
    total,
    valid,
    excluded,
    medianDuration: formatDurationSeconds(medianMs),
    fastCount,
    straightlineCount,
    flaggedCount,
    recentBatchExcluded: options.recentBatchExcluded,
    isSynthetic: options.isSynthetic,
    isHistorical: options.isHistorical,
    syntheticBatchName: options.syntheticBatchName,
  };
}
