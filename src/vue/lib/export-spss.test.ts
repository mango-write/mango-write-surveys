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

  it("computes construct composite scores aligned with in-app ordinal positions, reverse coding, and invalid config guards", () => {
    const scale5 = [
      { id: "1", label: "1" },
      { id: "2", label: "2" },
      { id: "3", label: "3" },
      { id: "4", label: "4" },
      { id: "5", label: "5" },
    ];
    const nps0to10 = Array.from({ length: 11 }, (_, i) => ({ id: String(i), label: String(i) }));
    const withConstructs: SurveyDataset = {
      ...DATASET,
      variables: [
        { id: "m1.r1", label: "正向题", kind: "ordinal", options: scale5 },
        { id: "m1.r2", label: "反向题", kind: "ordinal", options: scale5 },
        { id: "nps1", label: "NPS 正向", kind: "ordinal", options: nps0to10 },
        { id: "nps2", label: "NPS 反向", kind: "ordinal", options: nps0to10 },
      ],
      constructs: [
        {
          id: "wellbeing",
          label: "幸福感",
          questionIds: ["m1"],
          scoring: { method: "mean", reverseVariableIds: ["m1.r2"], minValid: 2 },
        },
        {
          id: "nps_pair",
          label: "推荐度",
          questionIds: ["nps1", "nps2"],
          scoring: { method: "mean", reverseVariableIds: ["nps2"], minValid: 2 },
        },
        {
          // 非法 minValid > items.length：应跳过不导出，与站内引擎一致
          id: "invalid_min",
          label: "无效构念",
          questionIds: ["m1"],
          scoring: { method: "mean", reverseVariableIds: [], minValid: 5 },
        },
      ],
      rows: [
        {
          responseId: "r1",
          values: { "m1.r1": 5, "m1.r2": 1, nps1: 5, nps2: 0 },
          missing: {},
          durationMs: 30000,
        },
        {
          responseId: "r2",
          values: { "m1.r1": 4, "m1.r2": null, nps1: 5, nps2: 10 },
          missing: { "m1.r2": "unanswered" },
          durationMs: 25000,
        },
      ],
    };
    const { csv, syntax } = buildSpssExport(withConstructs, []);
    // r1: m1 -> (5 + (5+1-1))/2 = 5; nps -> pos(5)=6, rev pos(0)=11+1-1=11 => mean = 8.5
    const rows = csv.split("\r\n");
    expect(rows[0]).toContain("score_wellbeing,score_nps_pair");
    expect(rows[0]).not.toContain("score_invalid_min");
    expect(rows[1]!.endsWith(",5,8.5")).toBe(true);
    // r2: m1 < minValid -> empty; nps -> pos(5)=6, rev pos(10)=11+1-11=1 => mean = 3.5
    expect(rows[2]!.endsWith(",,3.5")).toBe(true);
    expect(syntax).toContain("score_wellbeing F8.4");
    expect(syntax).toContain("score_wellbeing '幸福感（构念均分）'");
    expect(syntax).toContain("score_nps_pair '推荐度（构念均分）'");

    const excel = buildExcelLabelsCsv(withConstructs, []);
    expect(excel).toContain("幸福感（构念得分）");
    expect(excel).not.toContain("无效构念");
  });
});
