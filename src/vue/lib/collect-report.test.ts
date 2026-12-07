import { describe, expect, it } from "vitest";
import type { SurveyDefinition } from "../../contracts/index.js";
import type { SurveyDataset } from "./dataset.js";
import {
  buildCollectionPulse,
  buildConstructOverview,
  buildQuestionTakeaway,
  filterRowsByCrossFilters,
  organizeCollectReport,
} from "./collect-report.js";
import { summarizeDataset } from "./summary.js";

let seq = 0;
function makeRow(
  values: Record<string, unknown>,
  options: {
    missing?: Record<string, "unanswered" | "not_displayed">;
    completedAt?: string;
    durationMs?: number;
  } = {},
): SurveyDataset["rows"][number] {
  seq += 1;
  return {
    responseId: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    values: values as SurveyDataset["rows"][number]["values"],
    missing: options.missing ?? {},
    completedAt: options.completedAt,
    durationMs: options.durationMs,
  };
}

function makeDataset(
  variables: SurveyDataset["variables"],
  rows: SurveyDataset["rows"],
  extra: Partial<SurveyDataset> = {},
): SurveyDataset {
  return {
    surveyId: "00000000-0000-4000-8000-000000000001",
    revisionId: "00000000-0000-4000-8000-000000000002",
    title: "测试问卷",
    variables,
    rows,
    responseCount: rows.length,
    ...extra,
  };
}

describe("buildCollectionPulse", () => {
  it("跨多天正式回收生成连续补零每日提交桶并标记当天进行中", () => {
    const rows = [
      makeRow({}, { completedAt: "2026-05-01T10:00:00Z", durationMs: 30_000 }),
      makeRow({}, { completedAt: "2026-05-01T12:00:00Z", durationMs: 45_000 }),
      makeRow({}, { completedAt: "2026-05-03T09:00:00Z", durationMs: 90_000 }),
    ];
    const pulse = buildCollectionPulse(rows, rows, {
      isSynthetic: false,
      now: new Date("2026-05-03T15:00:00Z"),
    });
    expect(pulse.timeline?.granularity).toBe("day");
    expect(pulse.timeline?.buckets.map((b) => b.count)).toEqual([2, 0, 1]);
    expect(pulse.timeline?.buckets.at(-1)?.isOngoing).toBe(true);
    expect(pulse.duration?.medianMs).toBe(45_000);
    expect(pulse.duration?.validCount).toBe(3);
  });

  it("合成批次不画真实提交趋势与作答耗时", () => {
    const rows = [
      makeRow({}, { completedAt: "2026-05-01T10:00:00Z", durationMs: 30_000 }),
      makeRow({}, { completedAt: "2026-05-03T10:00:00Z", durationMs: 60_000 }),
    ];
    const pulse = buildCollectionPulse(rows, rows, { isSynthetic: true });
    expect(pulse.timeline).toBeNull();
    expect(pulse.duration).toBeNull();
  });
});

describe("buildConstructOverview", () => {
  it("按构念配置逐人计算反向计分均分并校验量尺一致性", () => {
    const scaleOpts = [1, 2, 3, 4, 5].map((n) => ({ id: String(n), label: String(n) }));
    const ds = makeDataset(
      [
        { id: "c1_a", label: "有用性1", kind: "ordinal", options: scaleOpts },
        { id: "c1_b", label: "有用性2(反)", kind: "ordinal", options: scaleOpts },
        { id: "c2_a", label: "易用性1", kind: "ordinal", options: scaleOpts },
        { id: "c2_b", label: "易用性2", kind: "ordinal", options: scaleOpts },
      ],
      [
        makeRow({ c1_a: 5, c1_b: 1, c2_a: 3, c2_b: 3 }),
        makeRow({ c1_a: 4, c1_b: 2, c2_a: 2, c2_b: 4 }),
      ],
      {
        constructs: [
          {
            id: "u",
            label: "感知有用性",
            questionIds: ["c1_a", "c1_b"],
            scoring: { method: "mean", reverseVariableIds: ["c1_b"], minValid: 2 },
          },
          {
            id: "e",
            label: "感知易用性",
            questionIds: ["c2_a", "c2_b"],
            scoring: { method: "mean", reverseVariableIds: [], minValid: 2 },
          },
        ],
      },
    );
    const overview = buildConstructOverview(ds);
    expect(overview?.comparableScale).toBe(true);
    expect(overview?.sharedMin).toBe(1);
    expect(overview?.sharedMax).toBe(5);
    // c1_b 反向：1 -> 5, 2 -> 4；故第一人 (5+5)/2 = 5，第二人 (4+4)/2 = 4，均值 4.5。
    expect(overview?.items[0]?.mean).toBe(4.5);
    expect(overview?.items[1]?.mean).toBe(3);
  });
});

describe("organizeCollectReport 与口径/证据门槛", () => {
  it("跳题分支缺失率按「该出现（exposed）」作分母，不被未展示答卷稀释", () => {
    const rows = [
      makeRow({ q1: "a" }),
      makeRow({ q1: "a" }),
      makeRow({}, { missing: { q1: "unanswered" } }),
      makeRow({}, { missing: { q1: "unanswered" } }),
      makeRow({}, { missing: { q1: "unanswered" } }),
      // 15 份未展示（被跳题），不应稀释 q1 的缺失率（3/5 = 60%）。
      ...Array.from({ length: 15 }, () => makeRow({}, { missing: { q1: "not_displayed" } })),
    ];
    const ds = makeDataset(
      [
        {
          id: "q1",
          label: "分支题",
          kind: "categorical",
          options: [
            { id: "a", label: "是" },
            { id: "b", label: "否" },
          ],
        },
      ],
      rows,
      { questionTypes: { q1: "single" } },
    );
    const report = organizeCollectReport(ds);
    expect(report.entries[0]?.missingPct).toBe(60);
    expect(report.entries[0]?.highMissing).toBe(true);
    expect(report.entries[0]?.widthTier).toBe("compact");
    expect(report.entries[0]?.takeaway).toEqual({
      kind: "high_missing_small",
      unanswered: 3,
      exposed: 5,
    });
  });

  it("小样本不生成百分比领先句；大样本领先达门槛才输出领先事实", () => {
    const opts = [
      { id: "a", label: "线上" },
      { id: "b", label: "纸质" },
      { id: "c", label: "混合" },
    ];
    const small = summarizeDataset(
      makeDataset(
        [{ id: "q1", label: "渠道", kind: "categorical", options: opts }],
        [
          makeRow({ q1: "a" }),
          makeRow({ q1: "a" }),
          makeRow({ q1: "b" }),
          makeRow({ q1: "c" }),
        ],
      ),
    );
    expect(buildQuestionTakeaway(small[0]!)).toBeNull();

    const largeRows = [
      ...Array.from({ length: 24 }, () => makeRow({ q1: "a" })),
      ...Array.from({ length: 12 }, () => makeRow({ q1: "b" })),
      ...Array.from({ length: 4 }, () => makeRow({ q1: "c" })),
    ];
    const large = summarizeDataset(
      makeDataset([{ id: "q1", label: "渠道", kind: "categorical", options: opts }], largeRows),
    );
    expect(buildQuestionTakeaway(large[0]!)).toMatchObject({
      kind: "choice_lead",
      answered: 40,
      topLabel: "线上",
      topPct: 60,
      leadPp: 30,
    });
  });

  it("按发布定义分页组织章节，空标题分页自动并入上一章", () => {
    const ds = makeDataset(
      [
        { id: "q1", label: "Q1", kind: "text" },
        { id: "q2", label: "Q2", kind: "text" },
        { id: "q3", label: "Q3", kind: "text" },
        { id: "q4", label: "Q4", kind: "text" },
      ],
      [makeRow({ q1: "a", q2: "b", q3: "c", q4: "d" })],
    );
    const def: SurveyDefinition = {
      version: 1,
      title: "T",
      description: "",
      consent: "",
      questions: [
        { id: "q1", type: "text", title: "Q1", required: false },
        { id: "q2", type: "text", title: "Q2", required: false },
        { id: "q3", type: "text", title: "Q3", required: false },
        { id: "q4", type: "text", title: "Q4", required: false },
      ],
      pages: [
        { id: "p1", title: "背景信息", questionIds: ["q1"] },
        { id: "p2", title: "  ", questionIds: ["q2"] },
        { id: "p3", title: "核心评价", questionIds: ["q3", "q4"] },
      ],
    };
    const report = organizeCollectReport(ds, def);
    expect(report.showChapters).toBe(true);
    expect(report.chapters).toHaveLength(2);
    expect(report.chapters[0]?.title).toBe("背景信息");
    expect(report.chapters[0]?.entries.map((e) => e.summary.questionId)).toEqual(["q1", "q2"]);
    expect(report.chapters[1]?.title).toBe("核心评价");
    expect(report.chapters[1]?.entries.map((e) => e.summary.questionId)).toEqual(["q3", "q4"]);
  });

  it("图表联动筛选支持单选/多选/量表/NPS 分区并可排除本题实现单点切换", () => {
    const rows = [
      makeRow({ role: "grad", score: 5, nps: 10, tags: ["a", "b"] }),
      makeRow({ role: "grad", score: 3, nps: 7, tags: ["a"] }),
      makeRow({ role: "undergrad", score: 5, nps: 4, tags: ["b"] }),
    ];
    const filters = [
      { questionId: "role", questionTitle: "身份", valueKey: "grad", valueLabel: "研究生", kind: "choice" as const },
      { questionId: "nps", questionTitle: "推荐", valueKey: "promoter", valueLabel: "推荐者", kind: "nps-zone" as const },
    ];
    expect(filterRowsByCrossFilters(rows, filters)).toHaveLength(1);
    // 排除 role 自身时，仅保留 nps=promoter 筛选，方便在 role 卡片原地切换其他身份。
    expect(filterRowsByCrossFilters(rows, filters, "role")).toHaveLength(1);
    expect(filterRowsByCrossFilters(rows, [filters[0]!], "role")).toHaveLength(3);
  });
});
