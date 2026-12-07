import { describe, expect, it } from "vitest";
import type { SurveyDataset } from "./dataset.js";
import { buildExcelLabelsCsv, buildSpssExport } from "./export-spss.js";

const DATASET: SurveyDataset = {
  surveyId: "s1",
  revisionId: "r1",
  title: "测试问卷",
  responseCount: 2,
  variables: [
    {
      id: "q_grade",
      label: "年级",
      kind: "categorical",
      options: [
        { id: "g1", label: "大一" },
        { id: "g2", label: "大二" },
      ],
    },
    {
      id: "q_pu1",
      label: "感知有用性1",
      kind: "ordinal",
      options: [
        { id: "1", label: "1" },
        { id: "5", label: "5" },
      ],
    },
    {
      id: "q_delta",
      label: "变化量",
      kind: "number",
    },
    {
      id: "q_open",
      label: "建议",
      kind: "text",
    },
  ],
  rows: [
    {
      responseId: "resp-1",
      values: { q_grade: "g1", q_pu1: 5, q_delta: -2.5, q_open: "=HYPERLINK(\"bad\")\n第二行" },
      missing: {},
      completedAt: "2026-12-06T00:00:00.000Z",
      durationMs: 42_000,
    },
    {
      responseId: "resp-2",
      values: { q_grade: "g2", q_pu1: 2, q_delta: 3, q_open: "挺好的" },
      missing: {},
      completedAt: "2026-12-06T00:01:00.000Z",
      durationMs: 12_000,
    },
  ],
};

describe("export-spss", () => {
  it("builds UTF-8 BOM Excel CSV with labels, exclusion status, and formula neutralization", () => {
    const csv = buildExcelLabelsCsv(DATASET, [
      { responseId: "resp-2", reason: "极速作答" },
    ]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("大一");
    expect(csv).toContain("已排除");
    expect(csv).toContain("极速作答");
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain(",-2.5,");
  });

  it("builds SPSS coded CSV and matching .sps syntax with valid terminators, negative numbers, and flattened newlines", () => {
    const { csv, syntax } = buildSpssExport(DATASET, [
      { responseId: "resp-2", reason: "极速作答" },
    ]);
    expect(csv).toContain("case_no,duration_sec,sample_included,q_grade,q_pu1,q_delta,q_open");
    expect(csv).toContain("1,42,1,1,5,-2.5,");
    expect(csv).not.toContain("'-2.5");
    expect(csv.split("\r\n")).toHaveLength(3);
    expect(syntax).toContain("q_open A2000");
    expect(syntax).toContain("VARIABLE LABELS");
    expect(syntax).toContain("q_grade '年级'");
    expect(syntax).toContain("VALUE LABELS q_grade 1 '大一' 2 '大二'.");
    expect(syntax).toContain("VALUE LABELS sample_included 1 '有效' 0 '已排除'.");
    for (const line of syntax.split("\n").filter((l) => l.startsWith("*"))) {
      expect(line.endsWith(".")).toBe(true);
    }
  });

  it("computes construct composite scores (with reverse coding and minValid) in Excel CSV and SPSS exports", () => {
    const withConstructs: SurveyDataset = {
      ...DATASET,
      variables: [
        {
          id: "m1.r1",
          label: "正向题",
          kind: "ordinal",
          options: [
            { id: "1", label: "很不同意" },
            { id: "5", label: "很同意" },
          ],
        },
        {
          id: "m1.r2",
          label: "反向题",
          kind: "ordinal",
          options: [
            { id: "1", label: "很不同意" },
            { id: "5", label: "很同意" },
          ],
        },
      ],
      constructs: [
        {
          id: "wellbeing",
          label: "幸福感",
          questionIds: ["m1"],
          scoring: { method: "mean", reverseVariableIds: ["m1.r2"], minValid: 2 },
        },
      ],
      rows: [
        { responseId: "r1", values: { "m1.r1": 5, "m1.r2": 1 }, missing: {}, durationMs: 30000 },
        { responseId: "r2", values: { "m1.r1": 4, "m1.r2": null }, missing: { "m1.r2": "unanswered" }, durationMs: 25000 },
      ],
    };
    const { csv, syntax } = buildSpssExport(withConstructs, []);
    // r1: m1.r1=5, reversed m1.r2=(1+5-1)=5 => mean = 5; r2: only 1 valid < minValid(2) => empty
    const rows = csv.split("\r\n");
    expect(rows[0]).toContain("score_wellbeing");
    expect(rows[1]!.endsWith(",5")).toBe(true);
    expect(rows[2]!.endsWith(",")).toBe(true);
    expect(syntax).toContain("score_wellbeing F8.4");
    expect(syntax).toContain("score_wellbeing '幸福感（构念均分）'");

    const excel = buildExcelLabelsCsv(withConstructs, []);
    expect(excel).toContain("幸福感（构念得分）");
  });
});
