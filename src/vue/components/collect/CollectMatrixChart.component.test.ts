import { describe, expect, it } from "vitest";
import type { MatrixSummary } from "../../lib/summary.js";
import { mountSurveysComponent } from "../../test-mount.js";
import CollectMatrixChart from "./CollectMatrixChart.vue";

describe("CollectMatrixChart", () => {
  it("矩阵多选热力表统一 --bg-surface 与 --accent 连续混色（上限 32%），不使用 is-dark-cell", () => {
    const summary: MatrixSummary = {
      view: "matrix",
      title: "矩阵多选",
      rowView: "multi",
      scaleLabels: ["选项 A", "选项 B", "选项 C"],
      isBipolarLikert: false,
      answered: 10,
      unanswered: 0,
      exposed: 10,
      rows: [
        {
          id: "r1",
          label: "维度一",
          summary: {
            view: "choice",
            title: "维度一",
            multi: true,
            medianSelectedCount: 1,
            answered: 10,
            unanswered: 0,
            exposed: 10,
            options: [
              { id: "a", label: "选项 A", count: 10 }, // 100% -> 32% mix
              { id: "b", label: "选项 B", count: 5 },  // 50% -> 16% mix
              { id: "c", label: "选项 C", count: 0 },  // 0 -> --bg-surface
            ],
          },
        },
      ],
    };

    const wrapper = mountSurveysComponent(CollectMatrixChart, {
      props: { summary },
    });

    const cells = wrapper.findAll(".heatmap-cell");
    expect(cells).toHaveLength(3);
    expect(cells.every((cell) => !cell.classes().includes("is-dark-cell"))).toBe(true);
    expect(cells[0]!.attributes("style")).toContain("--heatmap-mix: 32.00%");
    expect(cells[1]!.attributes("style")).toContain("--heatmap-mix: 16.00%");
    expect(cells[2]!.attributes("style")).toContain("--heatmap-mix: 0.00%");
    wrapper.unmount();
  });

  it("量表矩阵段颜色使用已定义的语义 token（双极含 danger / fill-strong / accent-solid）", () => {
    const summary: MatrixSummary = {
      view: "matrix",
      title: "量表矩阵",
      rowView: "ordinal",
      scaleLabels: ["非常不同意", "不同意", "中立", "同意", "非常同意"],
      isBipolarLikert: true,
      answered: 10,
      unanswered: 0,
      exposed: 10,
      rows: [
        {
          id: "r1",
          label: "题项 1",
          summary: {
            view: "ordinal",
            title: "题项 1",
            answered: 10,
            unanswered: 0,
            exposed: 10,
            mean: 3.5,
            sd: 1.1,
            median: 4,
            q1: 3,
            q3: 5,
            top2Count: 6,
            top2Percent: 60,
            bottom2Count: 3,
            bottom2Percent: 30,
            buckets: [
              { id: "1", label: "非常不同意", count: 2 },
              { id: "2", label: "不同意", count: 1 },
              { id: "3", label: "中立", count: 1 },
              { id: "4", label: "同意", count: 3 },
              { id: "5", label: "非常同意", count: 3 },
            ],
          },
        },
      ],
    };

    const wrapper = mountSurveysComponent(CollectMatrixChart, {
      props: { summary },
    });

    const segs = wrapper.findAll(".likert-seg");
    expect(segs).toHaveLength(5);
    expect(segs[0]!.attributes("style")).toContain("var(--danger)");
    expect(segs[0]!.classes()).toContain("is-light-text");
    expect(segs[2]!.attributes("style")).toContain("var(--fill-strong)");
    expect(segs[4]!.attributes("style")).toContain("var(--accent-solid)");
    expect(segs[4]!.classes()).toContain("is-light-text");
    wrapper.unmount();
  });
});
