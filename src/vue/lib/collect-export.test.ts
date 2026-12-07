import { describe, expect, it } from "vitest";
import type { SurveyDataset } from "./dataset.js";
import { buildCollectionPulse, organizeCollectReport } from "./collect-report.js";
import { renderCollectBriefingHtml } from "./collect-export.js";

describe("renderCollectBriefingHtml", () => {
  it("转义题干与选项并默认省略开放文本原文，同时保留合成样本边界声明", () => {
    const ds: SurveyDataset = {
      surveyId: "00000000-0000-4000-8000-000000000001",
      revisionId: "00000000-0000-4000-8000-000000000002",
      title: "问卷 <script>alert(1)</script>",
      variables: [
        {
          id: "q1",
          label: "渠道 <b>选择</b>",
          kind: "categorical",
          options: [
            { id: "a", label: "线上 <img src=x>" },
            { id: "b", label: "线下" },
          ],
        },
        { id: "q2", label: "开放建议", kind: "text" },
      ],
      rows: [
        { responseId: "r1", values: { q1: "a", q2: "受访者隐私原文XYZ" }, missing: {} },
        { responseId: "r2", values: { q1: "b", q2: "另一条隐私原文ABC" }, missing: {} },
      ],
      responseCount: 2,
      questionTypes: { q1: "single", q2: "text" },
    };

    const report = organizeCollectReport(ds);
    const pulse = buildCollectionPulse(ds.rows, ds.rows, { isSynthetic: true });
    const html = renderCollectBriefingHtml({
      dataset: ds,
      activeCount: 2,
      excludedCount: 0,
      revisionNumber: 2,
      isSynthetic: true,
      syntheticBatchName: "模拟批次 #1",
      health: null,
      pulse,
      report,
      generatedAtText: "2026-12-07 15:00",
      cutoffText: "",
      labels: {
        brandProduct: "MangoWrite",
        eyebrow: "采集研报",
        realSourceBadge: "真实回收",
        syntheticBadge: "AI 模拟数据",
        syntheticBoundary: "当前为合成数据，不可替代真实人工调查。",
        revisionTag: (n) => `v${n}`,
        goalLabel: "研究问题",
        populationLabel: "计划招募对象",
        includedLabel: "份纳入分析",
        submittedLabel: (n) => `已提交 ${n} 份`,
        excludedLabel: (n) => `排除 ${n} 份`,
        medianDurationLabel: "中位耗时",
        cutoffLabel: (t) => `截至 ${t}`,
        exportedAtLabel: (t, tz) => `${t} (${tz})`,
        constructTitle: "构念概览",
        itemCol: "题项",
        meanLabel: "均值",
        medianLabel: "中位数",
        sdLabel: "SD",
        firstChoiceLabel: "首推率",
        avgRankLabel: "平均位次",
        answeredMeta: (n, exposed) => `已答 ${n}/${exposed}`,
        notDisplayedMeta: (n) => `跳题 ${n}`,
        multiHint: "可多选",
        textPrivacyNote: (a, e) => `开放文本收到 ${a}/${e} 份，默认不含原文。`,
        kindLabel: () => "单选",
        formatTakeaway: () => "",
        detractorsLabel: "贬损",
        passivesLabel: "中立",
        promotersLabel: "推荐",
        partialRankingNote: "部分排名",
        timelineTitle: () => "每日新增",
        footerProvenance: "确定性生成",
      },
    });

    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<img src=x>");
    expect(html).not.toContain("受访者隐私原文XYZ");
    expect(html).toContain("开放文本收到 2/2 份，默认不含原文");
    expect(html).toContain("模拟批次 #1");
    expect(html).toContain("当前为合成数据");
  });
});
