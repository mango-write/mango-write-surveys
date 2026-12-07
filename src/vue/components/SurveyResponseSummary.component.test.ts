// 逐题摘要组件用例：各题型的呈现、空态、长文本收敛与展开。
import { describe, expect, it } from "vitest";
import { defineComponent, ref } from "vue";
import { flushPromises } from "@vue/test-utils";

import SurveyResponseSummary from "./SurveyResponseSummary.vue";
import type { SurveyDataset } from "../lib/dataset.js";
import { mountSurveysComponent } from "../test-mount.js";

let responseSeq = 0;
function row(
  values: Record<string, unknown>,
  missing: Record<string, string> = {},
): SurveyDataset["rows"][number] {
  responseSeq += 1;
  return {
    responseId: `00000000-0000-4000-8000-${String(responseSeq).padStart(12, "0")}`,
    values: values as SurveyDataset["rows"][number]["values"],
    missing: missing as SurveyDataset["rows"][number]["missing"],
  };
}

function dataset(
  variables: SurveyDataset["variables"],
  rows: SurveyDataset["rows"],
  responseCount = rows.length,
  questionTypes?: SurveyDataset["questionTypes"],
): SurveyDataset {
  return {
    surveyId: "00000000-0000-4000-8000-000000000001",
    revisionId: "00000000-0000-4000-8000-000000000002",
    title: "Survey",
    variables,
    rows,
    responseCount,
    ...(questionTypes ? { questionTypes } : {}),
  };
}

async function render(ds: SurveyDataset, revisionNumber: number | null = 3) {
  const wrapper = mountSurveysComponent(SurveyResponseSummary, {
    props: { dataset: ds, revisionNumber },
  });
  await flushPromises();
  return wrapper;
}

describe("SurveyResponseSummary（issue #217）", () => {
  it("标注口径版本；0 份答卷给空态而不是一堆零卡片", async () => {
    const empty = await render(
      dataset(
        [{ id: "q1", label: "Q1", kind: "categorical", options: [{ id: "a", label: "A" }] }],
        [],
        0,
      ),
    );
    expect(empty.text()).toContain("还没有可摘要的答卷");
    expect(empty.find(".summary-card").exists()).toBe(false);
    empty.unmount();

    const withRows = await render(
      dataset([{ id: "q1", label: "Q1", kind: "categorical", options: [{ id: "a", label: "A" }] }], [
        row({ q1: "a" }),
      ]),
    );
    expect(withRows.text()).not.toContain("口径：发布版本 3");
    expect(withRows.findAll(".summary-card")).toHaveLength(1);
    withRows.unmount();
  });

  it("2–5 项单选默认渲染环形图并支持一键切换条形图与点击联动筛选", async () => {
    const wrapper = await render(
      dataset(
        [
          {
            id: "q1",
            label: "Role",
            kind: "categorical",
            options: [
              { id: "grad", label: "研究生" },
              { id: "under", label: "本科生" },
            ],
          },
          {
            id: "q2",
            label: "Channel",
            kind: "categorical",
            options: [
              { id: "web", label: "官网" },
              { id: "friend", label: "朋友" },
              { id: "paper", label: "海报" },
            ],
          },
        ],
        [
          row({ q1: "grad", q2: "web" }),
          row({ q1: "grad", q2: "web" }),
          row({ q1: "under", q2: "friend" }),
        ],
      ),
    );
    const cards = wrapper.findAll(".summary-card");
    expect(cards[0]!.find(".donut-svg").exists()).toBe(true);
    expect(cards[0]!.text()).toContain("研究生");
    expect(cards[0]!.text()).toContain("66.7%");

    // 点击「研究生」联动筛选，Q2 实时重算为仅 2 份研究生答卷。
    await cards[0]!.findAll(".donut-legend__row")[0]!.trigger("click");
    await flushPromises();
    expect(wrapper.find(".cross-filter-bar").text()).toContain("命中 2 / 3 份");
    expect(cards[1]!.text()).toContain("100%");

    // 切换 Q1 环形图 -> 横向条形图。
    await cards[0]!.find('button[aria-label="切换环形图 / 条形图"]').trigger("click");
    await flushPromises();
    expect(cards[0]!.find(".donut-svg").exists()).toBe(false);
    expect(cards[0]!.findAll(".bar-row")).toHaveLength(2);
    wrapper.unmount();
  });

  it("NPS 给三段占比与净值（题型徽章 = 发布定义的真实题型）", async () => {
    const wrapper = await render(
      dataset(
        [
          {
            id: "q1",
            label: "Recommend",
            kind: "ordinal",
            options: Array.from({ length: 11 }, (_, i) => ({
              id: String(i),
              label: String(i),
            })),
          },
        ],
        [row({ q1: 9 }), row({ q1: 9 }), row({ q1: 7 }), row({ q1: 2 })],
        4,
        { q1: "nps" },
      ),
    );
    const card = wrapper.find(".summary-card");
    expect(card.text()).toContain("推荐者（9–10）");
    expect(card.text()).toContain("50%");
    expect(card.find(".q-card__badge").text()).toBe("+25NPS");
    expect(card.find(".nps-distribution").attributes("open")).toBeUndefined();
    expect(card.find(".summary-kind").text()).toBe("NPS");
    expect(card.find(".summary-kind--inferred").exists()).toBe(false);
    wrapper.unmount();
  });

  it("0–10 量表按 scale 题型呈现分布 + 均值，不被 NPS 化（M1）", async () => {
    const wrapper = await render(
      dataset(
        [
          {
            id: "q1",
            label: "Satisfaction",
            kind: "ordinal",
            options: Array.from({ length: 11 }, (_, i) => ({
              id: String(i),
              label: String(i),
            })),
          },
        ],
        [row({ q1: 9 }), row({ q1: 2 })],
        2,
        { q1: "scale" },
      ),
    );
    const card = wrapper.find(".summary-card");
    expect(card.find(".summary-kind").text()).toBe("量表");
    expect(card.find(".q-card__badge").text()).toBe("5.5均值");
    expect(card.find(".nps-segments").exists()).toBe(false);
    expect(card.find(".summary-kind--inferred").exists()).toBe(false);
    expect(card.findAll(".col-chart__item")).toHaveLength(11);
    wrapper.unmount();
  });

  it("定义不可得时回落形状推断：NPS 卡带「按变量形状推断」角标，Time 显示 Time 徽章（M1/minor①）", async () => {
    const npsCard = await render(
      dataset(
        [
          {
            id: "q1",
            label: "Recommend",
            kind: "ordinal",
            options: Array.from({ length: 11 }, (_, i) => ({
              id: String(i),
              label: String(i),
            })),
          },
        ],
        [row({ q1: 9 }), row({ q1: 2 })],
      ),
    );
    const card = npsCard.find(".summary-card");
    // 回落口径仍按形状给 NPS 呈现，但角标明示这是推断。
    expect(card.find(".nps-segments").exists()).toBe(true);
    expect(card.find(".summary-kind--inferred").text()).toBe("按变量形状推断");
    npsCard.unmount();

    // minor①：Time 题徽章显示 Time（真实题型），不再英文错标 Text。
    const timeCard = await render(
      dataset([{ id: "t1", label: "Start", kind: "text" }], [row({ t1: "09:30" })], 1, {
        t1: "time",
      }),
    );
    expect(timeCard.find(".summary-card .summary-kind").text()).toBe("时间");
    timeCard.unmount();
  });

  it("文本回答默认收敛为前 5 条，可展开、可收起", async () => {
    const rows = Array.from({ length: 15 }, (_, i) => row({ note: `answer ${i}` }));
    const wrapper = await render(
      dataset([{ id: "note", label: "Notes", kind: "text" }], rows),
    );
    let items = wrapper.findAll(".text-entries li");
    expect(items).toHaveLength(5);
    const expand = wrapper
      .findAll("button")
      .find((b) => b.text().includes("显示更多"))!;
    expect(expand.text()).toContain("还有 10 条");
    await expand.trigger("click");
    await flushPromises();
    items = wrapper.findAll(".text-entries li");
    expect(items).toHaveLength(15);
    const collapse = wrapper
      .findAll("button")
      .find((b) => b.text() === "收起")!;
    await collapse.trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".text-entries li")).toHaveLength(5);
    wrapper.unmount();
  });

  it("矩阵题每行一组：行标签去掉题干前缀", async () => {
    const wrapper = await render(
      dataset(
        [
          {
            id: "m1.r1",
            label: "Satisfaction·Speed",
            kind: "ordinal",
            options: [
              { id: "1", label: "Bad" },
              { id: "2", label: "Good" },
            ],
          },
          {
            id: "m1.r2",
            label: "Satisfaction·UI",
            kind: "ordinal",
            options: [
              { id: "1", label: "Bad" },
              { id: "2", label: "Good" },
            ],
          },
        ],
        [row({ "m1.r1": 2, "m1.r2": 1 })],
      ),
    );
    const labels = wrapper.findAll(".matrix-row-label").map((node) => node.text());
    expect(labels).toEqual(["Speed", "UI"]);
    wrapper.unmount();
  });

  it("排序题呈现平均位次", async () => {
    const options = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: String(i + 1), label: String(i + 1) }));
    const wrapper = await render(
      dataset(
        [
          { id: "rk.a", label: "Rank·UI", kind: "ordinal", options: options(2) },
          { id: "rk.b", label: "Rank·Speed", kind: "ordinal", options: options(2) },
        ],
        [row({ "rk.a": 1, "rk.b": 2 }), row({ "rk.a": 2, "rk.b": 1 })],
      ),
    );
    const badges = wrapper.findAll(".rank-badge").map((node) => node.text());
    expect(badges).toEqual(["1.5", "1.5"]);
    wrapper.unmount();
  });

  it("5 点 Likert 矩阵渲染顺序 100% 堆叠横条（每题项一行），支持展开原始分档表", async () => {
    const opts = [
      { id: "1", label: "非常不同意" },
      { id: "2", label: "不同意" },
      { id: "3", label: "一般" },
      { id: "4", label: "同意" },
      { id: "5", label: "非常同意" },
    ];
    const wrapper = await render(
      dataset(
        [
          { id: "m1.r1", label: "体验·速度", kind: "ordinal", options: opts },
          { id: "m1.r2", label: "体验·稳定", kind: "ordinal", options: opts },
        ],
        [row({ "m1.r1": 5, "m1.r2": 2 }), row({ "m1.r1": 4, "m1.r2": 3 })],
        2,
        { m1: "matrix_single" },
      ),
    );
    expect(wrapper.findAll(".likert-row")).toHaveLength(2);
    expect(wrapper.findAll(".likert-seq-track")).toHaveLength(2);
    expect(wrapper.find(".matrix-raw-table").exists()).toBe(false);
    await wrapper.find(".matrix-toggle-btn").trigger("click");
    expect(wrapper.find(".matrix-raw-table").exists()).toBe(true);
    wrapper.unmount();
  });

  it("卡片「去分析」按钮标注已有分析数量，点击打开原地浮层直达已有结论或一键发起分析", async () => {
    const PopoverStub = defineComponent({
      name: "Popover",
      emits: ["hide"],
      setup(_props, { emit, expose }) {
        const open = ref(false);
        expose({
          show() {
            open.value = true;
          },
          toggle() {
            open.value = !open.value;
          },
          hide() {
            open.value = false;
            emit("hide");
          },
        });
        return { open };
      },
      template: '<div v-if="open" class="test-popover"><slot /></div>',
    });
    const wrapper = mountSurveysComponent(SurveyResponseSummary, {
      props: {
        dataset: dataset(
          [
            {
              id: "q_role",
              label: "身份",
              kind: "categorical",
              options: [
                { id: "phd", label: "博士生" },
                { id: "master", label: "硕士生" },
              ],
            },
            {
              id: "q_score",
              label: "满意度",
              kind: "ordinal",
              options: [
                { id: "1", label: "1" },
                { id: "5", label: "5" },
              ],
            },
          ],
          [row({ q_role: "phd", q_score: 5 }), row({ q_role: "master", q_score: 3 })],
          2,
          { q_role: "single", q_score: "scale" },
        ),
        revisionNumber: 1,
        canAnalyze: true,
        canWrite: true,
        canAskAi: true,
        relatedRuns: [
          {
            runId: "run-1",
            analysisId: "an-1",
            title: "满意度 · 差异检验",
            kind: "difference",
            variableIds: ["q_score", "q_role"],
          },
        ],
      },
      global: { stubs: { Popover: PopoverStub } },
    });
    await flushPromises();

    const triggers = wrapper.findAll(".q-analyze-trigger");
    expect(triggers).toHaveLength(2);
    expect(triggers[0]!.classes()).toContain("is-has-runs");
    expect(triggers[0]!.find(".q-analyze-trigger__count").text()).toBe("1");

    // 点击单选题的 ↗ 打开原地浮层（不立即跳转），展示已有结论与选择题专属一键动作。
    await triggers[0]!.trigger("click");
    await flushPromises();
    const pop = wrapper.find(".test-popover");
    expect(pop.exists()).toBe(true);
    expect(pop.text()).toContain("满意度 · 差异检验");
    expect(pop.text()).toContain("按此题分组对比");
    expect(pop.text()).toContain("看交叉分布");
    expect(pop.text()).toContain("让 AI 分析此题");

    // 点击已有分析直接触发 open-run。
    await pop.find(".analyze-menu__item--existing").trigger("click");
    expect(wrapper.emitted("analyze-intent")![0]).toEqual([{ mode: "open-run", runId: "run-1" }]);

    // 再点评分题 ↗，点击一键「对比群体差异」触发 quick-run。
    await triggers[1]!.trigger("click");
    await flushPromises();
    const scoreQuickBtn = wrapper
      .findAll(".test-popover .analyze-menu__item")
      .find((b) => b.text().includes("对比群体差异"))!;
    await scoreQuickBtn.trigger("click");
    expect(wrapper.emitted("analyze-intent")![1]).toEqual([
      { mode: "quick-run", variableId: "q_score", intent: "difference" },
    ]);
    wrapper.unmount();
  });
});
