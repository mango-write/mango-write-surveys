import { describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { mountSurveysComponent } from "../test-mount.js";
import { makeDefinition } from "../../core/test-fixtures.js";
import type { SurveyReviewDelivery } from "../../contracts/index.js";
import SurveyProposeBar from "./SurveyProposeBar.vue";
import type { AppliedAiEditSummary } from "../lib/propose-summary.js";

const reviewReport: SurveyReviewDelivery = {
  type: "survey_review",
  surveyId: "s1",
  operationId: "rev-1",
  baseDraftVersion: 1,
  summary: "优化题干表述",
  findings: [
    {
      id: "f1",
      questionId: "q1",
      title: "补充回忆期",
      severity: "major",
      reason: "缺少回忆期",
      recommendation: "补充过去四周",
      suggestedOps: [{ op: "update_question", questionId: "q1", patch: { title: "过去四周的使用情况" } }],
    },
    {
      id: "f2",
      questionId: "q2",
      title: "拆分双关题",
      severity: "minor",
      reason: "包含两个维度",
      recommendation: "拆成两题",
    },
  ],
};

function mountBar(props: Partial<InstanceType<typeof SurveyProposeBar>["$props"]> = {}) {
  return mountSurveysComponent(SurveyProposeBar, {
    props: {
      definition: makeDefinition(),
      canWrite: true,
      reviewReport,
      reviewStale: false,
      reviewBusy: false,
      reviewApplying: false,
      canPreviewBatch: false,
      recentAiEdit: null,
      canUndoEdit: false,
      ...props,
    },
  });
}

describe("画布顶部 Propose 步进审阅条", () => {
  it("review 态支持步进定位、批量预览与全部忽略（不跳过 Diff 直接应用）", async () => {
    const wrapper = mountBar({ canPreviewBatch: true });
    expect(wrapper.text()).toContain("AI 建议 · 1 / 2");
    expect(wrapper.text()).toContain("补充回忆期");
    expect(wrapper.findAll("button").some((b) => b.text() === "应用此条")).toBe(false);

    await wrapper.find(".propose-bar__target").trigger("click");
    expect(wrapper.emitted("locate")).toEqual([[{ kind: "question", questionId: "q1" }]]);

    await wrapper.findAll("button").find((b) => b.text() === "预览修改")!.trigger("click");
    expect(wrapper.emitted("previewBatch")).toHaveLength(1);

    await wrapper.find('button[aria-label="下一条"]').trigger("click");
    expect(wrapper.text()).toContain("AI 建议 · 2 / 2");
    expect(wrapper.text()).toContain("拆分双关题");
    expect(wrapper.emitted("locate")?.at(-1)).toEqual([{ kind: "question", questionId: "q2" }]);

    await wrapper.findAll("button").find((b) => b.text() === "全部忽略")!.trigger("click");
    expect(wrapper.emitted("dismissAll")).toHaveLength(1);
    wrapper.unmount();
  });

  it("过期 AI 改动（staleAiEdit）合入同一审阅槽位，支持仍要应用与丢弃", async () => {
    const wrapper = mountBar({
      staleAiEdit: { summary: "AI 改题", count: 1 },
    });
    expect(wrapper.text()).toContain("AI 的修改基于较早的草稿版本");
    await wrapper.findAll("button").find((b) => b.text() === "仍要应用")!.trigger("click");
    expect(wrapper.emitted("applyStaleEdit")).toHaveLength(1);
    await wrapper.findAll("button").find((b) => b.text() === "丢弃")!.trigger("click");
    expect(wrapper.emitted("dismissStaleEdit")).toHaveLength(1);
    wrapper.unmount();
  });

  it("review 过期态显示重新检查与全部忽略，隐藏应用按钮", async () => {
    const wrapper = mountBar({ reviewStale: true });
    expect(wrapper.text()).toContain("问卷已修改 · 2 条待重检");
    expect(wrapper.findAll("button").some((b) => b.text() === "应用此条")).toBe(false);

    await wrapper.findAll("button").find((b) => b.text() === "重新检查")!.trigger("click");
    expect(wrapper.emitted("recheck")).toHaveLength(1);
    wrapper.unmount();
  });

  it("只读态降级为可复制建议条，不暴露应用与忽略", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const wrapper = mountBar({ canWrite: false });
    expect(wrapper.findAll("button").some((b) => b.text() === "应用此条")).toBe(false);
    expect(wrapper.findAll("button").some((b) => b.text() === "全部忽略")).toBe(false);

    await wrapper.findAll("button").find((b) => b.text() === "复制建议")!.trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]?.[0]).toContain("补充回忆期");
    expect(wrapper.text()).toContain("已复制");
    wrapper.unmount();
  });

  it("edit 态展示改动定位步进、撤销修改与收起按钮", async () => {
    const recentAiEdit: AppliedAiEditSummary = {
      operationId: "edit-1",
      summary: "精简前两题表述",
      count: 2,
      questionIds: ["q1", "q2"],
      coverChanged: false,
      readOnly: false,
    };
    const wrapper = mountBar({
      reviewReport: null,
      recentAiEdit,
      canUndoEdit: true,
    });
    expect(wrapper.text()).toContain("AI 刚修改 2 处");
    expect(wrapper.text()).toContain("1/2 · 第 1 题");

    await wrapper.find('button[aria-label="下一条"]').trigger("click");
    expect(wrapper.text()).toContain("2/2 · 第 2 题");
    expect(wrapper.emitted("locate")).toEqual([[{ kind: "question", questionId: "q2" }]]);

    await wrapper.findAll("button").find((b) => b.text() === "撤销修改")!.trigger("click");
    expect(wrapper.emitted("undoEdit")).toHaveLength(1);

    await wrapper.find('button[aria-label="收起提示"]').trigger("click");
    expect(wrapper.emitted("dismissEdit")).toHaveLength(1);
    wrapper.unmount();
  });

  it("只读态收到 survey_edit 降级为可复制浮条且不暴露撤销按钮", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const recentAiEdit: AppliedAiEditSummary = {
      operationId: "edit-ro",
      summary: "建议精简标题",
      count: 1,
      questionIds: [],
      coverChanged: false,
      readOnly: true,
      copyText: "建议精简标题\n- set_meta: {\"title\":\"新标题\"}",
    };
    const wrapper = mountBar({
      canWrite: false,
      reviewReport: null,
      recentAiEdit,
      canUndoEdit: false,
    });
    expect(wrapper.text()).toContain("只读视图 · AI 建议修改 1 处");
    expect(wrapper.findAll("button").some((b) => b.text() === "撤销修改")).toBe(false);

    await wrapper.findAll("button").find((b) => b.text() === "复制建议")!.trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(recentAiEdit.copyText);
    wrapper.unmount();
  });
});
