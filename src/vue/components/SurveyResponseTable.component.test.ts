import { describe, expect, it } from "vitest";
import { flushPromises } from "@vue/test-utils";
import type { SurveyDataset } from "../lib/dataset.js";
import { mountSurveysComponent } from "../test-mount.js";
import SurveyResponseTable from "./SurveyResponseTable.vue";

const dataset: SurveyDataset = {
  surveyId: "s-1",
  revisionId: "r-1",
  title: "满意度调研",
  responseCount: 1,
  variables: [
    {
      id: "q1",
      label: "满意度",
      kind: "ordinal",
      options: [
        { id: "1", label: "不满意" },
        { id: "5", label: "非常满意" },
      ],
    },
  ],
  rows: [
    {
      responseId: "resp-1",
      completedAt: "2026-01-01T12:00:00Z",
      durationMs: 42_000,
      values: { q1: "5" },
      missing: {},
    },
  ],
};

function mountTable(attachTo?: HTMLElement) {
  return mountSurveysComponent(SurveyResponseTable, {
    props: {
      dataset,
      exclusions: [],
      canWrite: true,
    },
    ...(attachTo ? { attachTo } : {}),
  });
}

describe("SurveyResponseTable 单弹窗排除流程 (SUR-P0-01)", () => {
  it("详情弹窗内点击「排除此份答卷」在同一个 Dialog 内切换步骤；支持返回详情与两段 Escape 回焦", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const wrapper = mountTable(host);
    await flushPromises();

    try {
      const trigger = wrapper.find(".record-link");
      expect(trigger.exists()).toBe(true);
      (trigger.element as HTMLElement).focus();
      await trigger.trigger("click");
      await flushPromises();

      // 只存在唯一一个可见 Dialog
      expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
      expect(document.body.textContent).toContain("答卷详情 · 第 1 份");

      // 点击「排除此份答卷」切换到排除原因步骤，不叠开第二个 Dialog
      const excludeBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("排除此份答卷"),
      )!;
      expect(excludeBtn).toBeDefined();
      excludeBtn.click();
      await flushPromises();

      expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
      expect(document.body.textContent).toContain("排除样本");
      expect(document.body.querySelector("textarea")).toBeTruthy();
      const backBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("返回详情"),
      );
      expect(backBtn).toBeDefined();

      // 第 1 次 Escape：从排除步骤退回详情步骤，Dialog 仍保持开启
      const textarea = document.body.querySelector("textarea")!;
      textarea.focus();
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await flushPromises();

      expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
      expect(document.body.textContent).toContain("答卷详情 · 第 1 份");
      expect(document.body.querySelector("textarea")).toBeNull();

      // 再次进入排除步骤并测试「返回详情」按钮
      const excludeBtn2 = Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("排除此份答卷"),
      )!;
      excludeBtn2.click();
      await flushPromises();
      expect(document.body.querySelector("textarea")).toBeTruthy();

      const backBtn2 = Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("返回详情"),
      )!;
      backBtn2.click();
      await flushPromises();
      expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
      expect(document.body.textContent).toContain("答卷详情 · 第 1 份");

      // 第 2 次 Escape：关闭弹窗并回焦原触发器
      const activeInDialog = document.activeElement as HTMLElement;
      expect(document.body.querySelector('[role="dialog"]')?.contains(activeInDialog)).toBe(true);
      activeInDialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      await flushPromises();

      expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(0);
      expect(document.activeElement).toBe(trigger.element);
    } finally {
      wrapper.unmount();
      host.remove();
    }
  });

  it("在详情弹窗排除步骤输入原因确认后发出 exclusions 并留在详情视图", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const wrapper = mountTable(host);
    await flushPromises();

    try {
      await wrapper.find(".record-link").trigger("click");
      await flushPromises();

      const excludeBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("排除此份答卷"),
      )!;
      excludeBtn.click();
      await flushPromises();

      const presetBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("极速作答"),
      )!;
      presetBtn.click();
      await flushPromises();

      const confirmBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.trim() === "排除样本",
      )!;
      confirmBtn.click();
      await flushPromises();

      expect(wrapper.emitted("update:exclusions")).toEqual([
        [[{ responseId: "resp-1", reason: "极速作答" }]],
      ]);
      // 留在详情页，仍只有唯一弹窗
      expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
      expect(document.body.textContent).toContain("答卷详情 · 第 1 份");
    } finally {
      wrapper.unmount();
      host.remove();
    }
  });
});
