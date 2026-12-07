// Excel 友好 UTF-8 BOM CSV 与 SPSS 语法（.sps）导出辅助（纯函数，无 DOM 依赖）。
import type {
  SurveyDataset,
  SurveyDatasetConstruct,
  SurveyDatasetRow,
  SurveyDatasetVariable,
  SurveySampleExclusion,
} from "./dataset.js";

function csvCell(
  value: string | number | null | undefined,
  opts?: { flattenNewlines?: boolean },
): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  let text = String(value);
  if (opts?.flattenNewlines) text = text.replace(/[\r\n]+/g, " ");
  // 仅对字符串防 CSV 公式注入（负数已作为 number 提前返回，绝不污染数值列）
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function spssQuote(text: string): string {
  return `'${text.replace(/'/g, "''").replace(/[\r\n]+/g, " ").slice(0, 180)}'`;
}

function spssVarName(id: string, index: number, used: Set<string>): string {
  const cleaned = id.replace(/[^A-Za-z0-9_]/g, "_").replace(/^[^A-Za-z]+/, "V_");
  let candidate = (cleaned || `V_${index + 1}`).slice(0, 56);
  let suffix = 1;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${cleaned.slice(0, 50)}_${suffix++}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function codedValue(
  variable: SurveyDatasetVariable,
  raw: string | number | string[] | null | undefined,
): string | number {
  if (raw === null || raw === undefined) return "";
  if (Array.isArray(raw)) return raw.join(";");
  if (variable.kind === "categorical" && variable.options?.length) {
    const idx = variable.options.findIndex((option) => option.id === String(raw));
    return idx >= 0 ? idx + 1 : String(raw);
  }
  return raw;
}

function labelValue(
  variable: SurveyDatasetVariable,
  raw: string | number | string[] | null | undefined,
): string | number {
  if (raw === null || raw === undefined) return "";
  if (Array.isArray(raw)) {
    return raw
      .map(
        (entry) =>
          variable.options?.find((option) => option.id === entry)?.label ?? entry,
      )
      .join(" / ");
  }
  if (variable.options?.length) {
    const matched = variable.options.find((option) => option.id === String(raw))?.label;
    if (matched !== undefined) return matched;
  }
  return typeof raw === "number" ? raw : String(raw);
}

interface ResolvedConstructScore {
  construct: SurveyDatasetConstruct;
  items: SurveyDatasetVariable[];
  method: "mean" | "sum";
  minValid: number;
  reversed: Set<string>;
}

function resolveConstructScores(dataset: SurveyDataset): ResolvedConstructScore[] {
  const constructs = dataset.constructs ?? [];
  const results: ResolvedConstructScore[] = [];
  for (const construct of constructs) {
    const items = dataset.variables.filter(
      (variable) =>
        (variable.kind === "ordinal" || variable.kind === "number") &&
        construct.questionIds.some(
          (qId) => variable.id === qId || variable.id.startsWith(`${qId}.`),
        ),
    );
    // 与站内统计引擎（research-data/analysis.ts）同口径：至少 2 题、minValid 不越界、反向题须在题项内且不能是无界 number。
    if (items.length < 2) continue;
    const scoring = construct.scoring;
    if (scoring && scoring.minValid > items.length) continue;
    const itemIds = new Set(items.map((item) => item.id));
    const reverseIds = scoring?.reverseVariableIds ?? [];
    if (reverseIds.some((id) => !itemIds.has(id))) continue;
    if (
      items.some((item) => item.kind === "number" && reverseIds.includes(item.id))
    ) {
      continue;
    }
    results.push({
      construct,
      items,
      method: scoring?.method ?? "mean",
      minValid: Math.max(1, scoring?.minValid ?? 1),
      reversed: new Set(reverseIds),
    });
  }
  return results;
}

function computeConstructScore(
  spec: ResolvedConstructScore,
  row: SurveyDatasetRow,
): number | "" {
  const values: number[] = [];
  for (const item of spec.items) {
    const raw = row.values[item.id];
    if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
    if (item.kind === "number") {
      values.push(raw);
      continue;
    }
    const options = item.options ?? [];
    const posIdx = options.findIndex((option) => option.id === String(raw));
    if (posIdx === -1) continue;
    const pos = posIdx + 1;
    values.push(spec.reversed.has(item.id) ? options.length + 1 - pos : pos);
  }
  if (values.length < spec.minValid) return "";
  const total = values.reduce((sum, val) => sum + val, 0);
  const score = spec.method === "mean" ? total / values.length : total;
  return Number(score.toFixed(4));
}

/** Excel 友好带 UTF-8 BOM 的文本标签版 CSV（含作答时间、耗时、样本状态与构念合成得分）。 */
export function buildExcelLabelsCsv(
  dataset: SurveyDataset,
  exclusions: SurveySampleExclusion[],
): string {
  const excludedMap = new Map(exclusions.map((item) => [item.responseId, item.reason]));
  const constructSpecs = resolveConstructScores(dataset);
  const headers = [
    "序号", // i18n-allow
    "提交时间", // i18n-allow
    "耗时(秒)", // i18n-allow
    "样本状态", // i18n-allow
    "排除理由", // i18n-allow
    ...dataset.variables.map((variable) => variable.label),
    ...constructSpecs.map((spec) => `${spec.construct.label}（构念得分）`), // i18n-allow
  ];
  const lines = [headers.map((h) => csvCell(h)).join(",")];
  dataset.rows.forEach((row, index) => {
    const isExcluded = excludedMap.has(row.responseId);
    const reason = excludedMap.get(row.responseId) ?? "";
    const durationSec =
      typeof row.durationMs === "number" ? Math.round(row.durationMs / 1000) : "";
    const cells = [
      index + 1,
      row.completedAt ?? "",
      durationSec,
      isExcluded ? "已排除" : "有效", // i18n-allow
      reason,
      ...dataset.variables.map((variable) => labelValue(variable, row.values[variable.id])),
      ...constructSpecs.map((spec) => computeConstructScore(spec, row)),
    ];
    lines.push(cells.map((c) => csvCell(c)).join(","));
  });
  return `\uFEFF${lines.join("\r\n")}`;
}

/** SPSS 数值编码 CSV + .sps 语法脚本（自动挂载变量名、中文变量标签、值标签与构念合成得分）。 */
export function buildSpssExport(
  dataset: SurveyDataset,
  exclusions: SurveySampleExclusion[],
  csvFilename = "survey_spss_data.csv",
): { csv: string; syntax: string } {
  const excludedIds = new Set(exclusions.map((item) => item.responseId));
  const usedNames = new Set(["case_no", "duration_sec", "sample_included"]);
  const varSpecs = dataset.variables.map((variable, index) => ({
    variable,
    spssName: spssVarName(variable.id, index, usedNames),
  }));
  const constructSpecs = resolveConstructScores(dataset).map((spec, index) => ({
    spec,
    spssName: spssVarName(`score_${spec.construct.id}`, index, usedNames),
  }));

  const headers = [
    "case_no",
    "duration_sec",
    "sample_included",
    ...varSpecs.map((spec) => spec.spssName),
    ...constructSpecs.map((entry) => entry.spssName),
  ];
  const lines = [headers.map((h) => csvCell(h, { flattenNewlines: true })).join(",")];
  dataset.rows.forEach((row, index) => {
    const durationSec =
      typeof row.durationMs === "number" ? Math.round(row.durationMs / 1000) : "";
    const cells = [
      index + 1,
      durationSec,
      excludedIds.has(row.responseId) ? 0 : 1,
      ...varSpecs.map((spec) => codedValue(spec.variable, row.values[spec.variable.id])),
      ...constructSpecs.map((entry) => computeConstructScore(entry.spec, row)),
    ];
    lines.push(cells.map((c) => csvCell(c, { flattenNewlines: true })).join(","));
  });

  const formatLines = [
    "    case_no F8.0",
    "    duration_sec F8.0",
    "    sample_included F2.0",
    ...varSpecs.map(({ variable, spssName }) => {
      const isNumeric =
        variable.kind === "number" ||
        variable.kind === "ordinal" ||
        (variable.kind === "categorical" && Boolean(variable.options?.length));
      return `    ${spssName} ${isNumeric ? "F8.2" : "A2000"}`;
    }),
    ...constructSpecs.map(({ spssName }) => `    ${spssName} F8.4`),
  ];

  const variableLabelLines = [
    "  case_no '答卷序号'", // i18n-allow
    "  duration_sec '作答耗时(秒)'", // i18n-allow
    "  sample_included '有效样本(1=有效,0=已排除)'", // i18n-allow
    ...varSpecs.map(
      ({ variable, spssName }) => `  ${spssName} ${spssQuote(variable.label)}`,
    ),
    ...constructSpecs.map(
      ({ spec, spssName }) =>
        `  ${spssName} ${spssQuote(`${spec.construct.label}（${spec.method === "sum" ? "构念总分" : "构念均分"}）`)}`, // i18n-allow
    ),
  ];

  const valueLabelBlocks: string[] = [
    "VALUE LABELS sample_included 1 '有效' 0 '已排除'.", // i18n-allow
  ];
  for (const { variable, spssName } of varSpecs) {
    if (!variable.options?.length) continue;
    if (variable.kind === "categorical") {
      const pairs = variable.options
        .map((option, idx) => `${idx + 1} ${spssQuote(option.label)}`)
        .join(" ");
      valueLabelBlocks.push(`VALUE LABELS ${spssName} ${pairs}.`);
    } else if (variable.kind === "ordinal") {
      const pairs = variable.options
        .filter((option) => Number.isFinite(Number(option.id)))
        .map((option) => `${Number(option.id)} ${spssQuote(option.label)}`)
        .join(" ");
      if (pairs) valueLabelBlocks.push(`VALUE LABELS ${spssName} ${pairs}.`);
    }
  }

  const syntax = [
    "* Encoding: UTF-8.",
    `* MangoWrite SPSS 数据导入语法：将本文件与 ${csvFilename} 放在同一目录，在 SPSS 中打开并运行全部语法即可自动加载变量标签与值标签.`, // i18n-allow
    "GET DATA",
    "  /TYPE=TXT",
    `  /FILE='${csvFilename}'`,
    "  /ENCODING='UTF8'",
    "  /DELCASE=LINE",
    "  /DELIMITERS=','",
    "  /QUALIFIER='\"'",
    "  /ARRANGEMENT=DELIMITED",
    "  /FIRSTCASE=2",
    "  /VARIABLES=",
    formatLines.join("\n"),
    ".",
    "CACHE.",
    "EXECUTE.",
    "",
    "VARIABLE LABELS",
    variableLabelLines.join("\n"),
    ".",
    "",
    ...valueLabelBlocks,
    "",
    "* 如需仅分析有效样本，可取消下一行注释.", // i18n-allow
    "* FILTER BY sample_included.",
    "EXECUTE.",
    "",
  ].join("\n");

  return { csv: `\uFEFF${lines.join("\r\n")}`, syntax };
}
