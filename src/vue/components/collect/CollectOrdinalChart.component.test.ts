import { describe, expect, it } from "vitest";
import type { NpsSummary } from "../../lib/summary.js";
import { mountSurveysComponent } from "../../test-mount.js";
import CollectOrdinalChart from "./CollectOrdinalChart.vue";

describe("CollectOrdinalChart", () => {
  const nps: NpsSummary = {
    view: "nps",
    title: "推荐意愿",
    answered: 10,
    unanswered: 0,
    exposed: 10,
    detractors: 2,
    passives: 3,
    promoters: 5,
    netPercent: 30,
    buckets: Array.from({ length: 11 }, (_, i) => ({
      id: String(i),
      label: String(i),
      count: i === 10 ? 5 : i === 8 ? 3 : i === 3 ? 2 : 0,
    })),
  };

  it("渲染 NPS 贬损/中立/推荐三段并支持联动筛选与淡化态标记", async () => {
    const wrapper = mountSurveysComponent(CollectOrdinalChart, {
      props: { nps, activeKey: "promoter" },
    });

    const det = wrapper.find(".nps-band__seg--detractor");
    const pas = wrapper.find(".nps-band__seg--passive");
    const pro = wrapper.find(".nps-band__seg--promoter");

    expect(det.text()).toBe("20%");
    expect(pas.text()).toBe("30%");
    expect(pro.text()).toBe("50%");

    expect(det.classes()).toContain("is-dimmed");
    expect(pas.classes()).toContain("is-dimmed");
    expect(pro.classes()).not.toContain("is-dimmed");

    await det.trigger("click");
    expect(wrapper.emitted("select")).toEqual([
      [{ key: "detractor", label: "贬损者（0–6）", kind: "nps-zone" }],
    ]);
    wrapper.unmount();
  });
});
