import { defineComponent, h, ref } from "vue";
import { describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { createTestHost, mountSurveysComponent } from "../test-mount.js";
import type { SurveyCollectHealth } from "../lib/quality.js";
import SurveyDistributePanel from "./SurveyDistributePanel.vue";

const confirmMocks = vi.hoisted(() => ({ require: vi.fn() }));
vi.mock("@mango-write/ui-vue/lib/confirm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mango-write/ui-vue/lib/confirm")>();
  return {
    ...actual,
    useConfirm: () => ({ require: confirmMocks.require }),
  };
});

const PopoverStub = defineComponent({
  name: "Popover",
  setup(_, { expose, slots }) {
    const visible = ref(false);
    expose({
      toggle: () => {
        visible.value = !visible.value;
      },
      hide: () => {
        visible.value = false;
      },
    });
    return () => (visible.value ? h("div", { class: "popover-stub" }, slots.default?.()) : null);
  },
});

const DialogStub = defineComponent({
  name: "Dialog",
  props: { visible: Boolean, header: String },
  emits: ["update:visible"],
  setup(props, { slots }) {
    return () =>
      props.visible
        ? h("div", { class: "dialog-stub" }, [
            h("div", { class: "dialog-stub__header" }, props.header),
            slots.default?.(),
            h("div", { class: "dialog-stub__footer" }, slots.footer?.()),
          ])
        : null;
  },
});

function mount(
  status: "published" | "paused" | "closed" = "published",
  overrides: {
    completedCount?: number;
    startedCount?: number;
    responseLimit?: number;
    health?: SurveyCollectHealth | null;
  } = {},
) {
  const success = vi.fn();
  const wrapper = mountSurveysComponent(SurveyDistributePanel, {
    props: {
      slug: "survey-share-id",
      status,
      completedCount: overrides.completedCount ?? 5,
      startedCount: overrides.startedCount ?? 8,
      responseLimit: overrides.responseLimit ?? 20,
      canWrite: true,
      health: overrides.health ?? null,
    },
    global: { stubs: { Popover: PopoverStub, Dialog: DialogStub } },
  }, createTestHost({ notify: { success, error: vi.fn(), info: vi.fn() } }));
  return { wrapper, success };
}

describe("单行发放操作栏 + 弹窗修改回收上限", () => {
  it("链接、配额与状态控制收口在单行，二维码按需在 Popover 展示", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const { wrapper, success } = mount();
    await flushPromises();

    expect(wrapper.find(".collect-strip__count").text()).toBe("5 / 20 份");
    expect(wrapper.find(".collect-strip__mini-bar").exists()).toBe(true);
    expect(wrapper.find(".share-qr").exists()).toBe(false);

    await wrapper.find('button[aria-label="问卷填写二维码"]').trigger("click");
    await vi.waitFor(() => expect(wrapper.find(".share-qr").exists()).toBe(true));

    await wrapper.findAll("button").find((button) => button.text() === "复制链接")!.trigger("click");
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/s/survey-share-id`);
    expect(success).toHaveBeenCalledWith("链接已复制");
    wrapper.unmount();
  });

  it("点击「修改上限」弹出确认 Dialog，输入新上限并确认后上报且关闭弹窗", async () => {
    const { wrapper } = mount();
    await flushPromises();

    expect(wrapper.find(".dialog-stub").exists()).toBe(false);
    await wrapper.findAll("button").find((button) => button.text() === "修改上限")!.trigger("click");
    expect(wrapper.find(".dialog-stub").exists()).toBe(true);
    expect(wrapper.find(".dialog-stub__header").text()).toBe("修改回收上限");

    const confirmBtn = () =>
      wrapper.find(".dialog-stub__footer").findAll("button").find((b) => b.text() === "确认修改")!;
    // 未修改值时确认按钮禁用。
    expect(confirmBtn().attributes("disabled")).toBeDefined();

    const input = wrapper.find("#survey-response-limit");
    await input.setValue("50");
    await input.trigger("input");
    await flushPromises();
    expect(confirmBtn().attributes("disabled")).toBeUndefined();

    await confirmBtn().trigger("click");
    expect(wrapper.emitted("update:responseLimit")).toEqual([[50]]);
    expect(wrapper.find(".dialog-stub").exists()).toBe(false);
    wrapper.unmount();
  });

  it("发放操作栏不重复渲染样本健康与耗时指标（归采集研报封面唯一持有）", async () => {
    const { wrapper } = mount("published", {
      health: {
        total: 10,
        valid: 7,
        excluded: 3,
        medianDuration: "42 秒",
        fastCount: 2,
        straightlineCount: 1,
        flaggedCount: 3,
        recentBatchExcluded: 0,
        isSynthetic: false,
        isHistorical: false,
        syntheticBatchName: null,
      },
    });
    expect(wrapper.find(".collect-strip__count").text()).toBe("5 / 20 份");
    expect(wrapper.find(".collect-strip__metrics").exists()).toBe(false);
    expect(wrapper.find(".collect-quality-pill").exists()).toBe(false);
    wrapper.unmount();
  });

  it("满额时进度行标 warn 态，不再叠额外横幅", async () => {
    const full = mount("published", { completedCount: 20, startedCount: 20, responseLimit: 20 });
    expect(full.wrapper.find(".collect-strip__count").classes()).toContain("is-full");
    expect(full.wrapper.find(".mw-message").exists()).toBe(false);
    full.wrapper.unmount();
  });

  it("暂停与关闭只上报一次，关闭确认由工作台统一处理", async () => {
    const { wrapper } = mount();
    await flushPromises();
    await wrapper.findAll("button").find((button) => button.text() === "暂停新作答")!.trigger("click");
    expect(wrapper.emitted("change")).toEqual([["paused"]]);
    await wrapper.findAll("button").find((button) => button.text() === "关闭回收")!.trigger("click");
    expect(wrapper.emitted("close")).toEqual([[]]);
    expect(confirmMocks.require).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("暂停态提供恢复入口，关闭态展示行内停收说明且隐藏修改上限按钮", async () => {
    const paused = mount("paused");
    await paused.wrapper.findAll("button").find((button) => button.text() === "恢复新作答")!.trigger("click");
    expect(paused.wrapper.emitted("change")).toEqual([["published"]]);
    paused.wrapper.unmount();

    const closed = mount("closed");
    expect(closed.wrapper.find(".collect-strip__closed").text()).toContain("已停止所有提交");
    expect(closed.wrapper.findAll("button").some((button) => ["暂停新作答", "恢复新作答", "关闭回收", "修改上限"].includes(button.text()))).toBe(false);
    closed.wrapper.unmount();
  });
});
