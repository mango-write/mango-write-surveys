// 工作区组件测试（issue #217）：生命周期轨道门控、发布链路（flush → 确认 →
// 发布 → 落发放段）、dirty 徽标（contentHash 同源比对）、自动保存防抖与状态、
// 409 冲突终态、撤销/重做接线、离开保护（先落盘后放行；落不了盘才拦）。
// 宿主能力全部经 createTestHost 注入：transport 按 path/method 分发到 api mocks
// （断言形状与旧 surveysApi mock 保持一致），navigate/beacon 用 spy。
import { defineComponent, h, ref, useSlots, type Component } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { createHash } from "node:crypto";

import { createSurveysTestI18n, createTestHost, mountSurveysComponent } from "../test-mount.js";
import type { SurveysLayoutPrefs, SurveysWebHost } from "../host.js";
import { SurveysApiError } from "../host.js";
import { canonicalContentJson, canonicalSurveyJson } from "../../core/index.js";
import type { SurveyDefinition, SurveyDetail } from "../../contracts/index.js";
import {
  __resetAiCreatedSurveyHandoffForTest,
  setAiCreatedSurveyHandoff,
  takeAiCreatedSurveyHandoff,
  type AiCreatedSurveyHandoff,
} from "../lib/ai-created-handoff.js";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  applyReview: vi.fn(),
  applyReviewPlan: vi.fn(),
  dismissReview: vi.fn(),
  publish: vi.fn(),
  status: vi.fn(),
  remove: vi.fn(),
  createPretest: vi.fn(),
  listPretests: vi.fn(),
}));

// confirm 全 mock：ConfirmHost 不 teleport 进测试树，require 只收回调。
const confirmMocks = vi.hoisted(() => ({ require: vi.fn() }));
vi.mock("@mango-write/ui-vue/lib/confirm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mango-write/ui-vue/lib/confirm")>();
  return {
    ...actual,
    useConfirm: () => ({ require: confirmMocks.require }),
  };
});

import SurveyWorkspacePage from "./SurveyWorkspacePage.vue";
import SurveyInlineReview from "../components/SurveyInlineReview.vue";
import SurveyPretestPanel from "../components/SurveyPretestPanel.vue";
import SurveySwitcher from "../components/SurveySwitcher.vue";

const i18n = createSurveysTestI18n();

const t = (key: string, params?: Record<string, unknown>) =>
  i18n.global.t(key, params as never);

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

interface PatchBody {
  expectedVersion?: number;
  definition?: unknown;
  responseLimit?: number;
  status?: string;
}

/** transport 按 path/method 分发到 api mocks：GET/PATCH/POST(publish|status)/DELETE。 */
/** spy 版布局偏好：断言「AI 交付不改视图」用（issue #224）。 */
function spyPrefs(): SurveysLayoutPrefs {
  return {
    activeLeftTab: ref("outline"),
    leftRailWidth: ref(300),
    rightRailWidth: ref(360),
    leftCollapsed: ref(false),
    ready: ref(true),
  };
}

function makeHost(
  opts: { beacon?: (path: string, body: unknown) => void; copilot?: boolean; workbench?: boolean; layoutPrefs?: () => SurveysLayoutPrefs } = {},
): {
  host: SurveysWebHost;
  navigate: ReturnType<typeof vi.fn>;
  copilotRegister?: ReturnType<typeof vi.fn>;
  copilotPresentation?: ReturnType<typeof vi.fn>;
  copilotSendPrompt?: ReturnType<typeof vi.fn>;
  copilotRelease?: ReturnType<typeof vi.fn>;
  copilotHandlers: Array<{ onSurveyDeliveryFrame?: (delivery: never) => void }>;
  stageTitle: ReturnType<typeof vi.fn>;
  notifySuccess: ReturnType<typeof vi.fn>;
  notifyWarn: ReturnType<typeof vi.fn>;
} {
  const navigate = vi.fn();
  const notifySuccess = vi.fn();
  const notifyWarn = vi.fn();
  const stageTitle = vi.fn();
  const copilotHandlers: Array<{ onSurveyDeliveryFrame?: (delivery: never) => void }> = [];
  const copilotRegister = opts.copilot
      ? vi.fn((handlers: never) => {
          copilotHandlers.push(handlers);
          return () => {};
        })
      : undefined;
  const copilotPresentation = opts.copilot ? vi.fn() : undefined;
  const copilotSendPrompt = opts.copilot ? vi.fn(async () => {}) : undefined;
  const copilotRelease = opts.copilot ? vi.fn() : undefined;
  const host = createTestHost({
    setStageTitle: stageTitle,
    notify: { success: notifySuccess, error: vi.fn(), info: vi.fn(), warn: notifyWarn },
    ...(opts.workbench ? { workbenchShell: { template: "<div/>" } } : {}),
    ...(opts.layoutPrefs ? { layoutPrefs: opts.layoutPrefs } : {}),
    ...(copilotRegister ? { copilot: {
          registerHandlers: copilotRegister,
          setContextRefs: vi.fn(),
          releasePageState: copilotRelease,
          ...(copilotPresentation ? { setSurfacePresentation: copilotPresentation } : {}),
          ...(copilotSendPrompt ? { sendPrompt: copilotSendPrompt } : {}),
        } as never } : {}),
    transport: {
      ...(opts.beacon ? { beacon: opts.beacon } : {}),
      request: (async (path: string, init?: { method?: string; body?: unknown }) => {
        const method = init?.method ?? "GET";
        const body = (init?.body ?? {}) as PatchBody;
        const segments = path.split("/").filter(Boolean);
        if (method === "GET" && path === "/api/surveys") return { items: [] };
        if (method === "GET" && path.endsWith("/pretests")) return mocks.listPretests(segments.at(-2));
        if (method === "POST" && path.endsWith("/pretests")) return mocks.createPretest(segments.at(-2), body.expectedVersion);
        if (method === "GET") return mocks.get(segments.at(-1)!);
        if (method === "PATCH")
          return mocks.save(
            segments.at(-1)!,
            body.expectedVersion,
            body.definition,
            body.responseLimit,
          );
        if (method === "POST" && path.endsWith("/review/apply")) return mocks.applyReviewPlan(segments.at(-3), init?.body);
        if (method === "POST" && path.includes("/review/findings/")) {
          const surveyId = segments.at(-5)!;
          const findingId = decodeURIComponent(segments.at(-2)!);
          if (path.endsWith("/apply"))
            return mocks.applyReview(surveyId, findingId, body.expectedVersion);
          return mocks.dismissReview(surveyId, findingId);
        }
        if (method === "POST" && path.endsWith("/publish"))
          return mocks.publish(segments.at(-2)!);
        if (method === "POST" && path.endsWith("/status"))
          return mocks.status(segments.at(-2)!, body.status);
        if (method === "DELETE") return mocks.remove(segments.at(-1)!);
        throw new Error(`用例未覆盖的 transport 请求：${method} ${path}`);
      }) as never,
    },
    navigate: navigate as never,
  });
  return { host, navigate, copilotRegister, copilotPresentation, copilotSendPrompt, copilotRelease, copilotHandlers, stageTitle, notifySuccess, notifyWarn };
}

const ShellStub = (activeTab: string) =>
  defineComponent({
    name: "SurveyWorkbenchShell",
    props: { tabs: { type: Array, default: () => [] } },
    setup() {
      const slots = useSlots();
      return () =>
        h("div", { class: "workbench-shell-stub" }, [
          h("div", { class: "stub-left" }, slots.left?.({ activeTab })),
          h("div", { class: "stub-center" }, slots.center?.()),
        ]);
    },
  });
const CanvasStub = defineComponent({
  name: "SurveyDesignCanvas",
  props: ["modelValue", "disabled", "activeQuestionId", "surveyId", "reviewQuestionIds"],
  emits: ["change", "select"],
  methods: {
    locateIssue: () => {},
    locateQuestion: (_id: string) => {},
    // 每次点击提交一次定义变更（标题追加「!」），驱动历史栈/自动保存。
    appendTitle() {
      this.$emit("change", {
        ...this.modelValue,
        title: (this.modelValue.title || "") + "!",
      });
    },
    // 带目标 label 的题目编辑：撤销粒度与 undo/autosave 时序测试用。
    editQuestion(id: string, title: string) {
      this.$emit(
        "change",
        {
          ...this.modelValue,
          questions: this.modelValue.questions.map((q: { id: string }) =>
            q.id === id ? { ...q, title } : q,
          ),
        },
        `q:${id}:title`,
      );
    },
    editPageDescription() {
      this.$emit(
        "change",
        {
          ...this.modelValue,
          pages: this.modelValue.pages.map((p: { id: string }) =>
            p.id === "p1" ? { ...p, description: "本页说明" } : p,
          ),
        },
        "page:p1:desc",
      );
    },
  },
  template: `<div class="canvas-stub" @click="appendTitle()">
    <textarea class="stem-textarea" :value="modelValue.questions[0]?.title ?? ''" @click.stop @input="editQuestion('q1', $event.target.value)" />
    <div class="rich-editable" contenteditable="true" @click.stop />
    <button class="edit-q1" @click.stop="editQuestion('q1', 'Q1改')" />
    <button class="edit-q2" @click.stop="editQuestion('q2', 'Q2改')" />
    <button class="edit-desc" @click.stop="editPageDescription()" />
    <button class="select-q1" @click.stop="$emit('select', 'q1')" />
    <slot name="cover-review" />
    <slot name="question-review" question-id="q1" page-id="p1" />
    <slot name="insert-review" page-id="p1" :after-id="null" />
  </div>`,
});
const PreviewStub = defineComponent({
  name: "SurveyPreviewOverlay",
  props: ["definition", "visible"],
  emits: ["update:visible"],
  template: '<div class="preview-stub" />',
});
const AnalysisStub = defineComponent({
  name: "SurveyDataAnalysis",
  props: ["survey", "mode"],
  emits: ["responses-loaded"],
  // 点击上报「当前采集版本的已加载答卷数」，双击上报旧版本计数（不应回写徽标）。
  template:
    '<div class="analysis-stub" @click="$emit(\'responses-loaded\', { revisionId: \'00000000-0000-4000-8000-000000000002\', count: 9 })" @dblclick="$emit(\'responses-loaded\', { revisionId: \'00000000-0000-4000-8000-0000000000ff\', count: 3 })">{{ mode }}</div>',
});
const DistributeStub = defineComponent({
  name: "SurveyDistributePanel",
  props: ["responseLimit"],
  emits: ["update:responseLimit", "change", "close"],
  template:
    '<div class="distribute-stub" @click="$emit(\'update:responseLimit\', 100)" />',
});
// 发布前确认 Dialog（issue #224 M3）以内联 stub 渲染 default+footer 槽，避免
// PrimeVue 弹层 teleport 到 body 后无法断言。
const DialogStub = defineComponent({
  name: "DialogStub",
  props: { visible: { type: Boolean, default: false } },
  setup(props, { slots }) {
    return () =>
      props.visible
        ? h("div", { class: "dialog-stub" }, [slots.default?.(), slots.footer?.()])
        : null;
  },
});

function definition(title = "问卷"): SurveyDefinition {
  return {
    version: 1,
    title,
    description: "",
    consent: "",
    questions: [{ id: "q1", type: "text", title: "备注", required: false }],
    pages: [{ id: "p1", title: "第一页", questionIds: ["q1"] }],
  };
}

function detail(extra: {
  currentRevisionId?: string | null;
  contentHash?: string;
  draftTitle?: string;
}): SurveyDetail {
  const publishedDefinition = definition("已发布版");
  const revisionId = extra.currentRevisionId ?? null;
  return {
    id: "00000000-0000-4000-8000-000000000001",
    userId: "owner",
    teamId: null,
    title: extra.draftTitle ?? "问卷",
    slug: "aB3-xY9_qW12zK8vN",
    status: revisionId ? "published" : "draft",
    currentRevisionId: revisionId,
    draftVersion: 2,
    completedCount: 5,
    startedCount: 8,
    responseLimit: 5000,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    definition: definition(),
    revisions: revisionId
      ? [
          {
            id: revisionId,
            revision: 1,
            createdAt: "2026-01-01T00:00:00Z",
            contentHash:
              extra.contentHash ?? sha256Hex(canonicalSurveyJson(publishedDefinition)),
          },
        ]
      : [],
    canWrite: true,
    canDelete: true,
  };
}

function reviewDetail(findingId: string, version: number, applied: boolean): SurveyDetail {
  const next = detail({ currentRevisionId: null });
  next.draftVersion = version;
  if (applied && findingId === "f1") next.definition.questions[0]!.title = "过去一学期的备注";
  if (applied && findingId === "f2") next.definition.questions[0]!.required = true;
  next.review = findingId === "f1" ? {
    type: "survey_review",
    surveyId: "s-1",
    operationId: "review-integration-1",
    baseDraftVersion: version,
    summary: "澄清时间范围",
    findings: [{
      id: "f2",
      questionId: "q1",
      title: "统一核心题口径",
      severity: "major",
      reason: "核心题需要完整回答",
      recommendation: "设为必答",
      suggestedOps: [{ op: "update_question", questionId: "q1", patch: { required: true } }],
    }],
  } : null;
  return next;
}

function makeRouter(detailComponent: Component = { template: "<div/>" }) {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: "/u/surveys/:surveyId",
        name: "u.surveys.detail",
        component: detailComponent,
      },
      { path: "/u/surveys", name: "u.surveys.list", component: { template: "<div/>" } },
    ],
  });
}

const shellStubs = (leftActiveTab: string) => ({
  SurveyWorkbenchShell: ShellStub(leftActiveTab),
  SurveyDesignCanvas: CanvasStub,
  SurveyPreviewOverlay: PreviewStub,
  SurveyDataAnalysis: AnalysisStub,
  SurveyDistributePanel: DistributeStub,
  Dialog: DialogStub,
});

async function mountWorkspace(
  initialPath = "/u/surveys/s-1",
  leftActiveTab = "outline",
  opts: { copilot?: boolean; workbench?: boolean; layoutPrefs?: () => SurveysLayoutPrefs } = {},
) {
  const router = makeRouter();
  await router.push(initialPath);
  const { host, navigate, copilotRegister, copilotPresentation, copilotSendPrompt, copilotRelease, copilotHandlers, stageTitle, notifySuccess, notifyWarn } = makeHost(opts);
  const wrapper = mountSurveysComponent(
    SurveyWorkspacePage,
    { global: { plugins: [router], stubs: shellStubs(leftActiveTab) } },
    host,
  );
  await router.isReady();
  await flushPromises();
  return { router, wrapper, navigate, copilotRegister, copilotPresentation, copilotSendPrompt, copilotRelease, copilotHandlers, stageTitle, notifySuccess, notifyWarn };
}

// 离开保护要走 vue-router 的 in-component 守卫：页面必须是当前路由的组件实例。
const RouterViewHost = defineComponent({ render: () => h(RouterView) });

async function mountWorkspaceViaRouterView(
  initialPath = "/u/surveys/s-1",
  leftActiveTab = "outline",
) {
  const router = makeRouter(SurveyWorkspacePage);
  await router.push(initialPath);
  const { host, navigate } = makeHost();
  const wrapper = mountSurveysComponent(
    RouterViewHost,
    { global: { plugins: [router], stubs: shellStubs(leftActiveTab) } },
    host,
  );
  await router.isReady();
  await flushPromises();
  return { router, wrapper, navigate };
}

beforeEach(() => {
  vi.clearAllMocks();
  confirmMocks.require.mockImplementation(
    (options: { accept?: () => void }) => options.accept?.(),
  );
  mocks.get.mockImplementation(async () => detail({ currentRevisionId: null }));
  mocks.listPretests.mockResolvedValue({ items: [] });
  mocks.createPretest.mockResolvedValue({ id: "pilot-1", token: "a".repeat(43), expiresAt: "2026-11-04T00:00:00Z", draftVersion: 2 });
  mocks.applyReview.mockImplementation(async (_id, findingId, expectedVersion) =>
    reviewDetail(findingId, expectedVersion + 1, true),
  );
  mocks.dismissReview.mockImplementation(async (_id, findingId) =>
    reviewDetail(findingId, 2, false),
  );
});
afterEach(() => vi.useRealTimers());

function segments(wrapper: ReturnType<typeof mount>) {
  const buttons = wrapper.findAll(".track-segment");
  expect(buttons).toHaveLength(3);
  return buttons;
}

function publishButton(wrapper: ReturnType<typeof mount>) {
  return wrapper
    .findAll("button")
    .find((b) => b.text().includes(t("surveys.publish")))!;
}

/** 发布前确认视图（issue #224 M3）：打开后点对话框 footer 的发布按钮。 */
function publishDialog(wrapper: ReturnType<typeof mount>) {
  return wrapper.find(".dialog-stub");
}

/** 发布事实行（PM P1-4）：只数真实题目，说明块单独陈述；en 单复数在调用点选键。 */
function publishFacts(questions: number, pages: number, statements = 0): string {
  const questionPhrase =
    questions === 1
      ? t("surveys.publishCheck.factsQuestionOne")
      : t("surveys.publishCheck.factsQuestionMany", { n: questions });
  const line =
    pages === 1
      ? t("surveys.publishCheck.factsOne", { questions: questionPhrase })
      : t("surveys.publishCheck.factsMany", { questions: questionPhrase, pages });
  if (!statements) return line;
  return `${line} ${
    statements === 1
      ? t("surveys.publishCheck.factsStatementOne")
      : t("surveys.publishCheck.factsStatementMany", { n: statements })
  }`;
}

async function confirmPublishInDialog(wrapper: ReturnType<typeof mount>) {
  await publishDialog(wrapper)
    .findAll("button")
    .find((b) => b.text() === t("surveys.publish"))!
    .trigger("click");
  await flushPromises();
}

/** 设计画布提交一次定义变更（CanvasStub 点击 → 标题追加「!」，进历史栈与自动保存）。 */
async function changeDefinition(wrapper: ReturnType<typeof mount>) {
  await wrapper.find(".canvas-stub").trigger("click");
  await flushPromises();
}

/** 发放段的回收上限内联编辑（DistributeStub 点击 → update:responseLimit 100）。 */
async function changeResponseLimit(wrapper: ReturnType<typeof mount>) {
  await wrapper.find(".distribute-stub").trigger("click");
  await flushPromises();
}

describe("SurveyWorkspacePage 生命周期轨道（issue #217）", () => {
  it("按路由 surveyId 向宿主同步真实卷名，并跟随画布标题编辑", async () => {
    mocks.get.mockResolvedValue({
      ...detail({ currentRevisionId: null }),
      definition: definition("Alpha 阅读习惯调查"),
    });
    const { wrapper, stageTitle } = await mountWorkspace();
    expect(stageTitle).toHaveBeenLastCalledWith("s-1", "Alpha 阅读习惯调查");

    vi.useFakeTimers();
    await changeDefinition(wrapper);
    expect(stageTitle).toHaveBeenLastCalledWith("s-1", "Alpha 阅读习惯调查!");
    wrapper.unmount();
  });

  it("设计默认显示大纲与画布，长期说明不占画布", async () => {
    mocks.get.mockResolvedValue(detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }));
    const { wrapper } = await mountWorkspace();
    expect(wrapper.find(".stub-left .survey-outline").exists()).toBe(true);
    await vi.waitFor(() => expect(wrapper.find(".draft-state").text()).toBe(t("surveys.draftUnpublishedChanges")));
    expect(wrapper.find(".stub-center").text()).not.toContain(t("surveys.revisionHint"));
    wrapper.unmount();
  });

  it("主站侧栏打开后直接显示内容，独立站保留页内展开入口", async () => {
    const main = await mountWorkspace("/u/surveys/s-1", "outline", { workbench: true });
    expect(main.wrapper.find(".mobile-survey-toggle").exists()).toBe(false);
    expect(main.wrapper.find(".survey-left-content").classes()).toContain("is-open");
    main.wrapper.unmount();
    const standalone = await mountWorkspace();
    expect(standalone.wrapper.find(".mobile-survey-toggle").attributes("aria-expanded")).toBe("false");
    await standalone.wrapper.find(".mobile-survey-toggle").trigger("click");
    expect(standalone.wrapper.find(".survey-left-content").classes()).toContain("is-open");
    standalone.wrapper.unmount();
  });

  it("从未发布：收集/分析锁定，设计可用；收集段不渲染", async () => {
    mocks.get.mockResolvedValue(detail({ currentRevisionId: null }));
    const { wrapper } = await mountWorkspace();
    const buttons = segments(wrapper);
    expect(buttons).toHaveLength(3);
    expect(buttons[0]!.attributes("disabled")).toBeUndefined();
    for (const locked of buttons.slice(1)) {
      expect(locked.attributes("disabled")).toBeDefined();
    }
    expect(wrapper.find(".canvas-stub").exists()).toBe(true);
    expect(wrapper.find(".analysis-stub").exists()).toBe(false);
  });

  it("已发布：三段可用，点收集同屏展示采集条与数据，点分析切分析模式", async () => {
    mocks.get.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    const { wrapper } = await mountWorkspace();
    for (const button of segments(wrapper)) {
      expect(button.attributes("disabled")).toBeUndefined();
    }
    const buttons = segments(wrapper);
    expect(buttons).toHaveLength(3);
    await buttons[1]!.trigger("click");
    await flushPromises();
    expect(wrapper.find(".distribute-stub").exists()).toBe(true);
    expect(wrapper.find(".analysis-stub").text()).toBe("data");
    await buttons[2]!.trigger("click");
    await flushPromises();
    expect(wrapper.find(".distribute-stub").exists()).toBe(false);
    expect(wrapper.find(".analysis-stub").text()).toBe("analysis");
  });

  it("?run= 直达分析段（研究数据交付链路回归）", async () => {
    mocks.get.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    const { wrapper } = await mountWorkspace("/u/surveys/s-1?run=run-9");
    expect(wrapper.find(".analysis-stub").text()).toBe("analysis");
  });

  it("阶段经 URL 恢复并在切换时写回，刷新不会退回设计", async () => {
    mocks.get.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    const { wrapper, router } = await mountWorkspace("/u/surveys/s-1?stage=data");
    expect(wrapper.find(".distribute-stub").exists()).toBe(true);
    expect(wrapper.find(".analysis-stub").text()).toBe("data");
    await segments(wrapper)[2]!.trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query.stage).toBe("analysis");
    expect(wrapper.find(".analysis-stub").text()).toBe("analysis");
  });

  it("?stage=distribute 旧深链兼容落到合并后的收集段", async () => {
    mocks.get.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    const { wrapper } = await mountWorkspace("/u/surveys/s-1?stage=distribute");
    expect(wrapper.find(".distribute-stub").exists()).toBe(true);
    expect(wrapper.find(".analysis-stub").text()).toBe("data");
    expect(wrapper.find(".canvas-stub").exists()).toBe(false);
  });

  it("段切换按钮响应键盘 Enter 与 Space（minor⑥：键盘可激活）", async () => {
    mocks.get.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    const { wrapper } = await mountWorkspace();
    await segments(wrapper)[1]!.trigger("keydown.enter");
    await flushPromises();
    expect(wrapper.find(".analysis-stub").text()).toBe("data");

    await segments(wrapper)[2]!.trigger("keydown.space");
    await flushPromises();
    expect(wrapper.find(".analysis-stub").text()).toBe("analysis");
  });

  it("发布成功后自动落到收集段（先落盘、后确认、再发布）", async () => {
    const revisionDetail = detail({
      currentRevisionId: "00000000-0000-4000-8000-000000000002",
    });
    mocks.get.mockResolvedValue(revisionDetail);
    mocks.save.mockResolvedValue(revisionDetail);
    mocks.publish.mockResolvedValue(revisionDetail);
    const { wrapper } = await mountWorkspace();
    expect(wrapper.find(".canvas-stub").exists()).toBe(true);

    await publishButton(wrapper).trigger("click");
    await flushPromises();
    expect(mocks.publish).not.toHaveBeenCalled();
    await confirmPublishInDialog(wrapper);
    expect(mocks.publish).toHaveBeenCalledWith(revisionDetail.id);
    expect(wrapper.find(".distribute-stub").exists()).toBe(true);
    expect(wrapper.find(".analysis-stub").text()).toBe("data");
    expect(wrapper.find(".canvas-stub").exists()).toBe(false);
  });

  it("草稿与采集版本不一致时设计段出 dirty 徽标；自动保存后仍以服务端哈希为准", async () => {
    mocks.get.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    const { wrapper } = await mountWorkspace();
    await flushPromises();
    // fixture：草稿 definition("问卷") ≠ 发布版 definition("已发布版") → dirty。
    expect(wrapper.find(".segment-badge--dirty").exists()).toBe(true);

    const saved = detail({
      currentRevisionId: "00000000-0000-4000-8000-000000000002",
    });
    mocks.save.mockResolvedValue(saved);
    vi.useFakeTimers();
    await changeDefinition(wrapper);
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalled();
    // 自动保存后 dirty 仍以服务端哈希为准：定义仍 ≠ 发布版 → 徽标还在。
    expect(wrapper.find(".segment-badge--dirty").exists()).toBe(true);
  });

  it("草稿与采集版本一致（刚发布）不出 dirty 徽标", async () => {
    const draft = definition();
    const synced = detail({
      currentRevisionId: "00000000-0000-4000-8000-000000000002",
      contentHash: sha256Hex(canonicalSurveyJson(draft)),
    });
    mocks.get.mockResolvedValue(synced);
    const { wrapper } = await mountWorkspace();
    await flushPromises();
    expect(wrapper.find(".segment-badge--dirty").exists()).toBe(false);
  });

  it("仅保存试填反馈不翻未发布状态：内容指纹口径（走查 P1 复审）", async () => {
    const draft = definition();
    const synced = detail({
      currentRevisionId: "00000000-0000-4000-8000-000000000002",
      contentHash: sha256Hex(canonicalSurveyJson(draft)),
    });
    synced.revisions[0]!.contentFingerprint = sha256Hex(canonicalContentJson(draft));
    mocks.get.mockResolvedValue(synced);
    mocks.save.mockResolvedValue(synced);
    const { wrapper } = await mountWorkspace();
    // 回收中且无未发布草稿修改时，设计段默认只读保护；点「修订新版本」才进入编辑。
    await vi.waitFor(() =>
      expect(wrapper.find(".draft-state").text()).toBe(t("surveys.designLockedHint")),
    );
    await wrapper.findAll("button").find((b) => b.text() === t("surveys.editNewVersion"))!.trigger("click");
    await flushPromises();
    await vi.waitFor(() =>
      expect(wrapper.find(".draft-state").text()).toBe(t("surveys.draftMatchesPublished")),
    );

    // 保存一条试填反馈：题目内容一字未动，状态保持「与发布版本一致」。
    wrapper
      .findComponent(SurveyPretestPanel)
      .vm.$emit("save", { participantCount: 2, notes: "", itemFeedback: [] });
    await flushPromises();
    await vi.waitFor(() =>
      expect(wrapper.find(".draft-state").text()).toBe(t("surveys.draftMatchesPublished")),
    );
    expect(wrapper.find(".segment-badge--dirty").exists()).toBe(false);

    // 真改题：徽标照旧出现（口径没有放宽到不认识内容修改）。
    vi.useFakeTimers();
    await changeDefinition(wrapper);
    // 冲掉自动保存防抖：排队的保存在本用例内落地，不漏给后续用例。
    await vi.advanceTimersByTimeAsync(1600);
    expect(wrapper.find(".segment-badge--dirty").exists()).toBe(true);
    wrapper.unmount();
  });

  it("试填绑定实际草稿内容：草稿不同于发布版时不误标发布版本，之后修改提示重试填", async () => {
    const current = detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" });
    current.revisions[0]!.contentFingerprint = sha256Hex(canonicalContentJson(definition("已发布版")));
    mocks.get.mockResolvedValue(current);
    mocks.save.mockResolvedValue(current);
    const { wrapper, notifySuccess } = await mountWorkspace();
    wrapper.findComponent(SurveyPretestPanel).vm.$emit("save", {
      participantCount: 2,
      notes: "试填草稿",
      revisionId: current.currentRevisionId,
      itemFeedback: [],
    });
    await vi.waitFor(() => expect(notifySuccess).toHaveBeenCalledWith(t("surveys.pretestPanel.saved")));
    await publishButton(wrapper).trigger("click");
    await flushPromises();
    const saved = mocks.save.mock.calls[0]![2] as SurveyDefinition;
    expect(saved.researchDesign?.pretest?.revisionId).toBeUndefined();
    expect(saved.researchDesign?.pretest?.contentFingerprint).toBe(sha256Hex(canonicalContentJson(definition())));

    await changeDefinition(wrapper);
    await vi.waitFor(() => expect(publishDialog(wrapper).text()).toContain(t("surveys.publishCheck.pretestChanged")));
    await publishButton(wrapper).trigger("click");
    await flushPromises();
    wrapper.unmount();
  });
});

describe("SurveyWorkspacePage 研究设计摘要卡（走查 P1-6）", () => {
  const designDetail = () => {
    const target = detail({ currentRevisionId: null });
    target.definition = {
      ...definition(),
      researchDesign: {
        researchQuestion: "研究生如何选用科研工具",
        population: "研究生",
        recruitment: "",
        purpose: "describe",
        timeBudgetMinutes: 5,
        constructs: [],
        analysisPlan: "",
        assumptions: [],
        pendingDecisions: ["是否需要按年级分层"],
      },
    };
    return target;
  };

  it("设计段左侧栏「研究设计」tab 展示研究问题与待确认事项（不在画布顶部挤占空间）", async () => {
    mocks.get.mockResolvedValue(designDetail());
    const { wrapper } = await mountWorkspace("/u/surveys/s-1", "design");
    const panel = wrapper.find(".stub-left .design-summary--sidebar");
    expect(panel.exists()).toBe(true);
    expect(wrapper.find(".stage-body .design-summary").exists()).toBe(false);
    expect(panel.text()).toContain("研究设计");
    expect(panel.text()).toContain("已填写");
    expect(panel.text()).toContain("研究生如何选用科研工具");
    expect(panel.text()).toContain("是否需要按年级分层");
    wrapper.unmount();
  });

  it("无研究设计：左侧栏显示「未填写」与既有入口指引，不出空行", async () => {
    const { wrapper } = await mountWorkspace("/u/surveys/s-1", "design");
    const panel = wrapper.find(".stub-left .design-summary--sidebar");
    expect(panel.exists()).toBe(true);
    expect(panel.text()).toContain("未填写");
    expect(panel.text()).toContain("还没有研究设计");
    wrapper.unmount();
  });

  it("只在设计段渲染；收集/分析段不出现", async () => {
    mocks.get.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    const { wrapper } = await mountWorkspace("/u/surveys/s-1", "design");
    expect(wrapper.find(".design-summary--sidebar").exists()).toBe(true);
    await segments(wrapper)[1]!.trigger("click");
    await flushPromises();
    expect(wrapper.find(".design-summary--sidebar").exists()).toBe(false);
    await segments(wrapper)[0]!.trigger("click");
    await flushPromises();
    expect(wrapper.find(".design-summary--sidebar").exists()).toBe(true);
    wrapper.unmount();
  });
});

describe("SurveyWorkspacePage 自动保存（issue #217）", () => {
  it("顶栏没有「保存修改」按钮（自动保存替代显式保存）", async () => {
    const { wrapper } = await mountWorkspace();
    // 测试豁免裸中文门禁：按钮文案随键位删除已不存在，用字面量断言其缺席。
    expect(
      wrapper.findAll("button").some((b) => b.text().includes("保存修改")),
    ).toBe(false);
  });

  it("变更后防抖保存，状态变「已保存」", async () => {
    const savedDetail = detail({ currentRevisionId: null });
    mocks.save.mockResolvedValue(savedDetail);
    const { wrapper } = await mountWorkspace();
    vi.useFakeTimers();

    await changeDefinition(wrapper);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(wrapper.find(".save-state__text").text()).toBe(t("surveys.saving"));

    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    const [id, version, sentDefinition, limit] = mocks.save.mock.calls[0]!;
    expect(id).toBe(savedDetail.id);
    expect(version).toBe(2);
    expect(sentDefinition).toEqual({ ...definition(), title: "问卷!" });
    expect(limit).toBe(5000);
    expect(wrapper.find(".save-state__text").text()).toContain(
      t("surveys.savedAt", { time: "" }).slice(0, 4),
    );
  });

  it("发放段内联修改回收上限：与 definition 同一 PATCH 共用乐观锁", async () => {
    mocks.get.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    mocks.save.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    const { wrapper } = await mountWorkspace();
    await segments(wrapper)[1]!.trigger("click");
    await flushPromises();
    vi.useFakeTimers();

    await changeResponseLimit(wrapper);
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    const [, , sentDefinition, limit] = mocks.save.mock.calls[0]!;
    expect(limit).toBe(100);
    expect(sentDefinition).toEqual(definition());
  });

  it("409 冲突是终态：横幅 + 重新加载，不再自动保存", async () => {
    mocks.save.mockRejectedValue(
      new SurveysApiError(409, "version_conflict", null),
    );
    const { wrapper } = await mountWorkspace();
    vi.useFakeTimers();
    await changeDefinition(wrapper);
    await vi.advanceTimersByTimeAsync(1600);
    expect(wrapper.text()).toContain(t("surveys.conflictBanner"));

    // 再改也不发：冲突必须由用户重新加载解决。
    await changeDefinition(wrapper);
    await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.save).toHaveBeenCalledTimes(1);

    // 重新加载恢复：横幅消失。
    mocks.get.mockClear();
    await wrapper
      .findAll("button")
      .find((b) => b.text().includes(t("surveys.reload")))!
      .trigger("click");
    await flushPromises();
    expect(mocks.get).toHaveBeenCalled();
    expect(wrapper.text()).not.toContain(t("surveys.conflictBanner"));
  });

  it("保存失败出「保存失败 · 重试」，点重试重发", async () => {
    mocks.save.mockRejectedValueOnce(
      new SurveysApiError(500, "server", null),
    );
    mocks.save.mockResolvedValueOnce(detail({ currentRevisionId: null }));
    const { wrapper } = await mountWorkspace();
    vi.useFakeTimers();
    await changeDefinition(wrapper);
    await vi.advanceTimersByTimeAsync(1600);
    const retry = wrapper
      .findAll("button")
      .find((b) => b.text().includes(t("surveys.saveRetry")))!;
    expect(retry.exists()).toBe(true);

    await retry.trigger("click");
    await vi.advanceTimersByTimeAsync(100);
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(wrapper.find(".save-state__text").text()).toContain(
      t("surveys.savedAt", { time: "" }).slice(0, 4),
    );
  });

  it("撤销/重做：提交后可撤销，撤销触发再次保存", async () => {
    mocks.save.mockResolvedValue(detail({ currentRevisionId: null }));
    const { wrapper } = await mountWorkspace();
    vi.useFakeTimers();
    const undoButton = wrapper
      .findAll("button")
      .find((b) => b.attributes("aria-label") === t("surveys.undo"))!;
    const redoButton = wrapper
      .findAll("button")
      .find((b) => b.attributes("aria-label") === t("surveys.redo"))!;
    expect(undoButton.attributes("disabled")).toBeDefined();

    await changeDefinition(wrapper);
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(1);

    expect(undoButton.attributes("disabled")).toBeUndefined();
    await undoButton.trigger("click");
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(mocks.save.mock.calls[1]![2]).toEqual(definition());

    expect(redoButton.attributes("disabled")).toBeUndefined();
    await redoButton.trigger("click");
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save.mock.calls[2]![2]).toEqual({ ...definition(), title: "问卷!" });
  });
});

describe("SurveyWorkspacePage 发布确认与离开保护（issue #217）", () => {
  it("发布先进确认视图（带下一版号与基本事实），确认后才发布；无未落盘内容不发保存", async () => {
    const revisionDetail = detail({
      currentRevisionId: "00000000-0000-4000-8000-000000000002",
    });
    mocks.get.mockResolvedValue(revisionDetail);
    mocks.publish.mockResolvedValue(revisionDetail);
    const { wrapper } = await mountWorkspace();

    await publishButton(wrapper).trigger("click");
    await flushPromises();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(confirmMocks.require).not.toHaveBeenCalled();

    const dialog = publishDialog(wrapper);
    expect(dialog.exists()).toBe(true);
    expect(dialog.text()).toContain(t("surveys.publishConfirm", { n: 2 }));
    expect(dialog.text()).toContain(publishFacts(1, 1));

    await confirmPublishInDialog(wrapper);
    expect(mocks.publish).toHaveBeenCalledWith(revisionDetail.id);
    expect(wrapper.find(".distribute-stub").exists()).toBe(true);
    expect(publishDialog(wrapper).exists()).toBe(false);
  });

  it("发布前有未落盘修改：flush 保存先落地，再进确认视图", async () => {
    const revisionDetail = detail({
      currentRevisionId: "00000000-0000-4000-8000-000000000002",
    });
    mocks.get.mockResolvedValue(revisionDetail);
    mocks.save.mockResolvedValue(revisionDetail);
    mocks.publish.mockResolvedValue(revisionDetail);
    const { wrapper } = await mountWorkspace();
    vi.useFakeTimers();
    await changeDefinition(wrapper);
    expect(mocks.save).not.toHaveBeenCalled();

    await publishButton(wrapper).trigger("click");
    await vi.advanceTimersByTimeAsync(100);
    // flush 立即保存（不等 1.5s 防抖），确认视图已打开但未发布。
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(publishDialog(wrapper).exists()).toBe(true);
  });

  it("确认视图把待确认事项与无试填记录列为提醒而非阻断；确认按钮可用", async () => {
    const target = detail({ currentRevisionId: null });
    target.definition = {
      ...definition(),
      researchDesign: {
        researchQuestion: "研究生如何选用科研工具",
        population: "",
        recruitment: "",
        purpose: "describe",
        timeBudgetMinutes: 5,
        constructs: [],
        analysisPlan: "",
        assumptions: [],
        pendingDecisions: ["是否需要按年级分层"],
      },
    };
    mocks.get.mockResolvedValue(target);
    mocks.publish.mockResolvedValue(detail({
      currentRevisionId: "00000000-0000-4000-8000-000000000002",
    }));
    const { wrapper } = await mountWorkspace();

    await publishButton(wrapper).trigger("click");
    await flushPromises();
    const dialog = publishDialog(wrapper);
    expect(dialog.text()).toContain(t("surveys.publishCheck.remindersTitle"));
    expect(dialog.text()).toContain(t("surveys.publishCheck.pendingDecisions", { n: 1 }));
    expect(dialog.text()).toContain("是否需要按年级分层");
    expect(dialog.text()).toContain(t("surveys.publishCheck.noPretest"));
    // 提醒不阻断：footer 的发布按钮可点击。
    const confirmButton = dialog
      .findAll("button")
      .find((b) => b.text() === t("surveys.publish"))!;
    expect(confirmButton.attributes("disabled")).toBeUndefined();
    await confirmPublishInDialog(wrapper);
    expect(mocks.publish).toHaveBeenCalledWith(target.id);
  });

  it("确认视图：有试填记录按作者自报口径展示；无研究设计给 noDesign 提醒", async () => {
    const target = detail({ currentRevisionId: null });
    target.definition = {
      ...definition(),
      researchDesign: {
        researchQuestion: "RQ",
        population: "研究生",
        recruitment: "实验室招募",
        purpose: "measure",
        timeBudgetMinutes: 5,
        constructs: [],
        analysisPlan: "",
        assumptions: [],
        pendingDecisions: [],
        pretest: {
          participantCount: 3,
          notes: "两人反馈题干歧义",
          recordedAt: "2026-01-01T00:00:00.000Z",
        },
      },
    };
    mocks.get.mockResolvedValue(target);
    const { wrapper } = await mountWorkspace();
    await publishButton(wrapper).trigger("click");
    await flushPromises();
    const dialog = publishDialog(wrapper);
    expect(dialog.text()).toContain(t("surveys.publishCheck.pretestDone", { n: 3 }));
    expect(dialog.text()).toContain(t("surveys.publishCheck.noPending"));
    wrapper.unmount();

    const plainGet = detail({ currentRevisionId: null });
    mocks.get.mockResolvedValue(plainGet);
    const plain = await mountWorkspace();
    await publishButton(plain.wrapper).trigger("click");
    await flushPromises();
    expect(publishDialog(plain.wrapper).text()).toContain(
      t("surveys.publishCheck.noDesign"),
    );
    plain.wrapper.unmount();
  });

  it("工作台顶栏直达试填反馈面板：保存走草稿历史；不等防抖点发布时先 flush 再发布", async () => {
    const revisionDetail = detail({ currentRevisionId: null });
    mocks.get.mockResolvedValue(revisionDetail);
    mocks.save.mockResolvedValue(revisionDetail);
    mocks.publish.mockResolvedValue(revisionDetail);
    const { wrapper, notifySuccess } = await mountWorkspace();
    // 顶栏入口直达面板（不再藏在发布确认的 details 里）。
    await wrapper
      .findAll("button")
      .find((b) => b.text() === t("surveys.pretestPanel.open"))!
      .trigger("click");
    const panel = wrapper.findComponent(SurveyPretestPanel);
    expect(panel.props("visible")).toBe(true);
    vi.useFakeTimers();
    // 记录提交走面板事件（表单交互在面板组件测试里覆盖）。
    panel.vm.$emit("save", {
      participantCount: 3,
      notes: "两人反馈题干歧义",
      itemFeedback: [
        { questionId: "q1", aspect: "comprehension", note: "把「常用」理解成了每周", count: 2 },
      ],
    });
    await flushPromises();
    // 保存后面板关闭并给出明确反馈（走查 P1-3：保存无任何提示）。
    expect(panel.props("visible")).toBe(false);
    expect(publishDialog(wrapper).exists()).toBe(false);
    expect(notifySuccess).toHaveBeenCalledWith(t("surveys.pretestPanel.saved"));

    await publishButton(wrapper).trigger("click");
    await vi.advanceTimersByTimeAsync(100);
    // 确认视图打开前已 flush：版本与记录一起落盘。
    expect(mocks.save).toHaveBeenCalledTimes(1);
    const savedDefinition = mocks.save.mock.calls[0]![2] as SurveyDefinition;
    expect(savedDefinition.researchDesign?.pretest).toMatchObject({
      participantCount: 3,
      notes: "两人反馈题干歧义",
    });
    expect(savedDefinition.researchDesign?.pretest?.itemFeedback).toEqual([
      { questionId: "q1", aspect: "comprehension", note: "把「常用」理解成了每周", count: 2 },
    ]);
    // 记录试填合成的空研究设计不洗成绿色「没有待确认事项」：noDesign 提醒仍在。
    expect(publishDialog(wrapper).text()).toContain(t("surveys.publishCheck.noDesign"));
    expect(publishDialog(wrapper).text()).not.toContain(t("surveys.publishCheck.noPending"));

    await confirmPublishInDialog(wrapper);
    expect(mocks.publish).toHaveBeenCalledWith(revisionDetail.id);
    expect(wrapper.find(".distribute-stub").exists()).toBe(true);
    wrapper.unmount();
  });

  it("创建试填链接先保存草稿并绑定落盘版本，显示可复制链接", async () => {
    const current = detail({ currentRevisionId: null });
    mocks.get.mockResolvedValue(current);
    mocks.save.mockResolvedValue({ ...current, draftVersion: 3 });
    const { wrapper } = await mountWorkspace();
    await changeDefinition(wrapper);
    await wrapper.findAll("button").find((button) => button.text() === t("surveys.pretestPanel.open"))!.trigger("click");
    const panel = wrapper.findComponent(SurveyPretestPanel);
    panel.vm.$emit("create-invitation");
    await vi.waitFor(() => expect(mocks.createPretest).toHaveBeenCalledWith(current.id, 3));
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(panel.props("invitationUrl")).toContain(`/s/pretest#${"a".repeat(43)}`);
    wrapper.unmount();
  });

  it("发布前区分当前内容与旧内容的试填答卷，不把试填显示为验证通过", async () => {
    const current = detail({ currentRevisionId: null });
    mocks.get.mockResolvedValue(current);
    const invitation = {
      id: "p1", draftVersion: current.draftVersion, expiresAt: "2026-11-04T00:00:00Z",
      contentFingerprint: sha256Hex(canonicalContentJson(current.definition)),
      questions: [], answerSummary: { availableAnswers: 0, questions: [] },
      submissions: [{ id: "s1", completedAt: "2026-10-28T00:00:00Z", feedback: [] }],
    };
    mocks.listPretests.mockResolvedValue({ items: [invitation] });
    const { wrapper } = await mountWorkspace();
    await publishButton(wrapper).trigger("click");
    await vi.waitFor(() => expect(publishDialog(wrapper).text()).toContain(t("surveys.publishCheck.pretestSubmissions", { n: 1 })));
    expect(publishDialog(wrapper).text()).not.toContain(t("surveys.publishCheck.noPretest"));
    wrapper.unmount();

    mocks.listPretests.mockResolvedValue({ items: [{ ...invitation, contentFingerprint: "old" }] });
    const second = await mountWorkspace();
    await publishButton(second.wrapper).trigger("click");
    await vi.waitFor(() => expect(publishDialog(second.wrapper).text()).toContain(t("surveys.publishCheck.pretestOlderSubmissions", { n: 1 })));
    second.wrapper.unmount();
  });

  it("研究设计缺少研究问题时仍按未整理提醒，不出绿色「没有待确认事项」", async () => {
    const target = detail({ currentRevisionId: null });
    target.definition = {
      ...definition(),
      researchDesign: {
        researchQuestion: "   ",
        population: "",
        recruitment: "",
        purpose: "describe",
        timeBudgetMinutes: 5,
        constructs: [],
        analysisPlan: "",
        assumptions: [],
        pendingDecisions: [],
      },
    };
    mocks.get.mockResolvedValue(target);
    const { wrapper } = await mountWorkspace();
    await publishButton(wrapper).trigger("click");
    await flushPromises();
    const dialog = publishDialog(wrapper);
    expect(dialog.text()).toContain(t("surveys.publishCheck.noDesign"));
    expect(dialog.text()).not.toContain(t("surveys.publishCheck.noPending"));
    // 提醒不阻断发布。
    const confirmButton = dialog
      .findAll("button")
      .find((b) => b.text() === t("surveys.publish"))!;
    expect(confirmButton.attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });

  it("自动保存冲突终态下保存试填反馈被拒：警示一致提示，不落盘也不假成功", async () => {
    mocks.get.mockResolvedValue(detail({ currentRevisionId: null }));
    mocks.save.mockRejectedValue(new SurveysApiError(409, "version_conflict", null));
    const { wrapper, notifyWarn } = await mountWorkspace();
    vi.useFakeTimers();
    // 画布变更触发在途保存 → 409 → 冲突终态。
    await changeDefinition(wrapper);
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    const panel = wrapper.findComponent(SurveyPretestPanel);
    panel.vm.$emit("save", { participantCount: 2, notes: "试填反馈", itemFeedback: [] });
    await flushPromises();
    expect(notifyWarn).toHaveBeenCalledWith(t("surveys.conflict"));
    // 冲突后不产生新的保存，也不给「已保存」假成功。
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(notifyWarn).not.toHaveBeenCalledWith(t("surveys.pretestPanel.saved"));
    wrapper.unmount();
  });

  it("试填保存失败时不报告成功，面板保留以便重试", async () => {
    const current = detail({ currentRevisionId: null });
    mocks.get.mockResolvedValue(current);
    mocks.save.mockRejectedValueOnce(new Error("network"));
    const { wrapper, notifySuccess, notifyWarn } = await mountWorkspace();
    await wrapper.findAll("button").find((button) => button.text() === t("surveys.pretestPanel.open"))!.trigger("click");
    const panel = wrapper.findComponent(SurveyPretestPanel);
    panel.vm.$emit("save", { participantCount: 2, notes: "试填", itemFeedback: [] });
    await vi.waitFor(() => expect(notifyWarn).toHaveBeenCalledWith(t("surveys.pretestPanel.saveFailed")));
    expect(notifySuccess).not.toHaveBeenCalledWith(t("surveys.pretestPanel.saved"));
    expect(panel.props("visible")).toBe(true);
    wrapper.unmount();
  });

  it("确认视图展示试填聚合摘要：人数、按题条数、四类分布与版本归属", async () => {
    const target = detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" });
    target.definition = {
      ...definition(),
      researchDesign: {
        researchQuestion: "研究生如何选用科研工具",
        population: "",
        recruitment: "",
        purpose: "describe",
        timeBudgetMinutes: 5,
        constructs: [],
        analysisPlan: "",
        assumptions: [],
        pendingDecisions: [],
        pretest: {
          participantCount: 3,
          notes: "",
          recordedAt: "2026-01-01T00:00:00.000Z",
          revisionId: "00000000-0000-4000-8000-000000000002",
          itemFeedback: [
            { questionId: "q1", aspect: "comprehension", note: "甲理解成每周" },
            { questionId: "q1", aspect: "comprehension", note: "乙理解成每天" },
            { questionId: "q1", aspect: "judgment", note: "丙拿不准「常用」" },
            { questionId: "q1", aspect: "response", note: "丁想要其他选项" },
          ],
        },
      },
    };
    mocks.get.mockResolvedValue(target);
    const { wrapper } = await mountWorkspace();
    await publishButton(wrapper).trigger("click");
    await flushPromises();
    const dialog = publishDialog(wrapper);
    expect(dialog.text()).toContain(t("surveys.publishCheck.pretestDone", { n: 3 }));
    expect(dialog.text()).toContain(t("surveys.publishCheck.pretestFeedback", { n: 4 }));
    expect(dialog.text()).toContain(
      t("surveys.publishCheck.pretestAspects", {
        comprehension: 2,
        recall: 0,
        judgment: 1,
        response: 1,
      }),
    );
    expect(dialog.text()).toContain(
      t("surveys.publishCheck.pretestRevision", { n: 1 }),
    );
    expect(dialog.text()).toContain(t("surveys.assistant.trialRecorded"));
    // 摘要里的入口直达面板：确认视图先收起，避免弹层叠放（面板复用同一 stub 类）。
    await dialog
      .findAll("button")
      .find((b) => b.text() === t("surveys.pretestPanel.open"))!
      .trigger("click");
    await flushPromises();
    expect(wrapper.findComponent(SurveyPretestPanel).props("visible")).toBe(true);
    expect(wrapper.text()).not.toContain(publishFacts(1, 1));
    wrapper.unmount();
  });

  it("发布事实只数真实题目：说明块单独陈述，不与提纲「共 N 题」矛盾（走查 P1-4）", async () => {
    const target = detail({ currentRevisionId: null });
    target.definition = {
      ...definition(),
      questions: [
        { id: "q1", type: "text", title: "备注", required: false },
        { id: "s1", type: "statement", title: "", required: false, body: "研究说明" },
      ],
      pages: [{ id: "p1", title: "第一页", questionIds: ["s1", "q1"] }],
    };
    mocks.get.mockResolvedValue(target);
    const { wrapper } = await mountWorkspace();
    await publishButton(wrapper).trigger("click");
    await flushPromises();
    const dialog = publishDialog(wrapper);
    expect(dialog.text()).toContain(publishFacts(1, 1, 1));
    expect(dialog.text()).not.toContain(publishFacts(2, 1));
    wrapper.unmount();
  });

  it("确认视图：存在未采纳的 AI 检查建议时给提醒（不虚构已处理）", async () => {
    const { wrapper, copilotHandlers } = await mountWorkspace("/u/surveys/s-1", "outline", { copilot: true });
    for (const handlers of copilotHandlers) {
      handlers.onSurveyDeliveryFrame?.({
        type: "survey_review",
        surveyId: "s-1",
        operationId: "op-review-open",
        baseDraftVersion: 2,
        summary: "表述与覆盖检查",
        findings: [
          {
            id: "f1",
            title: "题干表述",
            severity: "minor",
            reason: "题干含双重否定",
            recommendation: "改为直接肯定句",
          },
        ],
      } as never);
    }
    await flushPromises();
    await publishButton(wrapper).trigger("click");
    await flushPromises();
    const dialog = publishDialog(wrapper);
    expect(dialog.text()).toContain(t("surveys.publishCheck.pendingReview", { n: 1 }));
    expect(dialog.text()).toContain("表述与覆盖检查");
    wrapper.unmount();
  });

  it("发布失败：确认视图保留并就地显示错误反馈", async () => {
    mocks.get.mockResolvedValue(detail({ currentRevisionId: null }));
    mocks.publish.mockRejectedValue(new SurveysApiError(500, "server", null));
    const { wrapper } = await mountWorkspace();
    await publishButton(wrapper).trigger("click");
    await flushPromises();
    expect(publishDialog(wrapper).exists()).toBe(true);

    await confirmPublishInDialog(wrapper);
    expect(mocks.publish).toHaveBeenCalledTimes(1);
    expect(publishDialog(wrapper).exists()).toBe(true);
    expect(publishDialog(wrapper).text()).toContain(t("surveys.requestFailed"));
    wrapper.unmount();
  });

  it("非 design 段隐藏设计期顶栏动作，design 段点发布且落盘失败给可见警示", async () => {
    mocks.get.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    mocks.save.mockRejectedValue(new SurveysApiError(500, "server", null));
    const { wrapper, notifyWarn } = await mountWorkspace();
    vi.useFakeTimers();
    await changeDefinition(wrapper);
    await segments(wrapper)[1]!.trigger("click");
    expect(publishButton(wrapper)).toBeUndefined();
    expect(wrapper.find(".distribute-stub").exists()).toBe(true);
    await segments(wrapper)[0]!.trigger("click");
    await publishButton(wrapper)!.trigger("click");
    await vi.advanceTimersByTimeAsync(100);
    expect(notifyWarn).toHaveBeenCalledWith(t("surveys.assistant.saveFirst"));
    expect(publishDialog(wrapper).exists()).toBe(false);
  });

  it("确认视图：过期的未采纳 review 明确标为过期建议，不冒充当前事实", async () => {
    const { wrapper, copilotHandlers } = await mountWorkspace("/u/surveys/s-1", "outline", { copilot: true });
    for (const handlers of copilotHandlers) {
      handlers.onSurveyDeliveryFrame?.({
        type: "survey_review",
        surveyId: "s-1",
        operationId: "op-review-stale",
        baseDraftVersion: 99,
        summary: "旧一轮检查摘要",
        findings: [
          {
            id: "f1",
            title: "题干表述",
            severity: "minor",
            reason: "题干含双重否定",
            recommendation: "改为直接肯定句",
          },
        ],
      } as never);
    }
    await flushPromises();
    await publishButton(wrapper).trigger("click");
    await flushPromises();
    const dialog = publishDialog(wrapper);
    expect(dialog.text()).toContain(t("surveys.publishCheck.staleReview", { n: 1 }));
    expect(dialog.text()).not.toContain(t("surveys.publishCheck.pendingReview", { n: 1 }));
    expect(dialog.text()).toContain("旧一轮检查摘要");
    wrapper.unmount();
  });

  it("确认视图：报告带内容指纹且未变时不标过期（版本号已因试填推进）", async () => {
    const { wrapper, copilotHandlers } = await mountWorkspace("/u/surveys/s-1", "outline", { copilot: true });
    for (const handlers of copilotHandlers) {
      handlers.onSurveyDeliveryFrame?.({
        type: "survey_review",
        surveyId: "s-1",
        operationId: "op-review-fingerprint",
        baseDraftVersion: 99,
        baseContentFingerprint: sha256Hex(canonicalContentJson(definition())),
        summary: "表述检查摘要",
        findings: [
          {
            id: "f1",
            title: "题干表述",
            severity: "minor",
            reason: "题干含双重否定",
            recommendation: "改为直接肯定句",
          },
        ],
      } as never);
    }
    await flushPromises();
    await publishButton(wrapper).trigger("click");
    await flushPromises();
    const dialog = publishDialog(wrapper);
    await vi.waitFor(() =>
      expect(dialog.text()).toContain(t("surveys.publishCheck.pendingReview", { n: 1 })),
    );
    expect(dialog.text()).not.toContain(t("surveys.publishCheck.staleReview", { n: 1 }));
    wrapper.unmount();
  });

  it("客户端校验不过时点击发布直接定位报错而不弹确认窗", async () => {
    const broken = detail({ currentRevisionId: null });
    broken.definition = definition();
    broken.definition.pages.push({ id: "p2", title: "空页", questionIds: [] });
    mocks.get.mockResolvedValue(broken);
    const { wrapper } = await mountWorkspace();
    await flushPromises();
    await publishButton(wrapper).trigger("click");
    await flushPromises();
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(publishDialog(wrapper).exists()).toBe(false);
  });

  it("有未落盘修改时离开：先自动落盘，成功则不打扰", async () => {
    mocks.save.mockResolvedValue(detail({ currentRevisionId: null }));
    const { router, wrapper } = await mountWorkspaceViaRouterView();
    vi.useFakeTimers();
    await changeDefinition(wrapper);
    confirmMocks.require.mockImplementation(() => {});
    await router.push("/u/surveys");
    await vi.advanceTimersByTimeAsync(100);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(router.currentRoute.value.name).toBe("u.surveys.list");
    expect(confirmMocks.require).not.toHaveBeenCalled();
  });

  it("保存失败时离开被拦下；确认后放行", async () => {
    mocks.save.mockRejectedValue(
      new SurveysApiError(500, "server", null),
    );
    const { router, wrapper } = await mountWorkspaceViaRouterView();
    vi.useFakeTimers();
    await changeDefinition(wrapper);
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(1);

    confirmMocks.require.mockImplementation(() => {});
    await router.push("/u/surveys");
    await vi.advanceTimersByTimeAsync(200);
    expect(router.currentRoute.value.name).toBe("u.surveys.detail");
    const options = confirmMocks.require.mock.calls.at(-1)![0] as {
      header: string;
      accept: () => void;
    };
    expect(options.header).toBe(t("surveys.leaveHeader"));

    mocks.save.mockResolvedValue(detail({ currentRevisionId: null }));
    options.accept();
    await vi.advanceTimersByTimeAsync(100);
    expect(router.currentRoute.value.name).toBe("u.surveys.list");
  });

  it("切换问卷先保存当前卷，保存失败则留在原卷", async () => {
    const { router, wrapper } = await mountWorkspaceViaRouterView();
    vi.useFakeTimers();
    await changeDefinition(wrapper);
    mocks.save.mockRejectedValue(new SurveysApiError(500, "server", null));
    confirmMocks.require.mockImplementation(() => {});
    await router.push("/u/surveys/s-2");
    expect(router.currentRoute.value.params.surveyId).toBe("s-1");
    expect(mocks.save.mock.calls.at(-1)![0]).toBe("00000000-0000-4000-8000-000000000001");
    mocks.save.mockResolvedValue(detail({ currentRevisionId: null }));
    await router.push("/u/surveys/s-2");
    await flushPromises();
    expect(router.currentRoute.value.params.surveyId).toBe("s-2");
    wrapper.unmount();
  });

  it("没有未保存修改时离开不打扰", async () => {
    const { router } = await mountWorkspaceViaRouterView();
    vi.useFakeTimers();
    await router.push("/u/surveys");
    await vi.advanceTimersByTimeAsync(100);
    expect(router.currentRoute.value.name).toBe("u.surveys.list");
    expect(confirmMocks.require).not.toHaveBeenCalled();
  });
});

describe("SurveyWorkspacePage 撤销与自动保存时序（审判必修③）", () => {
  function twoQuestionDefinition(): SurveyDefinition {
    return {
      version: 1,
      title: "问卷",
      description: "",
      consent: "",
      questions: [
        { id: "q1", type: "text", title: "Q1", required: false },
        { id: "q2", type: "text", title: "Q2", required: false },
      ],
      pages: [{ id: "p1", title: "第一页", questionIds: ["q1", "q2"] }],
    };
  }

  async function mountWithTwoQuestions() {
    const base = detail({ currentRevisionId: null });
    mocks.get.mockResolvedValue({ ...base, definition: twoQuestionDefinition() });
    return mountWorkspace();
  }

  function undoButton(wrapper: ReturnType<typeof mount>) {
    return wrapper
      .findAll("button")
      .find((b) => b.attributes("aria-label") === t("surveys.undo"))!;
  }

  it("防抖未到时撤销：计时器以撤销后的快照重排，只发一发且内容=画布", async () => {
    mocks.save.mockResolvedValue(detail({ currentRevisionId: null }));
    const { wrapper } = await mountWithTwoQuestions();
    vi.useFakeTimers();

    await wrapper.find(".edit-q1").trigger("click");
    await wrapper.find(".edit-q2").trigger("click");
    // 防抖未到就撤销：一步只回退最后一次编辑（Q2），不发被撤销前的旧态。
    await undoButton(wrapper).trigger("click");
    await vi.advanceTimersByTimeAsync(1600);

    expect(mocks.save).toHaveBeenCalledTimes(1);
    const [, version, sent] = mocks.save.mock.calls[0]!;
    expect(version).toBe(2);
    expect(sent).toEqual({
      ...twoQuestionDefinition(),
      questions: [
        { id: "q1", type: "text", title: "Q1改", required: false },
        { id: "q2", type: "text", title: "Q2", required: false },
      ],
    });
  });

  it("跨题编辑撤销一次只回退最后一题（label 含目标 id，不合并）", async () => {
    mocks.save.mockResolvedValue(detail({ currentRevisionId: null }));
    const { wrapper } = await mountWithTwoQuestions();
    vi.useFakeTimers();

    await wrapper.find(".edit-q1").trigger("click");
    // 间隔 <800ms 的连续编辑，label 互异，绝不合并成一条。
    await wrapper.find(".edit-q2").trigger("click");
    await wrapper.find(".edit-desc").trigger("click");
    await undoButton(wrapper).trigger("click");
    await vi.advanceTimersByTimeAsync(1600);

    const [, , sent] = mocks.save.mock.calls.at(-1)!;
    expect(sent.questions[0]!.title).toBe("Q1改");
    expect(sent.questions[1]!.title).toBe("Q2改");
    // 页说明编辑被撤销：回到编辑前的「无页说明」态。
    expect(sent.pages[0]!.description ?? "").toBe("");
  });

  it("在途保存期间撤销：先落盘旧态再撤销，重发的 PATCH 版本单调、内容=画布", async () => {
    const gates: Array<() => void> = [];
    mocks.save.mockImplementation(
      (_id: string, expectedVersion: number) =>
        new Promise<SurveyDetail>((resolve) =>
          gates.push(() =>
            resolve({
              ...detail({ currentRevisionId: null }),
              draftVersion: expectedVersion + 1,
            }),
          ),
        ),
    );
    const { wrapper } = await mountWithTwoQuestions();
    vi.useFakeTimers();

    await wrapper.find(".edit-q1").trigger("click");
    await wrapper.find(".edit-q2").trigger("click");
    await vi.advanceTimersByTimeAsync(1500);
    expect(mocks.save).toHaveBeenCalledTimes(1);

    // 保存 #1 在途时撤销：undo 内部先等它落地再改历史。
    await undoButton(wrapper).trigger("click");
    await vi.advanceTimersByTimeAsync(100);
    gates.shift()!();
    // 保存落地 → flush 返回 → 撤销改历史 → 重排计时器：逐拍微任务。
    for (let i = 0; i < 5; i += 1) await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(2);

    const [, version2, sent2] = mocks.save.mock.calls[1]!;
    expect(version2).toBe(3);
    // 撤销一次只回退最后一题；Q1 的编辑保留。
    expect(sent2.questions[0]!.title).toBe("Q1改");
    expect(sent2.questions[1]!.title).toBe("Q2");
  });

  it("pagehide 用宿主 beacon 同步落盘未保存内容（刷新窗口不静默丢）", async () => {
    const beacons: Array<{ path: string; body: PatchBody }> = [];
    mocks.save.mockResolvedValue(detail({ currentRevisionId: null }));
    // 该用例需要带 beacon 的 host：单独装配。
    const beaconHost = makeHost({
      beacon: (path, body) => beacons.push({ path, body: body as PatchBody }),
    });
    const router = makeRouter();
    await router.push("/u/surveys/s-1");
    const wrapper = mountSurveysComponent(
      SurveyWorkspacePage,
      { global: { plugins: [router], stubs: shellStubs("outline") } },
      beaconHost.host,
    );
    await router.isReady();
    await flushPromises();
    vi.useFakeTimers();
    await wrapper.find(".edit-q1").trigger("click");
    expect(mocks.save).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("pagehide"));

    expect(beacons).toHaveLength(1);
    const { path, body } = beacons[0]!;
    expect(path).toContain("/api/surveys/");
    expect(body.expectedVersion).toBe(2);
    expect((body.definition as SurveyDefinition).questions[0]!.title).toBe("Q1改");
    expect(body.responseLimit).toBe(5000);
  });
});

describe("SurveyWorkspacePage 数据口径同步（issue #217）", () => {
  it("数据徽标跟随数据段当前加载版本的口径；已回收数只认当前采集版本（M2）", async () => {
    mocks.get.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    const { wrapper } = await mountWorkspace();
    const badge = () => wrapper.find(".segment-badge--count");
    expect(badge().text()).toBe("5");

    await segments(wrapper)[1]!.trigger("click");
    await flushPromises();
    const analysis = wrapper.findComponent({ name: "SurveyDataAnalysis" });
    // 切回 v1（旧版本，已加载 3 份）：徽标跟收集段口径变 3；但 completedCount
    // （采集进度的口径）不被旧版本计数覆盖。
    await wrapper.find(".analysis-stub").trigger("dblclick");
    await flushPromises();
    expect(badge().text()).toBe("3");
    expect(analysis.props("survey").completedCount).toBe(5);

    // 加载回当前采集版本：徽标与 completedCount 一并同步到已加载口径。
    await wrapper.find(".analysis-stub").trigger("click");
    await flushPromises();
    expect(badge().text()).toBe("9");
    expect(analysis.props("survey").completedCount).toBe(9);
  });

  it("离开收集/分析段后徽标不再跟随旧版本口径，回到已回收数", async () => {
    mocks.get.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    const { wrapper } = await mountWorkspace();
    await segments(wrapper)[1]!.trigger("click");
    await flushPromises();
    // 加载旧版本：徽标跟数据段口径变 3。
    await wrapper.find(".analysis-stub").trigger("dblclick");
    await flushPromises();
    expect(wrapper.find(".segment-badge--count").text()).toBe("3");

    // 回设计段：数据段版本选择随之作废，徽标回到采集口径（completedCount 5）。
    await segments(wrapper)[0]!.trigger("click");
    await flushPromises();
    expect(wrapper.find(".segment-badge--count").text()).toBe("5");
  });
});

// ── AI 建卷落地提示（issue #217）────────────────────────────────────────────
// 生成会话是 global scope，落地工作区右岛的是新的空 survey 会话：survey_create
// 帧载荷经一次性单槽带进来，load 成功后取走展示一张提示卡（取走即清 → 刷新
// 不重复）。fixture 工作区路由参数是 s-1。

describe("SurveyWorkspacePage AI 交付新鲜度（#223）", () => {
  const editDelivery = (baseDraftVersion: number) => ({
    type: "survey_edit" as const,
    surveyId: "s-1",
    operationId: "op-fresh-1",
    baseDraftVersion,
    summary: "AI 改题",
    appliedOps: [{ op: "set_meta", title: "AI 标题" }],
  });

  async function deliveryHandlers(copilotRegister: ReturnType<typeof vi.fn>) {
    expect(copilotRegister).toHaveBeenCalledTimes(1);
    return copilotRegister.mock.calls[0]![0] as {
      onSurveyDeliveryFrame: (delivery: unknown) => void | Promise<void>;
    };
  }

  it("服务端权威快照交付：基线一致且无未保存编辑时直接对齐快照与 draftVersion，不重复发 PATCH，撤销以新版本写回", async () => {
    mocks.save.mockResolvedValue({ ...detail({ currentRevisionId: null }), draftVersion: 4 });
    const { wrapper, copilotRegister } = await mountWorkspace(
      "/u/surveys/s-1",
      "outline",
      { copilot: true },
    );
    vi.useFakeTimers();
    const handlers = await deliveryHandlers(copilotRegister!);
    const serverDefinition: SurveyDefinition = {
      ...definition("AI 服务端标题"),
      questions: [
        ...definition().questions,
        { id: "ai-q", type: "text", title: "服务端新增题", required: false },
      ],
      pages: [{ id: "p1", title: "第一页", questionIds: ["q1", "ai-q"] }],
      sourceRecords: [
        {
          sourceId: "ai-generated-unverified",
          questionId: "ai-q",
          language: "und",
          baselineQuestion: "{}",
        },
      ],
    };

    await handlers.onSurveyDeliveryFrame({
      ...editDelivery(2),
      draftVersion: 3,
      definition: serverDefinition,
      appliedOps: [
        { op: "set_meta", title: "AI 服务端标题" },
        { op: "add_question", pageId: "p1", question: { id: "ai-q", type: "text", title: "服务端新增题", required: false } },
      ],
    });
    await flushPromises();
    await vi.advanceTimersByTimeAsync(2000);
    // 服务端已原子落盘，激活态直接 settled 不重发 PATCH
    expect(mocks.save).not.toHaveBeenCalled();
    expect(wrapper.findComponent(CanvasStub).props("modelValue")).toEqual(serverDefinition);

    // 按撤销回退到修改前快照，并按新版本 expectedVersion=3 发 PATCH（同时清除新增题来源记录）
    const undoButton = wrapper.findAll("button").find((button) => button.attributes("aria-label") === t("surveys.undo"))!;
    expect(undoButton.attributes("disabled")).toBeUndefined();
    await undoButton.trigger("click");
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save.mock.calls[0]![1]).toBe(3);
    expect(mocks.save.mock.calls[0]![2]).toEqual({ ...definition(), sourceRecords: [] });
    wrapper.unmount();
  });

  it("画布受控 textarea 内按 Cmd+Z / Ctrl+Z 触发历史撤销与重做，且保护 IME composing、富文本与画布外输入框", async () => {
    mocks.save.mockImplementation(async (_id: string, expectedVersion: number) => ({
      ...detail({ currentRevisionId: null }),
      draftVersion: expectedVersion + 1,
    }));
    const { wrapper } = await mountWorkspace();
    vi.useFakeTimers();

    const textarea = wrapper.find("textarea.stem-textarea");
    const undoButton = wrapper.findAll("button").find((b) => b.attributes("aria-label") === t("surveys.undo"))!;
    const redoButton = wrapper.findAll("button").find((b) => b.attributes("aria-label") === t("surveys.redo"))!;

    // 第 1 段输入 → 停顿 >900ms（跨过 800ms 合并窗口）→ 第 2 段追加输入
    await textarea.setValue("第一段题干");
    await vi.advanceTimersByTimeAsync(950);
    await textarea.setValue("第一段题干（追加）");
    expect((textarea.element as HTMLTextAreaElement).value).toBe("第一段题干（追加）");
    expect(undoButton.attributes("disabled")).toBeUndefined();

    // 1) IME 输入法组合态（isComposing: true）一律放行，不触发撤销
    const composingEvent = new KeyboardEvent("keydown", {
      key: "z",
      metaKey: true,
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    Object.defineProperty(composingEvent, "isComposing", { value: true });
    textarea.element.dispatchEvent(composingEvent);
    await flushPromises();
    expect(composingEvent.defaultPrevented).toBe(false);
    expect((textarea.element as HTMLTextAreaElement).value).toBe("第一段题干（追加）");

    // 2) 富文本 contenteditable 与弹窗/画布外输入框放行原生栈，不劫持
    const rich = wrapper.find(".rich-editable");
    const richEvent = new KeyboardEvent("keydown", {
      key: "z",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    rich.element.dispatchEvent(richEvent);
    expect(richEvent.defaultPrevented).toBe(false);

    const externalInput = document.createElement("textarea");
    document.body.appendChild(externalInput);
    try {
      const externalEvent = new KeyboardEvent("keydown", {
        key: "z",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      externalInput.dispatchEvent(externalEvent);
      expect(externalEvent.defaultPrevented).toBe(false);
    } finally {
      externalInput.remove();
    }
    expect((textarea.element as HTMLTextAreaElement).value).toBe("第一段题干（追加）");

    // 3) 焦点保持在画布受控 textarea 内按 Meta+z → 回退到「第一段题干」
    const metaUndo = new KeyboardEvent("keydown", {
      key: "z",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    textarea.element.dispatchEvent(metaUndo);
    await flushPromises();
    expect(metaUndo.defaultPrevented).toBe(true);
    expect((textarea.element as HTMLTextAreaElement).value).toBe("第一段题干");
    expect(redoButton.attributes("disabled")).toBeUndefined();

    // 4) 再按 Control+z → 回退到初始「备注」，此时 undo 按钮变为禁用
    const ctrlUndo = new KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    textarea.element.dispatchEvent(ctrlUndo);
    await flushPromises();
    expect(ctrlUndo.defaultPrevented).toBe(true);
    expect((textarea.element as HTMLTextAreaElement).value).toBe("备注");
    expect(undoButton.attributes("disabled")).toBeDefined();

    // 5) 按 Meta+Shift+Z 重做 → 恢复「第一段题干」
    const metaRedo = new KeyboardEvent("keydown", {
      key: "Z",
      metaKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    textarea.element.dispatchEvent(metaRedo);
    await flushPromises();
    expect(metaRedo.defaultPrevented).toBe(true);
    expect((textarea.element as HTMLTextAreaElement).value).toBe("第一段题干");
    wrapper.unmount();
  });

  it("AI 新增题目的来源随题目保存，撤销同时移除", async () => {
    mocks.save.mockResolvedValue(detail({ currentRevisionId: null }));
    const { wrapper, copilotRegister } = await mountWorkspace("/u/surveys/s-1", "outline", { copilot: true });
    vi.useFakeTimers();
    const handlers = await deliveryHandlers(copilotRegister!);
    await handlers.onSurveyDeliveryFrame({ ...editDelivery(2), appliedOps: [{ op: "add_question", pageId: "p1", question: { id: "ai-q", type: "text", title: "补充问题", required: false } }] });
    await flushPromises();
    await vi.advanceTimersByTimeAsync(1600);
    const saved = mocks.save.mock.calls[0]![2] as SurveyDefinition;
    expect(saved.sourceRecords).toEqual([expect.objectContaining({ questionId: "ai-q", sourceId: "ai-generated-unverified" })]);
    const undoButton = wrapper.findAll("button").find((button) => button.attributes("aria-label") === t("surveys.undo"))!;
    await undoButton.trigger("click");
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save.mock.calls[1]![2]).toEqual({ ...definition(), sourceRecords: [] });
    wrapper.unmount();
  });

  it("基线一致且无未保存编辑：自动重放进撤销栈并自动保存", async () => {
    mocks.save.mockResolvedValue(detail({ currentRevisionId: null }));
    const { wrapper, copilotRegister } = await mountWorkspace(
      "/u/surveys/s-1",
      "outline",
      { copilot: true },
    );
    vi.useFakeTimers();
    const handlers = await deliveryHandlers(copilotRegister!);

    await handlers.onSurveyDeliveryFrame(editDelivery(2));
    await flushPromises();
    expect(wrapper.text()).not.toContain(t("surveys.copilot.applied", { n: 1 }));
    expect(wrapper.text()).not.toContain(t("surveys.copilot.staleDelivery"));

    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    const [, , sentDefinition] = mocks.save.mock.calls[0]!;
    expect(sentDefinition).toEqual({ ...definition(), title: "AI 标题" });
  });

  it("基线落后于本地（推理期间有人保存过）：不自动应用，转横幅待确认", async () => {
    const { wrapper, copilotRegister } = await mountWorkspace(
      "/u/surveys/s-1",
      "outline",
      { copilot: true },
    );
    vi.useFakeTimers();
    const handlers = await deliveryHandlers(copilotRegister!);

    await handlers.onSurveyDeliveryFrame(editDelivery(1));
    await flushPromises();
    expect(wrapper.text()).toContain(t("surveys.copilot.staleDelivery"));
    expect(wrapper.text()).not.toContain(t("surveys.copilot.applied", { n: 1 }));

    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("本地有未落盘编辑（防抖在途）：同样不自动应用", async () => {
    const { wrapper, copilotRegister } = await mountWorkspace(
      "/u/surveys/s-1",
      "outline",
      { copilot: true },
    );
    vi.useFakeTimers();
    const handlers = await deliveryHandlers(copilotRegister!);

    await changeDefinition(wrapper);
    await handlers.onSurveyDeliveryFrame(editDelivery(2));
    await flushPromises();
    expect(wrapper.text()).toContain(t("surveys.copilot.staleDelivery"));
  });

  it("非 design 段收到 survey_edit：照常应用，AI 不切 stage", async () => {
    mocks.get.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    mocks.save.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    const { wrapper, copilotRegister } = await mountWorkspace(
      "/u/surveys/s-1",
      "outline",
      { copilot: true },
    );
    vi.useFakeTimers();
    const handlers = await deliveryHandlers(copilotRegister!);
    await segments(wrapper)[1]!.trigger("click");
    await flushPromises();
    expect(wrapper.find(".analysis-stub").exists()).toBe(true);

    await handlers.onSurveyDeliveryFrame(editDelivery(2));
    await flushPromises();
    // 横幅在所有段可见；视图停在数据段，定义照常进历史栈并自动保存。
    expect(wrapper.text()).not.toContain(t("surveys.copilot.applied", { n: 1 }));
    expect(wrapper.find(".analysis-stub").exists()).toBe(true);
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save.mock.calls[0]![2]).toEqual({ ...definition(), title: "AI 标题" });
    wrapper.unmount();
  });

  it("只读视图收到 survey_edit：不静默丢弃，给可见警示", async () => {
    const readOnly = detail({ currentRevisionId: null });
    readOnly.canWrite = false;
    mocks.get.mockResolvedValue(readOnly);
    const { wrapper, copilotRegister, notifyWarn } = await mountWorkspace(
      "/u/surveys/s-1",
      "outline",
      { copilot: true },
    );
    const handlers = await deliveryHandlers(copilotRegister!);
    await handlers.onSurveyDeliveryFrame(editDelivery(2));
    await flushPromises();
    expect(notifyWarn).toHaveBeenCalledWith(t("surveys.copilot.readOnly"));
    expect(wrapper.text()).not.toContain(t("surveys.copilot.applied", { n: 1 }));
    expect(mocks.save).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("survey_edit 落地后在设计画布顶部展示 Propose 回顾条，点击撤销还原修改", async () => {
    mocks.get.mockResolvedValue(detail({ currentRevisionId: null }));
    mocks.save.mockResolvedValue(detail({ currentRevisionId: null }));
    const { wrapper, copilotRegister } = await mountWorkspace("/u/surveys/s-1", "outline", { copilot: true });
    vi.useFakeTimers();
    const handlers = await deliveryHandlers(copilotRegister!);
    await handlers.onSurveyDeliveryFrame(editDelivery(2));
    await flushPromises();

    expect(wrapper.find(".propose-bar--edit").exists()).toBe(true);
    expect(wrapper.text()).toContain(t("surveys.propose.appliedEdit", { n: 1 }));

    await wrapper.findAll("button").find((button) => button.text() === t("surveys.propose.undoEdit"))!.trigger("click");
    await flushPromises();
    expect(wrapper.find(".propose-bar--edit").exists()).toBe(false);
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save.mock.calls[0]![2]).toEqual(definition());
    wrapper.unmount();
  });

  it("横幅确认「仍要应用」后重放；「丢弃」则清空不落库", async () => {
    mocks.save.mockResolvedValue(detail({ currentRevisionId: null }));
    const { wrapper, copilotRegister } = await mountWorkspace(
      "/u/surveys/s-1",
      "outline",
      { copilot: true },
    );
    vi.useFakeTimers();
    const handlers = await deliveryHandlers(copilotRegister!);

    await handlers.onSurveyDeliveryFrame(editDelivery(1));
    await flushPromises();
    const applyAnyway = wrapper
      .findAll("button")
      .find((b) => b.text() === t("surveys.copilot.staleApply"))!;
    await applyAnyway.trigger("click");
    await flushPromises();
    expect(wrapper.text()).not.toContain(t("surveys.copilot.applied", { n: 1 }));
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save.mock.calls[0]![2]).toEqual({
      ...definition(),
      title: "AI 标题",
    });

    // 丢弃路径：新一条过期交付出现后点「丢弃」，不产生保存。
    mocks.save.mockClear();
    await handlers.onSurveyDeliveryFrame({ ...editDelivery(99), operationId: "op-fresh-2" });
    await flushPromises();
    const discard = wrapper
      .findAll("button")
      .find((b) => b.text() === t("surveys.copilot.staleDiscard"))!;
    await discard.trigger("click");
    await flushPromises();
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).not.toHaveBeenCalled();
  });
});

describe("SurveyWorkspacePage AI 建卷落地提示（issue #217）", () => {
  const CREATED_ID = "00000000-0000-4000-8000-0000000000c1";
  const frame = (surveyId: string, title: string): AiCreatedSurveyHandoff => ({
    type: "survey_create",
    surveyId,
    operationId: "op-created-card",
    title,
    issues: [{ path: "pages[1]", code: "empty_page", message: "第 2 页没有题目" }],
  });

  const bannerText = (title: string) =>
    t("surveys.copilot.aiCreated", { title, pages: 1, questions: 1 });

  beforeEach(() => __resetAiCreatedSurveyHandoffForTest());
  afterEach(() => __resetAiCreatedSurveyHandoffForTest());

  it("带交接落地：提示卡出现（标题 + 页/题数 + issue 提示），关闭即消失", async () => {
    setAiCreatedSurveyHandoff(frame("s-1", "科研工具使用习惯调查"));
    const { wrapper } = await mountWorkspace();
    expect(wrapper.text()).toContain(bannerText("科研工具使用习惯调查"));
    expect(wrapper.text()).toContain(t("surveys.copilot.aiCreatedIssues", { n: 1 }));

    await wrapper.find(".mw-message__close").trigger("click");
    await flushPromises();
    expect(wrapper.text()).not.toContain(bannerText("科研工具使用习惯调查"));
    wrapper.unmount();
  });

  it("提示只出现一次：卸载重挂（刷新同口径）不再重复", async () => {
    setAiCreatedSurveyHandoff(frame("s-1", "科研工具使用习惯调查"));
    const first = await mountWorkspace();
    expect(first.wrapper.text()).toContain(bannerText("科研工具使用习惯调查"));
    first.wrapper.unmount();

    const second = await mountWorkspace();
    expect(second.wrapper.text()).not.toContain(bannerText("科研工具使用习惯调查"));
    second.wrapper.unmount();
  });

  it("surveyId 不匹配不出提示（别的问卷的交接不串场）", async () => {
    setAiCreatedSurveyHandoff(frame("other-survey", "别的问卷"));
    const { wrapper } = await mountWorkspace();
    expect(wrapper.text()).not.toContain(bannerText("别的问卷"));
    // 槽未被误清：之后再进匹配的问卷仍能取到。
    expect(takeAiCreatedSurveyHandoff("other-survey")?.title).toBe("别的问卷");
    wrapper.unmount();
  });

  it("删除问卷：点顶栏更多菜单删除 → 单层确认 → 调 remove 并回列表", async () => {
    mocks.remove.mockImplementation(async () => ({ ok: true }));
    const { navigate, wrapper } = await mountWorkspace("/u/surveys/s-1");
    const confirmCalls: Array<{ header?: string; accept?: () => void }> = [];
    confirmMocks.require.mockImplementation(
      (options: { header?: string; accept?: () => void }) => {
        confirmCalls.push(options);
        options.accept?.();
      },
    );

    const moreMenu = wrapper.findComponent({ name: "MwMenu" });
    const items = moreMenu.props("model") as Array<{ label?: string; command?: () => void }>;
    expect(items.map((item) => item.label)).toEqual([t("surveys.deleteSurvey")]);
    items[0]!.command?.();
    await flushPromises();

    // 只有父层一道确认：单层确认后直接调 remove 并回列表。
    expect(confirmCalls).toHaveLength(1);
    expect(confirmCalls[0]?.header).toBe(t("surveys.deleteSurvey"));
    expect(mocks.remove).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000001");
    expect(navigate).toHaveBeenCalledWith({ name: "surveys.list" });
    wrapper.unmount();
  });

  // 活流收到 survey_create 帧的端到端接线（导航 + 落地提示）见
  // SurveyWorkspacePage.aiCreate.component.test.ts：桥是宿主单例，本文件的
  // 历史用例不卸载实例，emit 会广播到残留 handler、单槽被陈旧实例先取走，
  // 断言不稳定——该路径需要在无残留的模块注册表里跑。
});

// ── 诊断修订与视图边界（issue #224 stage1 / M2 投影化）──────────────────────
// survey_review 帧只落诊断状态：AI 交付绝不改 layoutPrefs（tab/折叠）与移动
// 导航；诊断的阅读与应用都在题目旁的 SurveyInlineReview（cover/question/
// insert 三类槽位投影），应用与忽略都按单条 finding 进行。测试直接对题旁
// Inline emit apply/dismiss 驱动工作台，不打开真实 Popover。

/** 题旁（question 槽位）的 Inline 实例：CanvasStub 固定把 q1 投影进该槽。 */
function questionReview(wrapper: ReturnType<typeof mount>) {
  return wrapper
    .findAllComponents(SurveyInlineReview)
    .find((inline) => inline.props("questionId") === "q1")!;
}

describe("问卷诊断修订的工作台闭环（逐条应用）", () => {
  const review = (version = 2) => ({
    type: "survey_review" as const, surveyId: "s-1", operationId: "review-integration-1",
    baseDraftVersion: version, summary: "澄清时间范围",
    findings: [
      { id: "f1", checkId: "wording.timeframe", questionId: "q1", title: "明确时间",
        severity: "major" as const, reason: "行为题需要时间范围", recommendation: "明确过去一学期",
        suggestedOps: [{ op: "update_question" as const, questionId: "q1", patch: { title: "过去一学期的备注" } }] },
      { id: "f2", checkId: "wording.timeframe", questionId: "q1", title: "统一核心题口径",
        severity: "major" as const, reason: "核心题需要完整回答", recommendation: "设为必答",
        suggestedOps: [{ op: "update_question" as const, questionId: "q1", patch: { required: true } }] },
    ],
  });

  it("两条 finding 逐条应用：两次事务、两个撤销步骤，第一条后另一条仍在且可继续", async () => {
    mocks.save.mockResolvedValue(detail({ currentRevisionId: null }));
    const { wrapper, copilotRegister } = await mountWorkspace("/u/surveys/s-1", "outline", { copilot: true });
    copilotRegister!.mock.calls[0]![0].onSurveyDeliveryFrame(review());
    await flushPromises();
    vi.useFakeTimers();

    const inline = questionReview(wrapper);
    expect(inline.props("report").findings.map((finding: { id: string }) => finding.id)).toEqual(["f1", "f2"]);
    expect(inline.props("stale")).toBe(false);

    inline.vm.$emit("apply", "f1");
    await flushPromises();
    expect(mocks.applyReview).toHaveBeenCalledWith("s-1", "f1", 2);
    expect(wrapper.findComponent(CanvasStub).props("modelValue").questions[0]).toMatchObject({ title: "过去一学期的备注" });

    const remaining = questionReview(wrapper);
    expect(remaining.props("report").findings.map((finding: { id: string }) => finding.id)).toEqual(["f2"]);
    expect(remaining.props("stale")).toBe(false);
    remaining.vm.$emit("apply", "f2");
    await flushPromises();
    expect(mocks.applyReview).toHaveBeenNthCalledWith(2, "s-1", "f2", 3);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(wrapper.findAllComponents(SurveyInlineReview)).toHaveLength(0);

    await wrapper.find(`button[aria-label="${t("surveys.undo")}"]`).trigger("click");
    await vi.advanceTimersByTimeAsync(1500);
    await flushPromises();
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save.mock.calls[0]![2].questions[0]).toMatchObject({ title: "过去一学期的备注", required: false });
    await wrapper.find(`button[aria-label="${t("surveys.undo")}"]`).trigger("click");
    await vi.advanceTimersByTimeAsync(1500);
    await flushPromises();
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(mocks.save.mock.calls[1]![2].questions[0]).toMatchObject({ title: "备注", required: false });
    wrapper.unmount();
  });

  it("旧基线诊断：题旁 Inline 标 stale，实际 emit apply 也不发保存", async () => {
    const { wrapper, copilotRegister } = await mountWorkspace("/u/surveys/s-1", "outline", { copilot: true });
    copilotRegister!.mock.calls[0]![0].onSurveyDeliveryFrame(review(1));
    await flushPromises();
    const inline = questionReview(wrapper);
    expect(inline.props("stale")).toBe(true);
    inline.vm.$emit("apply", "f1");
    await flushPromises();
    expect(mocks.save).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});

describe("SurveyWorkspacePage 诊断会话与视图边界（issue #224）", () => {
  const finding = (id: string, patch: Record<string, unknown>) => ({
    id, checkId: "wording.timeframe", questionId: "q1", title: `建议 ${id}`,
    severity: "major" as const, reason: "行为题需要时间范围", recommendation: "明确过去一学期",
    suggestedOps: [{ op: "update_question" as const, questionId: "q1", patch }],
  });
  const review = (version = 2, findings = [finding("f1", { title: "过去一学期的备注" })]) => ({
    type: "survey_review" as const, surveyId: "s-1", operationId: "review-view-1",
    baseDraftVersion: version, summary: "澄清时间范围", findings,
  });

  it("多题标题建议可完整预览后一次应用，撤销回到原问卷", async () => {
    const initial = detail({ currentRevisionId: null });
    initial.definition.questions.push({ id: "q2", type: "text", title: "第二题", required: false });
    initial.definition.pages[0]!.questionIds.push("q2");
    mocks.get.mockResolvedValue(initial);
    const applied = structuredClone(initial);
    applied.draftVersion = 3;
    applied.definition.questions[0]!.title = "修改第一题";
    applied.definition.questions[1]!.title = "修改第二题";
    applied.review = null;
    mocks.applyReviewPlan.mockResolvedValue(applied);
    const { wrapper, copilotRegister } = await mountWorkspace("/u/surveys/s-1", "outline", { copilot: true });
    const second = { ...finding("f2", { title: "修改第二题" }), questionId: "q2", suggestedOps: [{ op: "update_question" as const, questionId: "q2", patch: { title: "修改第二题" } }] };
    copilotRegister!.mock.calls[0]![0].onSurveyDeliveryFrame(review(2, [finding("f1", { title: "修改第一题" }), second]));
    await flushPromises();
    await wrapper.findAll("button").find((button) => button.text() === t("surveys.assistant.batchPreview"))!.trigger("click");
    await flushPromises();
    // openBatchPreview 里 crypto.subtle 的完成回调可能晚于 flushPromises 的一拍（全量并发下实测偶发）——轮询等弹层。
    const dialog = await vi.waitFor(() => {
      const dialog = wrapper.find(".dialog-stub");
      expect(dialog.exists()).toBe(true);
      return dialog;
    });
    expect(dialog.text()).toContain("备注");
    expect(dialog.text()).toContain("修改第一题");
    expect(dialog.text()).toContain("第二题");
    expect(dialog.text()).toContain("修改第二题");
    await dialog.findAll("button").find((button) => button.text() === t("surveys.assistant.batchApply"))!.trigger("click");
    await flushPromises();
    expect(mocks.applyReviewPlan).toHaveBeenCalledTimes(1);
    // 同上：应用链路也过一次 sha256Hex，关闭可能晚一拍。
    await vi.waitFor(() => expect(wrapper.find(".dialog-stub").exists()).toBe(false));
    await wrapper.find(`button[aria-label="${t("surveys.undo")}"]`).trigger("click");
    expect(wrapper.findComponent(CanvasStub).props("modelValue").questions.map((q: { title: string }) => q.title)).toEqual(["备注", "第二题"]);
    wrapper.unmount();
  });

  it("survey_review 帧到达：诊断落题旁 Inline（无顶部诊断条），但不切 tab、不展开左栏、不打开移动导航", async () => {
    const prefs = spyPrefs();
    const { wrapper, copilotRegister } = await mountWorkspace(
      "/u/surveys/s-1", "outline", { copilot: true, layoutPrefs: () => prefs },
    );
    copilotRegister!.mock.calls[0]![0].onSurveyDeliveryFrame(review());
    await flushPromises();

    const inline = questionReview(wrapper);
    expect(inline.props("report")).toMatchObject({ operationId: "review-view-1" });
    // 阅读位置只在题目旁：整页没有顶部批量操作条。
    expect(wrapper.find(".review-bar").exists()).toBe(false);
    expect(prefs.activeLeftTab.value).toBe("outline");
    expect(prefs.leftCollapsed.value).toBe(false);
    expect(wrapper.find(".mobile-survey-toggle").attributes("aria-expanded")).toBe("false");
    wrapper.unmount();
  });

  it("用户在大纲 tab 时收到诊断：题旁 Inline 可见，视图偏好原样不动", async () => {
    const prefs = spyPrefs();
    const { wrapper, copilotRegister } = await mountWorkspace(
      "/u/surveys/s-1", "outline", { copilot: true, layoutPrefs: () => prefs },
    );
    copilotRegister!.mock.calls[0]![0].onSurveyDeliveryFrame(review());
    await flushPromises();
    expect(questionReview(wrapper).exists()).toBe(true);
    expect(prefs.activeLeftTab.value).toBe("outline");
    expect(prefs.leftCollapsed.value).toBe(false);
    wrapper.unmount();
  });

  it("报告落地后草稿又保存过：Inline 转 stale，实际 emit apply 也不发保存", async () => {
    mocks.save.mockResolvedValue({ ...detail({ currentRevisionId: null }), draftVersion: 3 });
    const { wrapper, copilotRegister } = await mountWorkspace("/u/surveys/s-1", "outline", { copilot: true });
    vi.useFakeTimers();
    copilotRegister!.mock.calls[0]![0].onSurveyDeliveryFrame(review());
    await flushPromises();
    expect(questionReview(wrapper).props("stale")).toBe(false);

    await wrapper.find(".canvas-stub").trigger("click");
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(questionReview(wrapper).props("stale")).toBe(true);

    questionReview(wrapper).vm.$emit("apply", "f1");
    await flushPromises();
    await vi.advanceTimersByTimeAsync(1600);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it("单条应用失败：report 保留且没有普通保存或假成功", async () => {
    mocks.applyReview.mockRejectedValue(new SurveysApiError(500, "server", null));
    const { wrapper, copilotRegister } = await mountWorkspace("/u/surveys/s-1", "outline", { copilot: true });
    copilotRegister!.mock.calls[0]![0].onSurveyDeliveryFrame(review());
    await flushPromises();
    questionReview(wrapper).vm.$emit("apply", "f1");
    await flushPromises();
    expect(mocks.applyReview).toHaveBeenCalledTimes(1);
    expect(mocks.save).not.toHaveBeenCalled();
    const inline = questionReview(wrapper);
    expect(inline.props("report").findings.map((finding: { id: string }) => finding.id)).toEqual(["f1"]);
    expect(inline.props("stale")).toBe(false);
    wrapper.unmount();
  });

  it("详情携带待处理报告时刷新恢复题旁建议", async () => {
    mocks.get.mockResolvedValue({ ...detail({ currentRevisionId: null }), review: review() });
    const { wrapper } = await mountWorkspace("/u/surveys/s-1", "outline", { copilot: true });
    expect(questionReview(wrapper).props("report")).toMatchObject({ operationId: "review-view-1" });
    wrapper.unmount();
  });

  it("单条忽略：不发保存，仅移除该条建议；无剩余时整份诊断消失", async () => {
    const { wrapper, copilotRegister } = await mountWorkspace("/u/surveys/s-1", "outline", { copilot: true });
    copilotRegister!.mock.calls[0]![0].onSurveyDeliveryFrame(
      review(2, [finding("f1", { title: "过去一学期的备注" }), finding("f2", { required: true })]),
    );
    await flushPromises();
    questionReview(wrapper).vm.$emit("dismiss", "f1");
    await flushPromises();
    expect(mocks.dismissReview).toHaveBeenCalledWith("s-1", "f1");
    expect(mocks.save).not.toHaveBeenCalled();
    expect(questionReview(wrapper).props("report").findings.map((finding: { id: string }) => finding.id)).toEqual(["f2"]);

    questionReview(wrapper).vm.$emit("dismiss", "f2");
    await flushPromises();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(wrapper.findAllComponents(SurveyInlineReview)).toHaveLength(0);
    wrapper.unmount();
  });
});

// ── 导航收敛与 Copilot surface 呈现（issue #224 M2）────────────────────────
describe("SurveyWorkspacePage 导航收敛与 surface 呈现（issue #224 M2）", () => {
  it("侧栏按阶段精准配置（设计留 design/outline、收集无外层侧栏、分析复用原生可收起目录栏）；顶栏全阶段常驻状态 Tag 与版本", async () => {
    mocks.get.mockResolvedValue(detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }));
    const { wrapper } = await mountWorkspace();
    const shell = wrapper.findComponent({ name: "SurveyWorkbenchShell" });
    expect(shell.props("tabs").map((tab: { id: string }) => tab.id)).toEqual(["design", "outline"]);
    expect(wrapper.find(".topbar-title .mw-tag").text()).toBe(t("surveys.status.published"));
    expect(wrapper.find(".topbar-version").text()).toBe(t("surveys.revisionNumber", { n: 1 }));

    await segments(wrapper)[1]!.trigger("click");
    await flushPromises();
    expect(shell.props("tabs")).toEqual([]);
    expect(wrapper.find(".topbar-title .mw-tag").text()).toBe(t("surveys.status.published"));

    await segments(wrapper)[2]!.trigger("click");
    await flushPromises();
    expect(shell.props("tabs").map((tab: { id: string }) => tab.id)).toEqual(["toc"]);
    expect(wrapper.find(".topbar-title .mw-tag").text()).toBe(t("surveys.status.published"));
    wrapper.unmount();
  });

  it("回收中且草稿一致时设计段默认只读；点「修订新版本」解锁，「退出修订」复锁；已关闭永久只读", async () => {
    const draft = definition();
    const publishedClean = detail({
      currentRevisionId: "00000000-0000-4000-8000-000000000002",
      contentHash: sha256Hex(canonicalSurveyJson(draft)),
    });
    publishedClean.revisions[0]!.contentFingerprint = sha256Hex(canonicalContentJson(draft));
    mocks.get.mockResolvedValue(publishedClean);
    const { wrapper } = await mountWorkspace();
    await flushPromises();

    expect(wrapper.find(".draft-state").text()).toBe(t("surveys.designLockedHint"));
    expect(publishButton(wrapper)).toBeUndefined();

    await wrapper.findAll("button").find((b) => b.text() === t("surveys.editNewVersion"))!.trigger("click");
    await flushPromises();
    expect(publishButton(wrapper)).toBeDefined();

    await wrapper.findAll("button").find((b) => b.text() === t("surveys.exitRevisionEdit"))!.trigger("click");
    await flushPromises();
    expect(wrapper.find(".draft-state").text()).toBe(t("surveys.designLockedHint"));
    wrapper.unmount();

    const closedDetail = {
      ...detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
      status: "closed" as const,
    };
    mocks.get.mockResolvedValue(closedDetail);
    const closed = await mountWorkspace();
    await flushPromises();
    expect(closed.wrapper.find(".draft-state").text()).toBe(t("surveys.designClosedReadOnly"));
    expect(closed.wrapper.findAll("button").some((b) => b.text() === t("surveys.editNewVersion"))).toBe(false);
    closed.wrapper.unmount();
  });

  it("标题区提供返回箭头与标题切换问卷入口（轻量按需，不恢复 surveys tab）", async () => {
    const { wrapper } = await mountWorkspace();
    const switcher = wrapper.findComponent(SurveySwitcher);
    expect(switcher.exists()).toBe(true);
    expect(switcher.props("currentId")).toBe("s-1");
    expect(switcher.props("currentTitle")).toBe("问卷");
    expect(wrapper.find(".switcher-back").attributes("aria-label")).toBe(t("surveys.switcher.back"));
    expect(wrapper.find(".switcher-trigger").text()).toContain("问卷");
    wrapper.unmount();
  });

  it("surface 注册唯一诊断技能动作；顶栏不再重复提供入口", async () => {
    mocks.save.mockResolvedValue(detail({ currentRevisionId: null }));
    const { wrapper, copilotPresentation, copilotRelease } = await mountWorkspace(
      "/u/surveys/s-1", "outline", { copilot: true },
    );
    expect(copilotPresentation).toHaveBeenCalled();
    const presentation = copilotPresentation!.mock.calls.at(-1)![0] as {
      title: string;
      description: string;
      composerPlaceholder: string;
      actions: Array<{ id: string; label: string; primary?: boolean; skillId?: string }>;
    };
    expect(presentation.title).toBe(t("surveys.copilot.surfaceTitle"));
    expect(presentation.composerPlaceholder).toBe(t("surveys.copilot.surfacePlaceholder"));
    expect(presentation.actions).toHaveLength(1);
    expect(presentation.actions[0]).toMatchObject({
      id: "survey-review",
      primary: false,
      skillId: "survey-review",
    });
    expect(wrapper.findAll("button").filter((b) => b.text() === t("surveys.assistant.review"))).toHaveLength(0);
    wrapper.unmount();
    // 卸载清理归 releasePageState（契约上负责页面写入桥的状态，含 surface）。
    expect(copilotRelease).toHaveBeenCalled();
  });

  it("分析阶段 surface 注册 survey-analysis 技能动作（只挂胶囊，不暗自直发）", async () => {
    mocks.get.mockResolvedValue(
      detail({ currentRevisionId: "00000000-0000-4000-8000-000000000002" }),
    );
    const { wrapper, copilotPresentation } = await mountWorkspace(
      "/u/surveys/s-1?stage=analysis", "outline", { copilot: true },
    );
    const presentation = copilotPresentation!.mock.calls.at(-1)![0] as {
      composerPlaceholder: string;
      actions: Array<{ id: string; skillId: string; prompt?: string }>;
    };
    expect(presentation.composerPlaceholder).toBe(t("surveys.copilot.surfaceAnalysisPlaceholder"));
    expect(presentation.actions).toHaveLength(1);
    expect(presentation.actions[0]).toMatchObject({
      id: "survey-analysis",
      skillId: "survey-analysis",
    });
    expect(presentation.actions[0]!.prompt).toBeUndefined();
    wrapper.unmount();
  });

  it("选中题时 surface 文案体现当前题", async () => {
    const { wrapper, copilotPresentation, copilotRelease } = await mountWorkspace("/u/surveys/s-1", "outline", { copilot: true });
    await wrapper.find(".select-q1").trigger("click");
    await flushPromises();
    const presentation = copilotPresentation!.mock.calls.at(-1)![0] as {
      description: string;
      composerPlaceholder: string;
    };
    expect(presentation.description).toBe(t("surveys.copilot.surfaceQuestionDescription", { title: "备注" }));
    expect(presentation.composerPlaceholder).toBe(t("surveys.copilot.surfaceQuestionPlaceholder", { title: "备注" }));
    wrapper.unmount();
    expect(copilotRelease).toHaveBeenCalled();
  });
});
