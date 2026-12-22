<script setup lang="ts">
// 问卷工作区（issue #217）：SurveyWorkbenchShell 三岛工作台。左岛 = 大纲 /
// 版本两 tab（回收上限在发放段内联编辑）；中岛顶部是生命周期轨道（设计 →
// 发放 → 数据 → 分析），未发布时后三段锁定，发布成功后自动落到发放段。
// 编辑模型：中岛画布就地编辑，所有变更走 useSurveyDraftHistory.commit
// 同一入口；自动保存防抖 PATCH（expectedVersion 乐观锁），顶栏只有保存状态与
// 撤销/重做——冲突是终态，必须重新加载，绝不覆盖其他窗口。Copilot 右岛由
// 宿主按路由 scope（survey:{surveyId}）常驻：survey_edit 交付帧在本地当前
// 草稿上重放 ops（与手工编辑同一历史栈，撤销同源），survey_create 帧导航。
// 导航出口一律 host.navigate；vue-router 只用于读路由参数与离开守卫。
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import { vScrollFade } from "@mango-write/ui-vue/lib/scroll-fade";
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter, type RouteLocationNormalized } from "vue-router";
import { useI18n } from "vue-i18n";
import { useConfirm } from "@mango-write/ui-vue/lib/confirm";
import Button from "@mango-write/ui-vue/components/Button";
import Dialog from "@mango-write/ui-vue/components/Dialog";
import Menu from "@mango-write/ui-vue/components/Menu";
import Message from "@mango-write/ui-vue/components/Message";
import Select from "@mango-write/ui-vue/components/Select";
import Tag from "@mango-write/ui-vue/components/Tag";
import { Check, ChevronUp, Compass, Eye, List, Menu as MenuIcon, MoreHorizontal, Pencil, Redo2, Send, Trash2, TriangleAlert, Undo2 } from "lucide-vue-next";
import type {
  SurveyDetail,
  SurveyPretestItemFeedback,
  SurveyStatus,
  ToolSurveyDelivery,
} from "../../contracts/index.js";
import {
  applySurveyOps,
  canonicalContentJson,
  canonicalSurveyJson,
  canRecordAiAddedQuestions,
  recordAiAddedQuestions,
  sha256Hex,
  validateSurveyDefinition,
} from "../../core/index.js";

import { AsyncSlot } from "@mango-write/ui-vue";
import SurveyWorkbenchShell, {
  type SurveyShellTab,
} from "../components/SurveyWorkbenchShell.vue";
import {
  SurveysApiError,
  useSurveysHost,
  type SurveysCopilotSurface,
  type SurveysCopilotSurfacePresentation,
} from "../host.js";
import { useSurveysNotify } from "../notify.js";
import { useSurveysApi, type PretestSummaryView } from "../api.js";
import SurveyDesignCanvas from "../components/SurveyDesignCanvas.vue";
import SurveyDataAnalysis from "../components/SurveyDataAnalysis.vue";
import SurveyLifecycleTrack from "../components/SurveyLifecycleTrack.vue";
import SurveyOutlinePanel from "../components/SurveyOutlinePanel.vue";
import SurveyDistributePanel from "../components/SurveyDistributePanel.vue";
import SurveyPreviewOverlay from "../components/SurveyPreviewOverlay.vue";
import SurveyPretestPanel from "../components/SurveyPretestPanel.vue";
import SurveyResearchDesignSummary from "../components/SurveyResearchDesignSummary.vue";
import SurveySwitcher from "../components/SurveySwitcher.vue";
import SurveyInlineReview from "../components/SurveyInlineReview.vue";
import SurveyProposeBar, { type ProposeLocateTarget } from "../components/SurveyProposeBar.vue";
import SurveyStageNavigation from "../components/SurveyStageNavigation.vue";
import { reviewChangeRows, type ReviewChangeRow } from "../lib/review-change-rows.js";
import {
  formatReadOnlyEditCopyText,
  summarizeAppliedEdit,
  type AppliedAiEditSummary,
} from "../lib/propose-summary.js";
import { formatSurveyDateTime } from "../lib/dataset.js";
import type { SurveyCollectHealth } from "../lib/quality.js";
import type { SurveysAnalysisFocusIntent } from "../research-host.js";
import type { SurveyStageNavigation as SurveyStageNavigationModel } from "../workspace-navigation.js";
import {
  takeAiCreatedSurveyHandoff,
  setAiCreatedSurveyHandoff,
  type AiCreatedSurveyHandoff,
} from "../lib/ai-created-handoff.js";
import { useSurveyAutosave } from "../composables/useSurveyAutosave.js";
import {
  useSurveyDraftHistory,
  type SurveyDraftState,
} from "../composables/useSurveyDraftHistory.js";
import { useSurveyReviewSession } from "../composables/useSurveyReviewSession.js";

type Stage = "design" | "data" | "analysis";

const { t } = useI18n();
const route = useRoute(),
  router = useRouter(),
  confirm = useConfirm();
const host = useSurveysHost();
const notify = useSurveysNotify();
const surveysApi = useSurveysApi();

const survey = ref<SurveyDetail | null>(null);
const loading = ref(true);
const busy = ref(false);
const error = ref("");
function stageFromRoute(): Stage {
  if (typeof route.query.run === "string") return "analysis";
  const value = route.query.stage;
  if (value === "distribute") return "data";
  return value === "data" || value === "analysis" ? value : "design";
}
const stage = ref<Stage>(stageFromRoute());
const workspaceRevisionId = ref(
  typeof route.query.revisionId === "string" ? route.query.revisionId : "",
);
const selectedQuestionId = ref("");
const focusVariableId = ref("");
const focusIntent = ref<SurveysAnalysisFocusIntent | null>(null);
const previewOpen = ref(false);
const mobileNavigationOpen = ref(false);
const stageBodyRef = ref<{ $el?: HTMLElement } | HTMLElement | null>(null);
const canvasRef = ref<InstanceType<typeof SurveyDesignCanvas> | null>(null);
const dataAnalysisRef = ref<InstanceType<typeof SurveyDataAnalysis> | null>(null);
const stageNavigation = ref<SurveyStageNavigationModel | null>(null);
const collectHealth = ref<SurveyCollectHealth | null>(null);

const pageActive = ref(true);
// KeepAlive 多标签按 surveyId 分实例缓存时，失活实例不得跟随全局 route.params.surveyId
// 漂移重载；仅当同一激活实例在无 KeepAlive 宿主内原地切参时才更新绑定 id。
const boundSurveyId = ref(
  typeof route.params.surveyId === "string" ? route.params.surveyId : "",
);
const surveyId = computed(() => boundSurveyId.value);

const leftTabs = computed<SurveyShellTab[]>(() => {
  if (stage.value === "data") return [];
  if (stage.value === "analysis") {
    return [{ id: "toc", label: t("surveys.report.tocButton"), icon: List }];
  }
  return [
    { id: "design", label: t("surveys.designTab"), icon: Compass },
    { id: "outline", label: t("surveys.outlineTab"), icon: List },
  ];
});
function updateWorkspaceQuery(patch: Record<string, string | undefined>) {
  if (!pageActive.value || route.params.surveyId !== boundSurveyId.value) return;
  void router.replace({ query: { ...route.query, ...patch } });
}

// ── 草稿状态：历史栈 + 自动保存 ──────────────────────────────────────────
const history = useSurveyDraftHistory({
  definition: {
    version: 1,
    title: "",
    description: "",
    consent: "",
    questions: [],
    pages: [],
  },
  responseLimit: 5000,
});
const definition = computed(() => history.current.value.definition);
const responseLimit = computed(() => history.current.value.responseLimit);
const stageTitle = computed(() => definition.value.title.trim() || survey.value?.title.trim() || "");
watch(
  [stageTitle, pageActive],
  ([title, active]) => {
    if (active && title) host.setStageTitle?.(surveyId.value, title);
  },
  { immediate: true },
);
const draftVersion = ref(1);
function definitionForSave(value: SurveyDetail["definition"]) {
  return value.sourceRecords === undefined && survey.value?.definition.sourceRecords?.length
    ? { ...value, sourceRecords: [] } : value;
}

const autosave = useSurveyAutosave({
  getState: () => history.current.value,
  getVersion: () => draftVersion.value,
  setVersion: (version) => (draftVersion.value = version),
  save: async (state: SurveyDraftState, expectedVersion: number) => {
    const next = await surveysApi.save(
      survey.value!.id,
      expectedVersion,
      definitionForSave(state.definition),
      state.responseLimit,
    );
    // 工作副本是唯一真相：服务端回包只更新外壳字段，不回写 definition。
    survey.value = {
      ...next,
      definition: history.current.value.definition,
      responseLimit: history.current.value.responseLimit,
    };
    return next.draftVersion;
  },
  // pagehide 瞬间的同步落盘（keepalive）：不等响应。认证/租户头由宿主 beacon 持有。
  beacon: (state, expectedVersion) => {
    const target = survey.value;
    if (!target) return;
    host.transport.beacon?.(`/api/surveys/${target.id}`, {
      expectedVersion,
      definition: definitionForSave(state.definition),
      responseLimit: state.responseLimit,
    });
  },
  enabled: () => !!survey.value?.canWrite,
});

/** 所有编辑（画布、设置面板、发放页的回收上限）的唯一变更入口。 */
function commit(next: SurveyDraftState, label?: string) {
  recentAiEdit.value = null;
  canUndoAiEdit.value = false;
  history.commit(next, { source: "user", label });
  autosave.schedule();
}
function commitDefinition(next: SurveyDetail["definition"], label?: string) {
  commit({ ...history.current.value, definition: next }, label);
}
async function updateResponseLimit(limit: number) {
  commit({ ...history.current.value, responseLimit: limit });
  const ok = await autosave.flush();
  if (ok) notify.success(t("surveys.responseLimitSaved"));
}
function onReviewApply(next: SurveyDetail, label: string) {
  recentAiEdit.value = null;
  canUndoAiEdit.value = false;
  survey.value = next;
  draftVersion.value = next.draftVersion;
  history.commit(
    { definition: next.definition, responseLimit: next.responseLimit },
    { source: "assistant", label },
  );
  autosave.settled();
}
function onReviewDismiss(next: SurveyDetail) {
  // 忽略诊断不变更草稿内容：绝不回写 draftVersion，避免用远端新版本号掩盖其他窗口的并发修改。
  survey.value = survey.value
    ? { ...survey.value, review: next.review ?? null }
    : next;
}
// 撤销/重做改写历史：先把在途保存落盘，保证 PATCH 的 expectedVersion 以
// 落盘后的版本为基点单调、最终落盘内容 = 当前画布内容；否则撤销后的保存与
// 在途保存竞速，刷新窗口可能把撤销前的正文留成服务端正本。防抖未发的
// pending 不必先发：schedule() 会以撤销后的快照重新计时，一发即最新。
async function undo() {
  recentAiEdit.value = null;
  canUndoAiEdit.value = false;
  if (autosave.status.value === "saving") await autosave.flush();
  if (history.undo()) autosave.schedule();
}
async function redo() {
  recentAiEdit.value = null;
  canUndoAiEdit.value = false;
  if (autosave.status.value === "saving") await autosave.flush();
  if (history.redo()) autosave.schedule();
}

// ── Copilot 桥（issue #217）：survey_edit 交付帧 → 本地重放 ops ─────────────
// 撤销与手工编辑共用同一条历史栈（source:"assistant" 不参与合并）；帧只经
// 活流到达一次，应用前先 flush 在途保存（PATCH 基点单调，与撤销同一做法）。
// 新鲜度闸（#223 §6）：交付带 baseDraftVersion（服务端校验 ops 的草稿版本），
// 与本地已落盘版本不一致或本地有未保存编辑时不自动重放——推理期间的人工
// 改动不能被迟到的结果覆盖，转横幅让用户决定。
type SurveyEditDelivery = Extract<ToolSurveyDelivery, { type: "survey_edit" }>;
const aiStaleDelivery = ref<SurveyEditDelivery | null>(null);
const recentAiEdit = ref<AppliedAiEditSummary | null>(null);
const canUndoAiEdit = ref(false);
const {
  report: reviewReport,
  busy: reviewBusy,
  applying: reviewApplying,
  plan: reviewPlan,
  stale: reviewStale,
  receive: receiveReview,
  discard: discardReview,
  discardFinding,
  discardAll: discardAllReview,
  request: askResearch,
  applyFinding,
  applyPlan,
} = useSurveyReviewSession({
  surveyId: () => surveyId.value,
  canWrite: () => !!survey.value?.canWrite,
  draftVersion: () => draftVersion.value,
  history,
  autosave,
  api: surveysApi,
  onApply: onReviewApply,
  onDismiss: onReviewDismiss,
  copilot: host.copilot,
  notify,
  t,
});
const batchPreview = ref<{ operationId: string; version: number; candidateFingerprint: string; findingIds: string[]; rows: ReviewChangeRow[] } | null>(null);
const batchConfirming = ref(false);
const batchFields = new Set(["title", "required", "min", "max", "minLabel", "maxLabel", "multiline", "maxLength"]);
const canPreviewBatch = computed(() => {
  const plan = reviewPlan.value;
  const report = reviewReport.value;
  if (!survey.value?.canWrite || reviewStale.value || !report || plan?.status !== "ready" || !plan.candidateDefinition) return false;
  const ids = plan.groups.flatMap((group) => group.findingIds);
  const base = canonicalSurveyJson(definition.value);
  if (report.findings.filter((item) => ids.includes(item.id)).some((item) => {
    const result = applySurveyOps(definition.value, item.suggestedOps ?? []);
    return result.rejected.length > 0 || canonicalSurveyJson(result.definition) === base;
  })) return false;
  return ids.length >= 2 && plan.ops.every((op) => op.op === "update_question" &&
    Object.entries(op.patch).length > 0 && Object.entries(op.patch).every(([field, value]) =>
      batchFields.has(field) && (typeof value === "string" || typeof value === "number" || typeof value === "boolean")));
});
async function openBatchPreview() {
  const plan = reviewPlan.value;
  const report = reviewReport.value;
  if (!canPreviewBatch.value || !plan?.candidateDefinition || !report) return;
  const context = { original: definition.value, candidate: plan.candidateDefinition, findings: report.findings, t };
  const rows = [...new Map(plan.groups.flatMap((group) => reviewChangeRows(group, context)).map((row) => [row.key, row])).values()];
  if (!rows.length) return;
  const version = draftVersion.value;
  const candidateFingerprint = await sha256Hex(canonicalSurveyJson(plan.candidateDefinition));
  if (reviewPlan.value !== plan || reviewReport.value !== report || draftVersion.value !== version || reviewStale.value) return;
  batchPreview.value = { operationId: report.operationId, version, candidateFingerprint,
    findingIds: plan.groups.flatMap((group) => group.findingIds), rows };
}
async function confirmBatchPreview() {
  const preview = batchPreview.value;
  if (!preview || batchConfirming.value) return;
  batchConfirming.value = true;
  try {
    if (await applyPlan(preview.operationId, preview.candidateFingerprint, preview.findingIds, preview.version)) batchPreview.value = null;
  } finally {
    batchConfirming.value = false;
  }
}
const reviewQuestionIds = computed(() => [
  ...new Set((reviewReport.value?.findings ?? []).flatMap((finding) => finding.questionId ? [finding.questionId] : [])),
]);
const reviewAdditions = computed(() => (reviewReport.value?.findings ?? []).flatMap((finding) =>
  (finding.suggestedOps ?? []).flatMap((op) => {
    if (op.op !== "add_question" || typeof op.question.id !== "string") return [];
    const page = definition.value.pages.find((item) => item.id === op.pageId);
    const index = op.index ?? page?.questionIds.length ?? 0;
    return [{
      questionId: op.question.id,
      pageId: op.pageId,
      afterId: index > 0 && page && index < page.questionIds.length ? page.questionIds[index - 1]! : null,
      beforeQuestionId: index === 0 ? page?.questionIds[0] : undefined,
    }];
  }),
));
// AI 建卷落地提示（issue #217）：survey_create 帧载荷经一次性单槽带进工作区，
// load 成功后取走展示——生成会话是 global scope，落进右岛的新 survey 会话是
// 空的，这张卡补上「AI 刚建了什么」。取走即清，刷新不重复。
const aiCreatedCard = ref<AiCreatedSurveyHandoff | null>(null);

function applyEditDelivery(delivery: SurveyEditDelivery, persisted: boolean) {
  const before = history.current.value.definition;
  if (persisted && delivery.definition && delivery.draftVersion !== undefined) {
    const nextDefinition = delivery.definition;
    if (canonicalSurveyJson(nextDefinition) !== canonicalSurveyJson(before)) {
      history.commit(
        { ...history.current.value, definition: nextDefinition },
        { source: "assistant", label: delivery.summary },
      );
      recentAiEdit.value = summarizeAppliedEdit(before, nextDefinition, delivery.appliedOps, {
        operationId: delivery.operationId,
        summary: delivery.summary,
      });
      canUndoAiEdit.value = true;
    }
    if (survey.value) {
      survey.value = {
        ...survey.value,
        title: nextDefinition.title,
        definition: nextDefinition,
        draftVersion: delivery.draftVersion,
      };
    }
    draftVersion.value = delivery.draftVersion;
    autosave.settled();
    notify.success(t("surveys.copilot.applied", { n: delivery.appliedOps.length }));
    if (delivery.rejected?.length) {
      notify.warn(t("surveys.copilot.rejected", { n: delivery.rejected.length }));
    }
    return;
  }
  const result = applySurveyOps(before, delivery.appliedOps);
  if (!canRecordAiAddedQuestions(before, result.definition)) {
    notify.warn(t("surveys.copilot.sourceCapacity"));
    return;
  }
  if (result.definition !== history.current.value.definition) {
    const nextDefinition = recordAiAddedQuestions(before, result.definition);
    if (delivery.draftVersion !== undefined && delivery.draftVersion > draftVersion.value) {
      draftVersion.value = delivery.draftVersion;
      if (survey.value) {
        survey.value = {
          ...survey.value,
          title: nextDefinition.title,
          definition: nextDefinition,
          draftVersion: delivery.draftVersion,
        };
      }
    }
    history.commit(
      { ...history.current.value, definition: nextDefinition },
      { source: "assistant", label: delivery.summary },
    );
    recentAiEdit.value = summarizeAppliedEdit(before, nextDefinition, delivery.appliedOps, {
      operationId: delivery.operationId,
      summary: delivery.summary,
    });
    canUndoAiEdit.value = true;
    autosave.schedule();
    notify.success(t("surveys.copilot.applied", { n: result.applied.length }));
  }
  if (result.rejected.length > 0) {
    notify.warn(t("surveys.copilot.rejected", { n: result.rejected.length }));
  }
}

async function applySurveyDelivery(delivery: ToolSurveyDelivery) {
  if (!pageActive.value) return;
  if (delivery.type === "survey_review") {
    if (delivery.surveyId && delivery.surveyId !== surveyId.value) return;
    receiveReview(delivery);
    return;
  }
  if (delivery.type !== "survey_edit") {
    setAiCreatedSurveyHandoff(delivery);
    notify.success(t("surveys.copilot.created", { title: delivery.title }));
    host.navigate({ name: "surveys.detail", surveyId: delivery.surveyId });
    return;
  }
  if (delivery.surveyId !== surveyId.value) return;
  if (!survey.value?.canWrite) {
    notify.warn(t("surveys.copilot.readOnly"));
    recentAiEdit.value = {
      operationId: delivery.operationId,
      summary: delivery.summary,
      count: delivery.appliedOps.length,
      questionIds: [],
      coverChanged: false,
      readOnly: true,
      copyText: formatReadOnlyEditCopyText(delivery.summary, delivery.appliedOps),
    };
    canUndoAiEdit.value = false;
    return;
  }
  if (autosave.status.value === "saving") await autosave.flush();
  const settled = autosave.status.value === "idle" || autosave.status.value === "saved";
  if (
    settled &&
    delivery.draftVersion !== undefined &&
    delivery.draftVersion <= draftVersion.value &&
    delivery.definition &&
    canonicalSurveyJson(delivery.definition) === canonicalSurveyJson(definition.value)
  ) {
    return;
  }
  if (!settled || delivery.baseDraftVersion !== draftVersion.value) {
    aiStaleDelivery.value = delivery;
    return;
  }
  applyEditDelivery(
    delivery,
    delivery.definition !== undefined && delivery.draftVersion !== undefined,
  );
}

function dismissAiEdit() {
  recentAiEdit.value = null;
  canUndoAiEdit.value = false;
}

function locateProposeTarget(target: ProposeLocateTarget) {
  if (target.kind === "question") {
    void canvasRef.value?.locateQuestion(target.questionId, { flash: true });
    return;
  }
  if (target.kind === "page") {
    canvasRef.value?.locatePage(target.pageId);
    return;
  }
  canvasRef.value?.locateCover();
}

function confirmStaleDelivery() {
  const delivery = aiStaleDelivery.value;
  aiStaleDelivery.value = null;
  if (delivery) applyEditDelivery(delivery, false);
}

const copilotOwner = Symbol("survey-workspace");

const copilotSurface = (): SurveysCopilotSurface | null =>
  surveyId.value ? { kind: "survey", id: surveyId.value } : null;
let unregisterCopilotHandlers: (() => void) | undefined;
function mountCopilotHandlers() {
  unregisterCopilotHandlers?.();
  unregisterCopilotHandlers = host.copilot?.registerHandlers(
    {
      onSurveyDeliveryFrame: (delivery) => void applySurveyDelivery(delivery),
      onBeforeSend: async () => {
        if (survey.value?.canWrite) {
          if (!(await autosave.flush())) {
            notify.warn(t("surveys.assistant.saveFirst"));
            return false;
          }
        }
      },
    },
    { surface: copilotSurface },
  );
}
mountCopilotHandlers();

const activeDataSource = ref<{
  syntheticBatchId: string | null;
  syntheticBatchName: string | null;
}>({ syntheticBatchId: null, syntheticBatchName: null });

// 上下文引用：设计态锚定当前选中题目与所在页；数据/分析态锚定当前阶段、版本、数据源与运行（协议 §5.1）。
const copilotContextRefs = computed(() => {
  const current = survey.value;
  if (!current) return [];
  if (stage.value === "data" || stage.value === "analysis") {
    const activeRevId = workspaceRevisionId.value || current.currentRevisionId || "";
    const activeRunId = typeof route.query.run === "string" ? route.query.run : "";
    const revNo = current.revisions.find((r) => r.id === activeRevId)?.revision;
    const stageLabel = t(stage.value === "data" ? "surveys.stage.data" : "surveys.stage.analysis");
    const parts = [stageLabel];
    if (revNo) parts.push(`v${revNo}`);
    if (activeRevId && activeRevId !== current.currentRevisionId) {
      parts.push(`revisionId:${activeRevId}`);
    }
    parts.push(
      activeDataSource.value.syntheticBatchId
        ? t("surveys.copilot.contextSourceSynthetic", {
            name: activeDataSource.value.syntheticBatchName || activeDataSource.value.syntheticBatchId,
            id: activeDataSource.value.syntheticBatchId,
          })
        : t("surveys.copilot.contextSourceReal"),
    );
    if (activeRunId) parts.push(`run:${activeRunId}`);
    if (!current.canWrite) parts.push(t("surveys.copilot.contextReadOnly"));
    return [
      {
        kind: "survey-page" as const,
        refId: `stage:${stage.value}`,
        snippet: parts.join(" · "),
      },
    ];
  }
  const selectedId = selectedQuestionId.value;
  if (!selectedId) return [];
  const question = definition.value.questions.find((candidate) => candidate.id === selectedId);
  if (!question) return [];
  const page = definition.value.pages.find((candidate) => candidate.questionIds.includes(selectedId));
  const requiredMark = question.required ? t("surveys.copilot.contextRequired") : "";
  return [
    ...(page
      ? [{
          kind: "survey-page" as const,
          refId: page.id,
          snippet: t("surveys.copilot.contextPage", { title: page.title.slice(0, 30) }),
        }]
      : []),
    {
      kind: "survey-question" as const,
      refId: question.id,
      snippet: t("surveys.copilot.contextQuestion", {
        title: question.title.slice(0, 40),
        type: question.type,
        required: requiredMark,
      }),
    },
  ];
});
watch(
  copilotContextRefs,
  (refs) => {
    if (!pageActive.value) return;
    host.copilot?.setContextRefs(refs, copilotOwner);
  },
  { immediate: true },
);

// Copilot 面板呈现（issue #224 M2）：诊断由面板动作经 Skill 发起，题目旁的
// 修改建议是主要阅读位置；卸载后的 surface 清理归 releasePageState。
const copilotPresentation = computed<SurveysCopilotSurfacePresentation | null>(() => {
  if (!host.copilot?.setSurfacePresentation || !survey.value) return null;
  const selected = definition.value.questions.find(
    (question) => question.id === selectedQuestionId.value,
  );
  return {
    title: t("surveys.copilot.surfaceTitle"),
    description:
      stage.value !== "design"
        ? t("surveys.copilot.surfaceStageDescription")
        : selected
          ? t("surveys.copilot.surfaceQuestionDescription", { title: selected.title.slice(0, 40) })
          : t("surveys.copilot.surfaceDescription"),
    composerPlaceholder:
      stage.value === "data" || stage.value === "analysis"
        ? t("surveys.copilot.surfaceAnalysisPlaceholder")
        : selected
          ? t("surveys.copilot.surfaceQuestionPlaceholder", { title: selected.title.slice(0, 40) })
          : t("surveys.copilot.surfacePlaceholder"),
    actions:
      stage.value === "design" && survey.value.canWrite
        ? [{ id: "survey-review", label: t("surveys.assistant.review"), primary: false, skillId: "survey-review" }]
        : stage.value === "data" || stage.value === "analysis"
          ? [{ id: "survey-analysis", label: t("surveys.assistant.analyze"), primary: false, skillId: "survey-analysis" }]
          : [],
  };
});
watch(
  copilotPresentation,
  (value) => {
    if (!pageActive.value) return;
    host.copilot?.setSurfacePresentation?.(value ?? undefined, copilotOwner);
  },
  { immediate: true },
);

const canUndo = computed(
  () => history.canUndo.value && stage.value === "design" && !!survey.value?.canWrite,
);
const canRedo = computed(
  () => history.canRedo.value && stage.value === "design" && !!survey.value?.canWrite,
);

// Cmd/Ctrl+Z / Shift+Z：IME 组合输入、TipTap 富文本与弹窗/搜索框内放行原生栈；
// 设计画布内的受控 INPUT/TEXTAREA（题干、选项、分页标题等）与顶栏撤销/重做同源。
function onKeydown(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    !pageActive.value ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.altKey ||
    !(event.metaKey || event.ctrlKey) ||
    event.key.toLowerCase() !== "z" ||
    stage.value !== "design" ||
    !survey.value?.canWrite
  )
    return;
  const target = event.target as HTMLElement | null;
  if (target && typeof target.closest === "function") {
    if (
      target.isContentEditable ||
      target.closest('[contenteditable="true"], [contenteditable=""]') ||
      target.closest('.p-dialog, .mw-dialog, [role="dialog"], .survey-switcher, .switcher-panel') ||
      target.tagName === "SELECT"
    )
      return;
    if (
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA") &&
      !target.closest(".survey-canvas, .canvas-stub")
    )
      return;
  }
  if (event.isComposing || event.keyCode === 229 || !designCanEdit.value) return;
  event.preventDefault();
  if (event.shiftKey) void redo();
  else void undo();
}

const hasRevision = computed(() => !!survey.value?.currentRevisionId);
const currentRevisionNumber = computed(
  () =>
    survey.value?.revisions.find(
      (revision) => revision.id === survey.value?.currentRevisionId,
    )?.revision ?? null,
);
const currentRevision = computed(() => {
  const detail = survey.value;
  const revisionId = detail?.currentRevisionId;
  if (!detail || !revisionId) return null;
  return detail.revisions.find((revision) => revision.id === revisionId) ?? null;
});
const activeRevisionId = computed({
  get: () =>
    workspaceRevisionId.value &&
    survey.value?.revisions.some((rev) => rev.id === workspaceRevisionId.value)
      ? workspaceRevisionId.value
      : (survey.value?.currentRevisionId ?? ""),
  set: (next: string) => {
    workspaceRevisionId.value = next;
    updateWorkspaceQuery({ revisionId: next || undefined, run: undefined });
  },
});
const topbarRevisionOptions = computed(() =>
  (survey.value?.revisions ?? []).map((rev) => ({
    value: rev.id,
    label: t("surveys.revisionNumber", { n: rev.revision }),
    createdAt: rev.createdAt,
  })),
);
const activeRevisionTooltip = computed(() => {
  const rev = survey.value?.revisions.find((item) => item.id === activeRevisionId.value);
  if (!rev) return null;
  return `${t("surveys.publishedAt")} ${formatSurveyDateTime(rev.createdAt)}`;
});
const moreMenu = ref<InstanceType<typeof Menu> | null>(null);
const moreMenuItems = computed(() =>
  survey.value?.canDelete
    ? [{ label: t("surveys.deleteSurvey"), icon: Trash2, command: () => removeSurvey() }]
    : [],
);

// 「设计段有未发布修改」按内容指纹判定：发布版本带 contentFingerprint（剥掉
// researchDesign.pretest 的 canonical 摘要）时比对指纹——仅补试填记录不算改卷，
// 状态保持「与发布版本一致」；旧宿主缺席指纹时回退整卷 contentHash 对比。
const definitionDirty = ref(false);
// 回收中 / 暂停态默认以只读保护防误改；已有未发布草稿修改或手动点击「修订新版本」才进入编辑。
const designEditing = ref(false);
const designLocked = computed(() => {
  const current = survey.value;
  if (!current) return false;
  if (current.status === "closed") return true;
  if (current.status === "draft") return false;
  if (definitionDirty.value) return false;
  return !designEditing.value;
});
const designCanEdit = computed(() => Boolean(survey.value?.canWrite) && !designLocked.value);
let dirtyEpoch = 0;
async function refreshDirty() {
  const current = survey.value;
  const revision = currentRevision.value;
  if (!current || !revision) {
    definitionDirty.value = false;
    return;
  }
  const epoch = ++dirtyEpoch;
  try {
    const dirty = revision.contentFingerprint
      ? (await sha256Hex(canonicalContentJson(definition.value))) !==
        revision.contentFingerprint
      : (await sha256Hex(canonicalSurveyJson(definition.value))) !==
        revision.contentHash;
    if (epoch === dirtyEpoch) definitionDirty.value = dirty;
  } catch {
    if (epoch === dirtyEpoch) definitionDirty.value = false;
  }
}
watch(definition, refreshDirty, { immediate: true });
watch(currentRevision, refreshDirty);

const definitionIssues = computed(() => validateSurveyDefinition(definition.value));

function errorCodeOf(cause: unknown): string | undefined {
  return cause instanceof SurveysApiError ? cause.code : undefined;
}
function errorMessage(cause: unknown) {
  const code = errorCodeOf(cause);
  return t(
    code === "survey_version_conflict" || code === "version_conflict"
      ? "surveys.conflict"
      : code === "unbound_media"
        ? "surveys.unboundMedia"
        : "surveys.requestFailed",
  );
}

let generation = 0;
let wasDeactivated = false;
async function load() {
  const own = ++generation;
  wasDeactivated = false;
  forceLeave = false;
  discardReview();
  recentAiEdit.value = null;
  canUndoAiEdit.value = false;
  activeDataSource.value = { syntheticBatchId: null, syntheticBatchName: null };
  loading.value = true;
  error.value = "";
  try {
    const next = await surveysApi.get(surveyId.value);
    if (own !== generation) return;
    survey.value = next;
    draftVersion.value = next.draftVersion;
    history.reset({
      definition: next.definition,
      responseLimit: next.responseLimit,
    });
    dataBadgeCount.value = null;
    aiCreatedCard.value = takeAiCreatedSurveyHandoff(surveyId.value);
    autosave.settled();
    if (next.review) receiveReview(next.review);
  } catch (e) {
    if (own === generation) error.value = errorMessage(e);
  } finally {
    if (own === generation) {
      loading.value = false;
      if (wasDeactivated && pageActive.value) {
        wasDeactivated = false;
        void reconcileOnActivated();
      }
    }
  }
}

// KeepAlive 切回对账：失活期间服务端已落盘的 AI 修订在切回时自动同步进历史栈。
const canReconcileAutosave = () =>
  !autosave.hasUnsaved() && autosave.status.value !== "conflict";
async function reconcileOnActivated() {
  const targetId = surveyId.value;
  if (!targetId || loading.value || !survey.value || !canReconcileAutosave()) return;
  const own = generation;
  try {
    const remote = await surveysApi.get(targetId);
    if (!pageActive.value || own !== generation || surveyId.value !== targetId || !survey.value) return;
    if (!canReconcileAutosave()) return;
    if (remote.draftVersion > draftVersion.value) {
      if (
        canonicalSurveyJson(remote.definition) !== canonicalSurveyJson(definition.value) ||
        remote.responseLimit !== responseLimit.value
      ) {
        recentAiEdit.value = null;
        canUndoAiEdit.value = false;
        history.commit(
          { definition: remote.definition, responseLimit: remote.responseLimit },
          { source: "assistant" },
        );
      }
      survey.value = remote;
      draftVersion.value = remote.draftVersion;
      aiStaleDelivery.value = null;
      autosave.settled();
    }
    if (remote.review && remote.review.operationId !== reviewReport.value?.operationId) {
      receiveReview(remote.review);
    }
  } catch {
    // 后台静默对账失败不打断当前画布。
  }
}

// 数据段答卷列表加载后同步徽标口径（规格：数据徽标与数据段口径同步）：
// 徽标跟随「数据段当前加载版本」的答卷数；已回收数（completedCount，发放段
// 回收进度的口径）只认当前采集版本的加载结果，旧版本计数不回写。
const dataBadgeCount = ref<number | null>(null);
function onResponsesLoaded(info: { revisionId: string; count: number }) {
  const current = survey.value;
  if (!current) return;
  dataBadgeCount.value = info.count;
  if (info.revisionId !== current.currentRevisionId) return;
  if (current.completedCount === info.count) return;
  survey.value = { ...current, completedCount: info.count };
}

async function action(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await fn();
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}

// 发布：先 flush 未完成的自动保存；客户端校验不过不发请求（不弹无信息量的
// 通用错误），直接定位到第一条问题。确认走发布前检查视图（issue #224 M3）：
// 只陈述基本事实与提醒（待确认事项/试填/未采纳 review），不宣称「全部通过」，
// 结构校验仍是唯一阻断；失败保留对话框与错误反馈。
const publishOpen = ref(false);
const publishError = ref("");
const publishNextRevision = computed(
  () => (survey.value?.revisions[0]?.revision ?? 0) + 1,
);
const publishDesign = computed(() => definition.value.researchDesign ?? null);
// 「有研究设计」的发布侧判据：保存试填反馈会在无设计草稿上合成空基底，
// 只看 researchDesign 存在会把空设计当成「没有待确认事项」的绿色事实。
const publishDesignUsable = computed(() => {
  const design = definition.value.researchDesign;
  return !!design && !!design.researchQuestion.trim();
});
const pretestOpen = ref(false);
const pretestSaving = ref(false);
const pretestCreating = ref(false);
const pretestReviewing = ref(false);
const pretestInvitations = ref<PretestSummaryView[]>([]);
const pretestInvitationsLoading = ref(false);
const pretestInvitationsError = ref(false);
const pretestInvitationUrl = ref("");
const pretestCurrentFingerprint = ref("");
watch(definition, async (current, _previous, onCleanup) => {
  let cancelled = false;
  onCleanup(() => { cancelled = true; });
  pretestCurrentFingerprint.value = "";
  const fingerprint = await sha256Hex(canonicalContentJson(current));
  if (!cancelled) pretestCurrentFingerprint.value = fingerprint;
}, { immediate: true });
async function loadPretestInvitations() {
  const target = survey.value?.id;
  if (!target) return;
  pretestInvitationsLoading.value = true;
  pretestInvitationsError.value = false;
  try {
    const response = await surveysApi.listPretests(target);
    if (survey.value?.id === target) pretestInvitations.value = response.items ?? [];
  } catch {
    if (survey.value?.id === target) pretestInvitationsError.value = true;
  } finally {
    if (survey.value?.id === target) pretestInvitationsLoading.value = false;
  }
}
watch(pretestOpen, (open) => { if (open) void loadPretestInvitations(); });
watch(publishOpen, (open) => { if (open) void loadPretestInvitations(); });
watch(surveyId, () => {
  designEditing.value = false;
  pretestInvitationUrl.value = "";
  pretestInvitations.value = [];
});
async function createPretestInvitation() {
  const target = survey.value?.id;
  if (!target || !survey.value?.canWrite || pretestCreating.value) return;
  pretestCreating.value = true;
  try {
    if (!(await autosave.flush())) {
      notify.warn(t("surveys.assistant.saveFirst"));
      return;
    }
    if (survey.value?.id !== target) return;
    const result = await surveysApi.createPretest(target, draftVersion.value);
    if (survey.value?.id !== target) return;
    pretestInvitationUrl.value = `${window.location.origin}/s/pretest#${encodeURIComponent(result.token)}`;
    await loadPretestInvitations();
  } catch {
    notify.warn(t("surveys.pretestPanel.createFailed"));
  } finally {
    pretestCreating.value = false;
  }
}
async function reviewPretestFeedback() {
  if (pretestReviewing.value || !survey.value?.canWrite || (!host.copilot?.dockSkill && !host.copilot?.sendPrompt)) return;
  pretestReviewing.value = true;
  try {
    if (!(await autosave.flush())) {
      notify.warn(t("surveys.assistant.saveFirst"));
      return;
    }
    pretestOpen.value = false;
    if (host.copilot.dockSkill) {
      host.copilot.dockSkill("survey-pretest-review", {
        label: t("surveys.pretestPanel.reviewFeedback"),
        prompt: t("surveys.pretestPanel.reviewFeedbackPrompt"),
        replace: true,
      });
      return;
    }
    await host.copilot.sendPrompt!(t("surveys.pretestPanel.reviewFeedbackPrompt"), ["survey_read", "survey_review"], { skillId: "survey-pretest-review" });
  } catch {
    notify.warn(t("surveys.assistant.requestFailed"));
  } finally {
    pretestReviewing.value = false;
  }
}
function openPretestFromPublish() {
  publishOpen.value = false;
  pretestOpen.value = true;
}
const hasPretestSaveConflict = () => autosave.status.value === "conflict";
async function savePretest(payload: {
  participantCount: number;
  notes: string;
  revisionId?: string;
  itemFeedback: SurveyPretestItemFeedback[];
}) {
  if (!survey.value?.canWrite || pretestSaving.value) return;
  // 冲突是终态：不再提交任何变更，提示与全局冲突横幅一致，不给「已记录」假成功。
  if (hasPretestSaveConflict()) {
    notify.warn(t("surveys.conflict"));
    return;
  }
  pretestSaving.value = true;
  try {
    const surveyId = survey.value.id;
    const content = canonicalContentJson(definition.value);
    const contentFingerprint = await sha256Hex(content);
    if (survey.value?.id !== surveyId || !survey.value.canWrite || content !== canonicalContentJson(definition.value) || hasPretestSaveConflict()) {
      notify.warn(t("surveys.pretestPanel.contentChanged"));
      return;
    }
    const revisionId = currentRevision.value?.contentFingerprint === contentFingerprint
      ? currentRevision.value.id
      : undefined;
    commitDefinition(
      {
        ...definition.value,
        researchDesign: {
          // 草稿尚无研究设计时按 schema 基底补全，避免缺字段对象流入模板/发布。
          researchQuestion: "",
          population: "",
          recruitment: "",
          constructs: [],
          analysisPlan: "",
          assumptions: [],
          pendingDecisions: [],
          ...publishDesign.value,
          pretest: {
            ...payload,
            revisionId,
            contentFingerprint,
            recordedAt: new Date().toISOString(),
          },
        },
      },
      "pretest",
    );
    if (!(await autosave.flush())) {
      notify.warn(hasPretestSaveConflict() ? t("surveys.conflict") : t("surveys.pretestPanel.saveFailed"));
      return;
    }
    pretestOpen.value = false;
    notify.success(t("surveys.pretestPanel.saved"));
  } catch {
    notify.warn(t("surveys.pretestPanel.saveFailed"));
  } finally {
    pretestSaving.value = false;
  }
}
// 发布确认的聚合口径：按题反馈条数与四类分布，从已保存记录即时汇总。
const pretestAspectCounts = computed<Record<SurveyPretestItemFeedback["aspect"], number>>(() => {
  const counts = { comprehension: 0, recall: 0, judgment: 0, response: 0 };
  for (const item of publishDesign.value?.pretest?.itemFeedback ?? []) counts[item.aspect] += 1;
  return counts;
});
const pretestContentMatches = ref<boolean | null>(null);
watch(
  [definition, () => publishDesign.value?.pretest?.contentFingerprint],
  async ([current, fingerprint], _previous, onCleanup) => {
    let cancelled = false;
    onCleanup(() => { cancelled = true; });
    pretestContentMatches.value = null;
    if (!fingerprint) return;
    const matches = await sha256Hex(canonicalContentJson(current)) === fingerprint;
    if (!cancelled) pretestContentMatches.value = matches;
  },
  { immediate: true },
);
const pretestRevisionLine = computed(() => {
  // 人读版本序数（发布框同款口径）：从 revisions 列表把 id 换成第 n 版。
  const revisionId = publishDesign.value?.pretest?.revisionId;
  const ordinal = revisionId
    ? survey.value?.revisions.find((revision) => revision.id === revisionId)?.revision
    : undefined;
  if (pretestContentMatches.value === false) return t("surveys.publishCheck.pretestChanged");
  if (publishDesign.value?.pretest?.contentFingerprint && !ordinal)
    return t("surveys.publishCheck.pretestDraft");
  return ordinal
    ? t("surveys.publishCheck.pretestRevision", { n: ordinal })
    : t("surveys.publishCheck.pretestRevisionNone");
});
const publishPretestOk = computed(() => {
  if (pretestInvitationsLoading.value || pretestInvitationsError.value) return false;
  const current = pretestInvitations.value
    .filter((item) => item.contentFingerprint === pretestCurrentFingerprint.value)
    .reduce((sum, item) => sum + item.submissions.length, 0);
  if (current > 0) return true;
  return Boolean(publishDesign.value?.pretest) && pretestContentMatches.value !== false;
});
const publishPretestLine = computed(() => {
  if (pretestInvitationsLoading.value || (!pretestCurrentFingerprint.value && !pretestInvitationsError.value))
    return t("surveys.pretestPanel.loadingInvitations");
  if (pretestInvitationsError.value) return t("surveys.pretestPanel.invitationsFailed");
  const current = pretestInvitations.value.filter((item) => item.contentFingerprint === pretestCurrentFingerprint.value)
    .reduce((sum, item) => sum + item.submissions.length, 0);
  if (current) return t("surveys.publishCheck.pretestSubmissions", { n: current });
  const older = pretestInvitations.value.reduce((sum, item) => sum + item.submissions.length, 0);
  if (older) return t("surveys.publishCheck.pretestOlderSubmissions", { n: older });
  if (pretestContentMatches.value === false) return t("surveys.publishCheck.pretestChanged");
  return publishDesign.value?.pretest
    ? t("surveys.publishCheck.pretestDone", { n: publishDesign.value.pretest.participantCount })
    : t("surveys.publishCheck.noPretest");
});
const pendingReview = computed(() =>
  reviewReport.value && reviewPlan.value
    ? {
        summary: reviewReport.value.summary,
        findings: reviewReport.value.findings.length,
        stale: reviewStale.value,
      }
    : null,
);

// 「题目数」口径：只数真实题目（页序展开），说明块单独陈述，避免发布事实
// 与提纲「共 N 题」互相矛盾。AI 建卷提示卡用同一口径。
const answerableCount = computed(() => {
  let questions = 0;
  let statements = 0;
  for (const page of definition.value.pages)
    for (const id of page.questionIds) {
      const question = definition.value.questions.find((item) => item.id === id);
      if (!question) continue;
      if (question.type === "statement") statements += 1;
      else questions += 1;
    }
  return { questions, statements };
});
// en 的单复数分支（repo 门禁禁止消息里的裸 |），键在调用点按数选：
// 题目短语先拼好再入句，说明块单独一句。
const publishFactsLine = computed(() => {
  const pages = definition.value.pages.length;
  const questionPhrase =
    answerableCount.value.questions === 1
      ? t("surveys.publishCheck.factsQuestionOne")
      : t("surveys.publishCheck.factsQuestionMany", { n: answerableCount.value.questions });
  const line =
    pages === 1
      ? t("surveys.publishCheck.factsOne", { questions: questionPhrase })
      : t("surveys.publishCheck.factsMany", { questions: questionPhrase, pages });
  if (!answerableCount.value.statements) return line;
  return `${line} ${
    answerableCount.value.statements === 1
      ? t("surveys.publishCheck.factsStatementOne")
      : t("surveys.publishCheck.factsStatementMany", { n: answerableCount.value.statements })
  }`;
});

async function publish() {
  const target = survey.value;
  if (!target) return;
  if (definitionIssues.value.length) {
    // 非 design 段画布未挂载：先切回设计段等 canvas 就绪再定位第一条问题，
    // 保证用户看得见要修什么。
    stage.value = "design";
    await nextTick();
    canvasRef.value?.locateIssue(0);
    return;
  }
  if (!(await autosave.flush())) {
    notify.warn(t("surveys.assistant.saveFirst"));
    return;
  }
  publishError.value = "";
  publishOpen.value = true;
}

async function confirmPublish() {
  const target = survey.value;
  if (!target || busy.value) return;
  await action(async () => {
    // 对话框内可能刚记录了试填：确认发布前必须再落盘一次，保证版本与记录
    // 一起进历史，失败则留在确认视图给错误反馈。
    if (!(await autosave.flush())) {
      publishError.value = t("surveys.assistant.saveFirst");
      return;
    }
    survey.value = await surveysApi.publish(target.id);
    // 发布生成不可变版本，落收集段并恢复设计段默认只读保护。
    designEditing.value = false;
    publishOpen.value = false;
    stage.value = "data";
  });
  if (error.value) publishError.value = error.value;
}

async function setStatus(status: "published" | "paused") {
  await action(async () => {
    survey.value = await surveysApi.status(survey.value!.id, status);
  });
}

async function closeCollection() {
  await action(async () => {
    survey.value = await surveysApi.status(survey.value!.id, "closed");
  });
}

function closeSurvey() {
  confirm.require({
    header: t("surveys.close"),
    message: t("surveys.closeConfirm"),
    acceptLabel: t("surveys.close"),
    rejectLabel: t("surveys.cancel"),
    rejectProps: { severity: "secondary", text: true },
    acceptProps: { severity: "danger" },
    accept: () => void closeCollection(),
  });
}

function removeSurvey() {
  confirm.require({
    header: t("surveys.deleteSurvey"),
    message: t("surveys.deleteSurveyConfirm"),
    acceptLabel: t("surveys.deleteSurvey"),
    rejectLabel: t("surveys.cancel"),
    rejectProps: { severity: "secondary", text: true },
    acceptProps: { severity: "danger" },
    accept: () =>
      void action(async () => {
        await surveysApi.remove(survey.value!.id);
        // 问卷已删，本地未落盘修改随之而去，别再触发离开确认。
        forceLeave = true;
        host.navigate({ name: "surveys.list" });
      }),
  });
}

async function locateQuestion(id: string) {
  stage.value = "design";
  await nextTick();
  await canvasRef.value?.locateQuestion(id);
}

function severity(status: SurveyStatus) {
  return status === "published"
    ? "success"
    : status === "paused"
      ? "warn"
      : "secondary";
}

const savedAtText = computed(() => {
  const savedAt = autosave.savedAt.value;
  if (!savedAt) return "";
  return `${String(savedAt.getHours()).padStart(2, "0")}:${String(savedAt.getMinutes()).padStart(2, "0")}`;
});

let keydownAttached = false;
function attachKeydown() {
  if (keydownAttached) return;
  window.addEventListener("keydown", onKeydown);
  keydownAttached = true;
}
function detachKeydown() {
  if (!keydownAttached) return;
  window.removeEventListener("keydown", onKeydown);
  keydownAttached = false;
}

onMounted(() => {
  void load();
  attachKeydown();
  window.addEventListener("beforeunload", onBeforeUnload);
  window.addEventListener("pagehide", onPageHide);
});
onActivated(() => {
  pageActive.value = true;
  mountCopilotHandlers();
  attachKeydown();
  host.copilot?.setContextRefs(copilotContextRefs.value, copilotOwner);
  host.copilot?.setSurfacePresentation?.(copilotPresentation.value ?? undefined, copilotOwner);
  if (route.params.surveyId === boundSurveyId.value) {
    const nextStage = stageFromRoute();
    if (stage.value !== nextStage) stage.value = nextStage;
    workspaceRevisionId.value = typeof route.query.revisionId === "string" ? route.query.revisionId : "";
  }
  if (wasDeactivated && !loading.value) {
    wasDeactivated = false;
    void reconcileOnActivated();
  }
});
onDeactivated(() => {
  pageActive.value = false;
  wasDeactivated = true;
  detachKeydown();
  unregisterCopilotHandlers?.();
  unregisterCopilotHandlers = undefined;
  void autosave.flush();
  host.copilot?.releasePageState(copilotOwner);
});
onBeforeUnmount(() => {
  pageActive.value = false;
  detachKeydown();
  window.removeEventListener("beforeunload", onBeforeUnload);
  window.removeEventListener("pagehide", onPageHide);
  unregisterCopilotHandlers?.();
  unregisterCopilotHandlers = undefined;
  host.copilot?.releasePageState(copilotOwner);
});
// pagehide 覆盖 beforeunload 管不到的卸载路径（bfcache、移动端切走）：
// keepalive 发出即返回，不等响应。
function onPageHide() {
  autosave.flushBeacon();
}
watch(
  () => route.params.surveyId,
  async (nextParam) => {
    await nextTick();
    if (!pageActive.value || host.workbenchShell) return;
    const nextId = typeof nextParam === "string" ? nextParam : "";
    if (!nextId || nextId === boundSurveyId.value) return;
    boundSurveyId.value = nextId;
    pretestInvitationUrl.value = "";
    pretestInvitations.value = [];
    mobileNavigationOpen.value = false;
    stage.value = stageFromRoute();
    workspaceRevisionId.value = typeof route.query.revisionId === "string" ? route.query.revisionId : "";
    selectedQuestionId.value = "";
    void load();
  },
);

let countRefreshSeq = 0;
async function refreshSurveyCounts() {
  if (!survey.value || busy.value) return;
  const seq = ++countRefreshSeq;
  try {
    const fresh = await surveysApi.get(survey.value.id);
    if (seq !== countRefreshSeq || busy.value || !survey.value || fresh.id !== survey.value.id) return;
    survey.value = {
      ...fresh,
      definition: history.current.value.definition,
      responseLimit: history.current.value.responseLimit,
    };
  } catch {
    // 静默刷新计数失败不打断界面
  }
}

function onUpdateResearchDesign(nextDesign: NonNullable<SurveyDetail["definition"]["researchDesign"]>) {
  commitDefinition(
    { ...definition.value, researchDesign: nextDesign },
    "research-design",
  );
}

function onAnalyzeVariable(variableId: string) {
  focusVariableId.value = variableId;
  stage.value = "analysis";
}

function onAnalyzeIntent(intent: SurveysAnalysisFocusIntent) {
  focusIntent.value = intent;
  stage.value = "analysis";
}

watch(stage, (value, previous) => {
  if (value !== "data" && value !== "analysis") dataBadgeCount.value = null;
  if (value === previous) return;
  stageNavigation.value = null;
  void nextTick(() => {
    const raw = stageBodyRef.value;
    const el = raw instanceof HTMLElement ? raw : raw?.$el;
    if (el instanceof HTMLElement) el.scrollTop = 0;
  });
  if (value === "data") void refreshSurveyCounts();
  updateWorkspaceQuery({
    stage: value === "design" ? undefined : value,
    run: value === "analysis" ? route.query.run as string | undefined : undefined,
    revisionId: value === "data" || value === "analysis" ? workspaceRevisionId.value || undefined : undefined,
  });
});
watch(
  () => [route.query.stage, route.query.run, route.query.revisionId],
  async () => {
    await nextTick();
    if (!pageActive.value || route.params.surveyId !== boundSurveyId.value) return;
    const next = stageFromRoute();
    if (stage.value !== next) stage.value = next;
    workspaceRevisionId.value = typeof route.query.revisionId === "string" ? route.query.revisionId : "";
  },
);

const proposeBarActive = computed(() =>
  Boolean(
    aiStaleDelivery.value ||
    (reviewReport.value && reviewReport.value.findings.length > 0) ||
    recentAiEdit.value,
  ),
);

// ── 离开保护：有未落盘内容先落盘后放行；落不了盘（失败/冲突）才拦 ────────
let forceLeave = false;
async function guardNavigation(to: RouteLocationNormalized) {
  if (!pageActive.value) return true;
  if (forceLeave || (!autosave.hasUnsaved() && autosave.status.value !== "saving")) return true;
  const flushed = await autosave.flush();
  if (flushed) return true;
  confirm.require({
    header: t("surveys.leaveHeader"),
    message: t("surveys.leaveMessage"),
    accept: () => {
      forceLeave = true;
      void router.push(to);
    },
  });
  return false;
}
onBeforeRouteLeave(guardNavigation);
onBeforeRouteUpdate((to, from) =>
  !pageActive.value || to.params.surveyId === from.params.surveyId ? true : guardNavigation(to),
);
function onBeforeUnload(event: BeforeUnloadEvent) {
  if (!autosave.hasUnsaved() && autosave.status.value !== "saving") return;
  event.preventDefault();
  event.returnValue = "";
}
</script>
<template>
  <div class="survey-workbench" @keydown="onKeydown">
    <SurveyWorkbenchShell :tabs="leftTabs">
      <template #left="{ activeTab }">
        <Button v-if="!host.workbenchShell" class="mobile-survey-toggle" :label="t('surveys.leftPanel')" :icon="mobileNavigationOpen ? ChevronUp : MenuIcon" :aria-expanded="mobileNavigationOpen" text severity="secondary" @click="mobileNavigationOpen = !mobileNavigationOpen" />
        <div v-scroll-fade class="survey-left-content" :class="{ 'is-open': !!host.workbenchShell || mobileNavigationOpen, 'is-standalone': !host.workbenchShell }">
        <SurveyStageNavigation
          v-if="activeTab === 'toc' && stageNavigation && stage === 'analysis'"
          :model="stageNavigation"
          @select="dataAnalysisRef?.selectStageNavigation($event)"
        />
        <SurveyOutlinePanel
          v-if="activeTab === 'outline' && survey && stage === 'design'"
          :definition="definition"
          :selected-id="selectedQuestionId"
          @select="locateQuestion"
          @cover="canvasRef?.locateCover()"
        />
        <SurveyResearchDesignSummary
          v-if="activeTab === 'design' && survey && stage === 'design'"
          layout="sidebar"
          :design="publishDesign"
          :definition="definition"
          :editable="designCanEdit"
          @update-design="onUpdateResearchDesign"
        />
        </div>
      </template>
      <template #center>
        <main class="survey-stage">
          <header class="stage-topbar">
            <div class="topbar-title">
              <!-- 跨卷切换：返回箭头 + 自适应标题，剩余空间全给标题；版本/状态紧随其后零空白。 -->
              <SurveySwitcher v-if="survey" :current-id="surveyId" :current-title="definition.title || survey.title" />
              <h1 v-else>{{ definition.title || t("surveys.heading") }}</h1>
              <template v-if="survey && survey.revisions.length">
                <div
                  v-if="survey.revisions.length > 1"
                  class="topbar-version-select mw-size-sm"
                  v-tooltip.bottom="stage === 'design' ? t('surveys.revisionHint') : activeRevisionTooltip"
                >
                  <Select
                    v-model="activeRevisionId"
                    :options="topbarRevisionOptions"
                    option-label="label"
                    option-value="value"
                    :disabled="stage === 'design' || busy"
                    :aria-label="t('surveys.dataVersion')"
                  />
                </div>
                <span
                  v-else
                  class="topbar-version"
                  v-tooltip.bottom="activeRevisionTooltip"
                >
                  {{ t("surveys.revisionNumber", { n: survey.revisions[0]!.revision }) }}
                </span>
              </template>
              <Tag
                v-if="survey"
                class="topbar-status"
                :value="t(`surveys.status.${survey.status}`)"
                :severity="severity(survey.status)"
                v-tooltip.bottom="
                  survey.status === 'closed'
                    ? t('surveys.closedHint')
                    : survey.status === 'paused'
                      ? t('surveys.shareInactiveWarning')
                      : null
                "
              />
              <div v-if="survey && survey.canDelete" class="topbar-more mw-size-sm">
                <Button
                  severity="secondary"
                  variant="text"
                  :icon="MoreHorizontal"
                  :aria-label="t('surveys.moreActions')"
                  v-tooltip.bottom="t('surveys.moreActions')"
                  :disabled="busy"
                  @click="moreMenu?.toggle($event)"
                />
                <Menu ref="moreMenu" :model="moreMenuItems" popup />
              </div>
            </div>
            <div class="topbar-right">
              <SurveyLifecycleTrack
                v-if="survey"
                :stage="stage"
                :has-revision="hasRevision"
                :status="survey.status"
                :completed-count="dataBadgeCount ?? survey.completedCount"
                :dirty="definitionDirty"
                @change="stage = $event as Stage"
              />
            </div>
          </header>
          <div v-if="survey && stage === 'design' && !proposeBarActive" class="design-toolbar mw-toolbar mw-size-sm">
            <div class="design-toolbar__meta">
              <span
                v-if="designLocked"
                class="draft-state tw:text-muted tw:text-xs"
              >{{ survey.status === 'closed' ? t('surveys.designClosedReadOnly') : t('surveys.designLockedHint') }}</span>
              <template v-else>
                <span
                  class="draft-state tw:text-muted tw:text-xs"
                  v-tooltip.bottom="t('surveys.revisionHint')"
                >{{ t(!hasRevision ? 'surveys.draftUnpublished' : definitionDirty ? 'surveys.draftUnpublishedChanges' : 'surveys.draftMatchesPublished') }}</span>
                <div
                  v-if="survey.canWrite"
                  class="save-state"
                  :data-status="autosave.status.value"
                  aria-live="polite"
                >
                  <span
                    v-if="
                      autosave.status.value === 'saving' ||
                      autosave.status.value === 'pending'
                    "
                    class="save-state__text"
                    >{{ t("surveys.saving") }}</span
                  >
                  <span
                    v-else-if="autosave.status.value === 'saved' && savedAtText"
                    class="save-state__text"
                    >{{ t("surveys.savedAt", { time: savedAtText }) }}</span
                  >
                  <Button
                    v-else-if="autosave.status.value === 'error'"
                    severity="danger"
                    variant="text"
                    :aria-label="t('surveys.saveRetry')"
                    @click="autosave.retry()"
                    >{{ t("surveys.saveRetry") }}</Button
                  >
                </div>
              </template>
            </div>
            <div class="topbar-actions">
              <template v-if="designLocked">
                <Button
                  severity="secondary"
                  variant="text"
                  :aria-label="t('surveys.preview')"
                  v-tooltip.bottom="t('surveys.preview')"
                  @click="previewOpen = true"
                >
                  <template #icon><Eye :size="16" /></template>
                </Button>
                <Button
                  v-if="survey.canWrite && survey.status !== 'closed'"
                  :label="t('surveys.editNewVersion')"
                  :icon="Pencil"
                  severity="secondary"
                  variant="outlined"
                  :disabled="busy"
                  @click="designEditing = true"
                />
              </template>
              <template v-else>
                <!-- tooltip 挂外层 span：禁用按钮吃不掉指针事件，历史说明在禁用态也能看到。 -->
                <span class="history-action" v-tooltip.bottom="t('surveys.undoHint')">
                  <Button
                    class="history-action__btn"
                    severity="secondary"
                    variant="text"
                    :aria-label="t('surveys.undo')"
                    :disabled="!canUndo"
                    @click="undo"
                  >
                    <template #icon><Undo2 :size="15" /></template>
                  </Button>
                </span>
                <span class="history-action" v-tooltip.bottom="t('surveys.redoHint')">
                  <Button
                    class="history-action__btn"
                    severity="secondary"
                    variant="text"
                    :aria-label="t('surveys.redo')"
                    :disabled="!canRedo"
                    @click="redo"
                  >
                    <template #icon><Redo2 :size="15" /></template>
                  </Button>
                </span>
                <Button
                  severity="secondary"
                  variant="text"
                  :aria-label="t('surveys.preview')"
                  v-tooltip.bottom="t('surveys.preview')"
                  @click="previewOpen = true"
                >
                  <template #icon><Eye :size="16" /></template>
                </Button>
                <Button
                  v-if="survey.canWrite"
                  severity="secondary"
                  variant="text"
                  :label="t('surveys.pretestPanel.open')"
                  v-tooltip.bottom="t('surveys.pretestPanel.open')"
                  @click="pretestOpen = true"
                />
                <Button
                  v-if="designEditing && !definitionDirty"
                  severity="secondary"
                  variant="text"
                  :label="t('surveys.exitRevisionEdit')"
                  @click="designEditing = false"
                />
                <Button
                  :label="t('surveys.publish')"
                  :icon="Send"
                  :loading="busy"
                  :disabled="!survey.canWrite || survey.status === 'closed'"
                  v-tooltip.bottom="
                    definitionIssues.length
                      ? t('surveys.definitionInvalid', { n: definitionIssues.length })
                      : null
                  "
                  @click="publish"
                />
              </template>
            </div>
          </div>
          <!-- 统一单横幅槽：冲突/错误优先于 AI 建卷提示，避免同屏多横幅堆叠。 -->
          <Message
            v-if="autosave.status.value === 'conflict'"
            severity="error"
            :closable="false"
            >{{ t("surveys.conflictBanner")
            }}<Button :label="t('surveys.reload')" text @click="load"
          /></Message>
          <Message v-else-if="error" severity="error" :closable="false"
            >{{ error }}<Button :label="t('surveys.reload')" text @click="load"
          /></Message>
          <Message
            v-else-if="aiCreatedCard"
            severity="info"
            :closable="true"
            @close="aiCreatedCard = null"
          >
            {{
              t("surveys.copilot.aiCreated", {
                title: aiCreatedCard.title,
                pages: definition.pages.length,
                questions: answerableCount.questions,
              })
            }}{{ aiCreatedCard.issues?.length
              ? " " +
                t("surveys.copilot.aiCreatedIssues", {
                  n: aiCreatedCard.issues.length,
                })
              : ""
            }}</Message
          >
          <AsyncSlot
            ref="stageBodyRef"
            v-scroll-fade
            class="stage-body"
            :status="
              loading ? 'loading' : error && !survey ? 'error' : 'ready'
            "
            skeleton="list"
            error-title="surveys.requestFailed"
            @retry="load"
          >
            <template v-if="survey">
              <SurveyProposeBar
                v-if="stage === 'design'"
                class="design-propose-bar"
                :definition="definition"
                :can-write="survey.canWrite"
                :review-report="reviewReport"
                :review-stale="reviewStale"
                :review-busy="reviewBusy"
                :review-applying="reviewApplying"
                :can-preview-batch="canPreviewBatch"
                :recent-ai-edit="recentAiEdit"
                :stale-ai-edit="
                  aiStaleDelivery
                    ? { summary: aiStaleDelivery.summary, count: aiStaleDelivery.appliedOps.length }
                    : null
                "
                :can-undo-edit="canUndoAiEdit && canUndo"
                @locate="locateProposeTarget"
                @preview-batch="openBatchPreview"
                @dismiss-all="discardAllReview"
                @recheck="askResearch"
                @undo-edit="undo"
                @dismiss-edit="dismissAiEdit"
                @apply-stale-edit="confirmStaleDelivery"
                @dismiss-stale-edit="aiStaleDelivery = null"
              >
                <template #trailing>
                  <template v-if="designLocked">
                    <Button
                      severity="secondary"
                      variant="text"
                      :aria-label="t('surveys.preview')"
                      v-tooltip.bottom="t('surveys.preview')"
                      @click="previewOpen = true"
                    >
                      <template #icon><Eye :size="16" /></template>
                    </Button>
                    <Button
                      v-if="survey.canWrite && survey.status !== 'closed'"
                      :label="t('surveys.editNewVersion')"
                      :icon="Pencil"
                      severity="secondary"
                      variant="outlined"
                      :disabled="busy"
                      @click="designEditing = true"
                    />
                  </template>
                  <template v-else>
                    <span class="history-action" v-tooltip.bottom="t('surveys.undoHint')">
                      <Button
                        class="history-action__btn"
                        severity="secondary"
                        variant="text"
                        :aria-label="t('surveys.undo')"
                        :disabled="!canUndo"
                        @click="undo"
                      >
                        <template #icon><Undo2 :size="15" /></template>
                      </Button>
                    </span>
                    <span class="history-action" v-tooltip.bottom="t('surveys.redoHint')">
                      <Button
                        class="history-action__btn"
                        severity="secondary"
                        variant="text"
                        :aria-label="t('surveys.redo')"
                        :disabled="!canRedo"
                        @click="redo"
                      >
                        <template #icon><Redo2 :size="15" /></template>
                      </Button>
                    </span>
                    <Button
                      severity="secondary"
                      variant="text"
                      :aria-label="t('surveys.preview')"
                      v-tooltip.bottom="t('surveys.preview')"
                      @click="previewOpen = true"
                    >
                      <template #icon><Eye :size="16" /></template>
                    </Button>
                    <Button
                      :label="t('surveys.publish')"
                      :icon="Send"
                      :loading="busy"
                      :disabled="!survey.canWrite || survey.status === 'closed'"
                      v-tooltip.bottom="
                        definitionIssues.length
                          ? t('surveys.definitionInvalid', { n: definitionIssues.length })
                          : null
                      "
                      @click="publish"
                    />
                  </template>
                </template>
              </SurveyProposeBar>
              <SurveyDesignCanvas
                v-if="stage === 'design'"
                ref="canvasRef"
                :model-value="definition"
                :disabled="!designCanEdit"
                :active-question-id="selectedQuestionId"
                :survey-id="surveyId"
                :review-question-ids="reviewQuestionIds"
                :edited-question-ids="recentAiEdit?.questionIds"
                @select="selectedQuestionId = $event"
                @change="(next, label) => commitDefinition(next, label)"
              >
                <template #cover-review>
                  <SurveyInlineReview v-if="reviewReport" :definition="definition" :report="reviewReport"
                    :stale="reviewStale" :applying="reviewApplying" :disabled="!survey.canWrite"
                    @apply="applyFinding" @dismiss="discardFinding" />
                </template>
                <template #question-review="{ questionId }">
                  <SurveyInlineReview v-if="reviewReport" :question-id="questionId" :definition="definition"
                    :report="reviewReport" :stale="reviewStale" :applying="reviewApplying" :disabled="!survey.canWrite"
                    @apply="applyFinding" @dismiss="discardFinding" />
                  <SurveyInlineReview v-for="addition in reviewAdditions.filter((item) => item.beforeQuestionId === questionId)"
                    :key="addition.questionId" :question-id="addition.questionId" :definition="definition"
                    :report="reviewReport!" :stale="reviewStale" :applying="reviewApplying" :disabled="!survey.canWrite"
                    @apply="applyFinding" @dismiss="discardFinding" />
                </template>
                <template #insert-review="{ pageId, afterId }">
                  <SurveyInlineReview v-for="addition in reviewAdditions.filter((item) => item.pageId === pageId && item.afterId === afterId && !item.beforeQuestionId)"
                    :key="addition.questionId" :question-id="addition.questionId" :definition="definition"
                    :report="reviewReport!" :stale="reviewStale" :applying="reviewApplying" :disabled="!survey.canWrite"
                    @apply="applyFinding" @dismiss="discardFinding" />
                </template>
              </SurveyDesignCanvas>
              <div v-if="stage === 'data'" class="collect-stage">
                <SurveyDistributePanel
                  :slug="survey.slug"
                  :status="survey.status"
                  :completed-count="survey.completedCount"
                  :started-count="survey.startedCount"
                  :response-limit="responseLimit"
                  :can-write="survey.canWrite"
                  :busy="busy"
                  :health="collectHealth"
                  @update:response-limit="updateResponseLimit($event)"
                  @change="setStatus($event)"
                  @close="closeSurvey"
                />
                <SurveyDataAnalysis
                  ref="dataAnalysisRef"
                  :key="survey.id"
                  :survey="survey"
                  mode="data"
                  :revision-id="workspaceRevisionId"
                  :focus-variable-id="focusVariableId"
                  :focus-intent="focusIntent"
                  @refresh="refreshSurveyCounts"
                  @health-change="collectHealth = $event"
                  @responses-loaded="onResponsesLoaded"
                  @revision-change="workspaceRevisionId = $event; updateWorkspaceQuery({ revisionId: $event || undefined, run: undefined })"
                  @navigation-change="stageNavigation = $event"
                  @run-change="updateWorkspaceQuery({ stage: 'analysis', run: $event || undefined })"
                  @analyze-variable="onAnalyzeVariable"
                  @analyze-intent="onAnalyzeIntent"
                  @open-analysis="stage = 'analysis'"
                  @consume-focus-variable="focusVariableId = ''"
                  @consume-focus-intent="focusIntent = null"
                  @source-change="activeDataSource = { syntheticBatchId: $event.syntheticBatchId, syntheticBatchName: $event.syntheticBatchName }"
                />
              </div>
              <SurveyDataAnalysis
                v-else-if="stage === 'analysis'"
                ref="dataAnalysisRef"
                :key="survey.id"
                :survey="survey"
                mode="analysis"
                :revision-id="workspaceRevisionId"
                :focus-variable-id="focusVariableId"
                :focus-intent="focusIntent"
                @refresh="refreshSurveyCounts"
                @responses-loaded="onResponsesLoaded"
                @revision-change="workspaceRevisionId = $event; updateWorkspaceQuery({ revisionId: $event || undefined, run: undefined })"
                @navigation-change="stageNavigation = $event"
                @run-change="updateWorkspaceQuery({ stage: 'analysis', run: $event || undefined })"
                @analyze-variable="onAnalyzeVariable"
                @analyze-intent="onAnalyzeIntent"
                @consume-focus-variable="focusVariableId = ''"
                @consume-focus-intent="focusIntent = null"
                @source-change="activeDataSource = { syntheticBatchId: $event.syntheticBatchId, syntheticBatchName: $event.syntheticBatchName }"
              />
            </template>
          </AsyncSlot>
        </main>
      </template>
    </SurveyWorkbenchShell>
    <SurveyPreviewOverlay
      v-if="survey"
      :definition="definition"
      :visible="previewOpen"
      :survey-id="surveyId"
      @update:visible="previewOpen = $event"
    />
    <SurveyPretestPanel
      v-if="survey"
      :visible="pretestOpen"
      :definition="definition"
      :pretest="publishDesign?.pretest ?? null"
      :revision-id="survey.currentRevisionId ?? ''"
      :revision-number="currentRevisionNumber"
      :busy="busy || pretestSaving || pretestCreating || pretestReviewing"
      :invitation-url="pretestInvitationUrl"
      :invitations="pretestInvitations"
      :invitations-loading="pretestInvitationsLoading"
      :invitations-error="pretestInvitationsError"
      :current-fingerprint="pretestCurrentFingerprint"
      :can-review-feedback="!!survey.canWrite && !!(host.copilot?.dockSkill || host.copilot?.sendPrompt) && pretestInvitations.some((invitation) => invitation.submissions.some((submission) => submission.feedback.length > 0))"
      @create-invitation="createPretestInvitation"
      @retry-invitations="loadPretestInvitations"
      @review-feedback="reviewPretestFeedback"
      @save="savePretest"
      @update:visible="pretestOpen = $event"
    />
    <!-- 发布前确认（issue #224 M3）：结构校验在打开前已完成并通过，这里只
         陈述事实与提醒，区分「建议确认」与「结构阻断」，不虚构全部通过。 -->
    <Dialog :visible="!!batchPreview" modal :header="t('surveys.assistant.batchTitle')"
      :style="{ width: 'min(42rem, calc(100vw - 2rem))' }"
      @update:visible="(visible: boolean) => { if (!visible && !reviewApplying) batchPreview = null; }">
      <div v-if="batchPreview" class="batch-review">
        <p>{{ t("surveys.assistant.batchHint") }}</p>
        <div v-for="row in batchPreview.rows" :key="row.key" class="batch-review__row">
          <strong>{{ row.location ?? row.field }}</strong>
          <p><span>{{ t("surveys.inlineReview.before") }}</span> {{ row.before }}</p>
          <p><span>{{ t("surveys.inlineReview.after") }}</span> {{ row.after }}</p>
        </div>
        <Message v-if="!batchConfirming && (reviewStale || reviewReport?.operationId !== batchPreview.operationId || draftVersion !== batchPreview.version)"
          severity="warn" :closable="false">{{ t("surveys.assistant.stale") }}</Message>
      </div>
      <template #footer>
        <Button :label="t('surveys.cancel')" severity="secondary" text :disabled="reviewApplying" @click="batchPreview = null" />
        <Button :label="t('surveys.assistant.batchApply')" :loading="reviewApplying"
          :disabled="reviewStale || reviewReport?.operationId !== batchPreview?.operationId || draftVersion !== batchPreview?.version"
          @click="confirmBatchPreview" />
      </template>
    </Dialog>
    <Dialog
      v-model:visible="publishOpen"
      modal
      :header="t('surveys.publish')"
      class="survey-dialog publish-dialog"
    >
      <div class="publish-check">
        <p class="publish-intro">
          {{ t("surveys.publishConfirm", { n: publishNextRevision }) }}
        </p>
        <p class="publish-facts">{{ publishFactsLine }}</p>
        <div class="publish-reminders" role="list">
          <p class="publish-reminders-title">{{ t("surveys.publishCheck.remindersTitle") }}</p>
          <div v-if="!publishDesignUsable" role="listitem" class="publish-reminder">
            <TriangleAlert aria-hidden="true" />
            <span>{{ t("surveys.publishCheck.noDesign") }}</span>
          </div>
          <template v-else>
            <div v-if="publishDesign?.pendingDecisions.length" role="listitem" class="publish-reminder">
              <TriangleAlert aria-hidden="true" />
              <span>
                {{ t("surveys.publishCheck.pendingDecisions", { n: publishDesign.pendingDecisions.length }) }}
                <span class="publish-reminder-detail">
                  <span v-for="note in publishDesign.pendingDecisions" :key="note" class="publish-decision">{{ note }}</span>
                </span>
              </span>
            </div>
            <div v-else role="listitem" class="publish-reminder is-ok">
              <Check aria-hidden="true" />
              <span>{{ t("surveys.publishCheck.noPending") }}</span>
            </div>
          </template>
          <div role="listitem" class="publish-reminder" :class="{ 'is-ok': publishPretestOk }">
            <Check v-if="publishPretestOk" aria-hidden="true" />
            <TriangleAlert v-else aria-hidden="true" />
            <span>
              {{ publishPretestLine }}
            </span>
          </div>
          <div v-if="pendingReview" role="listitem" class="publish-reminder" :class="{ 'is-stale': pendingReview.stale }">
            <TriangleAlert aria-hidden="true" />
            <span>
              {{ pendingReview.stale
                ? t("surveys.publishCheck.staleReview", { n: pendingReview.findings })
                : t("surveys.publishCheck.pendingReview", { n: pendingReview.findings }) }}
              <span class="publish-reminder-detail">{{ pendingReview.summary }}</span>
            </span>
          </div>
        </div>
        <!-- 试填聚合摘要（issue #224 阶段4）：记录入口在工作台顶栏，这里只陈述
             已保存的事实（作者自报口径），需要补充时跳转面板。 -->
        <details v-if="survey?.canWrite" class="publish-pretest">
          <summary>{{ t("surveys.assistant.trialTitle") }}</summary>
          <template v-if="publishDesign?.pretest">
            <p class="publish-pretest-hint">{{ t("surveys.publishCheck.pretestDone", { n: publishDesign.pretest.participantCount }) }}</p>
            <p class="publish-pretest-hint">{{ t("surveys.publishCheck.pretestFeedback", { n: publishDesign.pretest.itemFeedback?.length ?? 0 }) }}</p>
            <p class="publish-pretest-hint">{{ t("surveys.publishCheck.pretestAspects", pretestAspectCounts) }}</p>
            <p class="publish-pretest-hint">{{ pretestRevisionLine }}</p>
            <p class="publish-pretest-hint">{{ t("surveys.assistant.trialRecorded") }}</p>
          </template>
          <template v-else>
            <p class="publish-pretest-hint">{{ publishPretestLine }}</p>
            <p class="publish-pretest-hint">{{ t("surveys.publishCheck.pretestHint") }}</p>
          </template>
          <Button :label="t('surveys.pretestPanel.open')" severity="secondary" @click="openPretestFromPublish" />
        </details>
        <p class="publish-disclaimer">{{ t("surveys.publishCheck.disclaimer") }}</p>
        <Message v-if="publishError" severity="error" :closable="false">
          {{ publishError }}
        </Message>
      </div>
      <template #footer>
        <Button
          :label="t('surveys.cancel')"
          text
          severity="secondary"
          :disabled="busy"
          @click="publishOpen = false"
        />
        <Button
          :label="t('surveys.publish')"
          :icon="Send"
          :loading="busy"
          @click="confirmPublish"
        />
      </template>
    </Dialog>
  </div>
</template>
<style scoped>
.survey-left-content { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.mobile-survey-toggle { display: none; }
@media (max-width: 767.98px) {
  .mobile-survey-toggle { display: flex; width: 100%; justify-content: space-between; }
  .survey-left-content { display: none; }
  .survey-left-content.is-standalone { max-height: 45vh; overflow-y: auto; }
  .survey-left-content.is-open { display: block; }
}

.survey-workbench {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.survey-stage {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.stage-topbar {
  flex: 0 0 auto;
  height: var(--mw-subbar-height, 47px);
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 14px;
  border-bottom: 1px solid var(--color-border-subtle);
  background: var(--color-surface-base);
}
.topbar-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 0;
}
.topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  min-width: 0;
}
.design-toolbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
  min-height: 40px;
  padding: 5px 14px;
  border-bottom: 1px solid var(--color-border-subtle);
  background: var(--color-surface-base);
}
.design-toolbar__meta {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.draft-state { white-space: nowrap; }
.topbar-title h1 {
  margin: 0;
  font-size: var(--font-size-title-sm, 14px);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.topbar-version {
  flex: none;
  padding: 2px 7px;
  border-radius: var(--radius-sm);
  background: var(--color-bg-soft);
  color: var(--color-text-secondary);
  font-size: var(--font-size-caption);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.topbar-version-select,
.topbar-status,
.topbar-more {
  flex: none;
}
.topbar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.collect-stage {
  display: grid;
  gap: 14px;
  padding-bottom: 36px;
}
.history-action {
  display: inline-flex;
}
.design-propose-bar {
  border-radius: var(--radius-float);
}
/* 禁用按钮吞指针事件会让 tooltip 失效：跳过按钮，让外层 span 收到 hover。 */
.history-action__btn:disabled {
  pointer-events: none;
}
.save-state {
  display: inline-flex;
  align-items: center;
  min-width: 7.5rem;
}
.save-state__text {
  font-size: 12px;
  color: var(--color-text-tertiary);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.stage-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: var(--layout-card-padding-lg);
  display: flex;
  flex-direction: column;
  gap: var(--layout-card-padding-lg);
}
@media (max-width: 767.98px) {
  .stage-topbar {
    height: auto;
    min-height: var(--mw-subbar-height, 47px);
    flex-wrap: wrap;
    gap: 8px;
    padding: 8px;
  }
  .topbar-right {
    width: 100%;
    justify-content: space-between;
  }
  .design-toolbar {
    padding: 6px 8px;
  }
  .topbar-actions {
    width: 100%;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 4px;
  }
  .topbar-actions > * { flex-shrink: 0; }
  .stage-body {
    padding: var(--layout-card-padding);
  }
}
.publish-check {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}
.publish-intro,
.publish-facts {
  margin: 0;
  color: var(--color-text-primary);
}
.publish-facts {
  font-size: 0.9rem;
  color: var(--color-text-secondary);
}
.publish-reminders {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-card);
  padding: 0.75rem 0.9rem;
}
.publish-reminders-title {
  margin: 0;
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--color-text-tertiary);
}
.publish-reminder {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  font-size: 0.85rem;
  color: var(--color-text-primary);
}
.publish-reminder > svg {
  color: var(--color-text-tertiary);
  flex-shrink: 0;
}
.publish-reminder.is-ok > svg {
  color: var(--success-text);
}
.publish-decision {
  display: block;
}
.publish-reminder-detail {
  display: block;
  margin-top: 0.15rem;
  font-size: 0.8rem;
  color: var(--color-text-tertiary);
  overflow-wrap: anywhere;
}
.publish-disclaimer {
  margin: 0;
  font-size: 0.78rem;
  color: var(--color-text-tertiary);
}
.publish-pretest {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  border-top: 1px solid var(--color-border-subtle);
  padding-top: 0.6rem;
}
.publish-pretest summary {
  cursor: pointer;
  font-weight: 600;
  font-size: 0.85rem;
}
.batch-review { display: grid; gap: 1rem; }
.batch-review > p { margin: 0; color: var(--color-text-secondary); }
.batch-review__row { border-top: 1px solid var(--color-border-subtle); padding-top: 1rem; }
.batch-review__row p { margin: 0.5rem 0 0; overflow-wrap: anywhere; }
.batch-review__row p span { display: block; color: var(--color-text-secondary); font-size: 0.8rem; }
.publish-pretest-hint {
  margin: 0;
  font-size: 0.8rem;
  color: var(--color-text-tertiary);
  line-height: 1.6;
}
</style>
