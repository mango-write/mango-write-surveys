<script setup lang="ts">
import {
  computed,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref,
  watch,
} from "vue";
import { useI18n } from "vue-i18n";
import {
  BookOpen,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Printer,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
} from "lucide-vue-next";
import { useConfirm } from "@mango-write/ui-vue/lib/confirm";
import Button from "@mango-write/ui-vue/components/Button";
import Dialog from "@mango-write/ui-vue/components/Dialog";
import Select from "@mango-write/ui-vue/components/Select";
import SelectButton from "@mango-write/ui-vue/components/SelectButton";
import Menu from "@mango-write/ui-vue/components/Menu";
import Message from "@mango-write/ui-vue/components/Message";
import ProgressBar from "@mango-write/ui-vue/components/ProgressBar";
import Tag from "@mango-write/ui-vue/components/Tag";
import { AsyncSlot } from "@mango-write/ui-vue";
import type { AiFillBatchSummary, SurveyDefinition, SurveyDetail } from "../../contracts/index.js";
import { useSurveysApi } from "../api.js";
import { useSurveysHost } from "../host.js";
import { useSurveysNotify } from "../notify.js";
import type { SurveyDataset, SurveySampleExclusion } from "../lib/dataset.js";
import {
  buildSurveyDataset,
  formatDurationSeconds,
  formatSurveyDateTime,
  toDatasetVariables,
} from "../lib/dataset.js";
import { buildExcelLabelsCsv, buildSpssExport } from "../lib/export-spss.js";
import {
  buildCollectionPulse,
  organizeCollectReport,
  type CollectQuestionEntry,
  type TakeawayFact,
} from "../lib/collect-report.js";
import { renderCollectBriefingHtml } from "../lib/collect-export.js";
import {
  detectRowQualityFlags,
  summarizeDatasetHealth,
  type SurveyCollectHealth,
} from "../lib/quality.js";
import { summarizeDataset } from "../lib/summary.js";
import {
  useSurveysAnalysesIndexPort,
  useSurveysExclusionsPort,
  useSurveysResearchPanel,
  type SurveysAnalysisFocusIntent,
  type SurveysRelatedRunItem,
  type SurveysResearchContext,
} from "../research-host.js";
import type { SurveyStageNavigation } from "../workspace-navigation.js";
import SurveyAiFillDialog from "./SurveyAiFillDialog.vue";
import SurveyResponseSummary from "./SurveyResponseSummary.vue";
import SurveyResponseTable from "./SurveyResponseTable.vue";
import SurveyVariableDictionary from "./SurveyVariableDictionary.vue";

const props = defineProps<{
  survey: SurveyDetail;
  mode: "data" | "analysis";
  revisionId?: string;
  focusVariableId?: string;
  focusIntent?: SurveysAnalysisFocusIntent | null;
}>();
const emit = defineEmits<{
  refresh: [];
  "health-change": [health: SurveyCollectHealth | null];
  "responses-loaded": [info: { revisionId: string; count: number }];
  "revision-change": [revisionId: string];
  "navigation-change": [model: SurveyStageNavigation];
  "run-change": [runId: string];
  "analyze-variable": [variableId: string];
  "analyze-intent": [intent: SurveysAnalysisFocusIntent];
  "open-analysis": [];
  "consume-focus-variable": [];
  "consume-focus-intent": [];
  "source-change": [
    source: { revisionId: string; syntheticBatchId: string | null; syntheticBatchName: string | null },
  ];
}>();
const { t } = useI18n();
const host = useSurveysHost();
const api = useSurveysApi();
const notify = useSurveysNotify();
const exclusionsPort = useSurveysExclusionsPort();
const analysesIndexPort = useSurveysAnalysesIndexPort();
const confirm = useConfirm();
const revisionId = ref(
  props.revisionId && props.survey.revisions.some((item) => item.id === props.revisionId)
    ? props.revisionId
    : (props.survey.currentRevisionId ?? ""),
);
const dataset = ref<SurveyDataset | null>(null);
const revisionDefinition = ref<SurveyDefinition | null>(null);
const allBatches = ref<AiFillBatchSummary[]>([]);
const batches = computed(() =>
  allBatches.value.filter((item) => item.revisionId === revisionId.value),
);
const sourceKey = ref<string>("real");
const aiFillOpen = ref(false);
const exclusions = ref<SurveySampleExclusion[]>([]);
const exclusionsReady = ref(true);
const relatedRuns = ref<SurveysRelatedRunItem[]>([]);
const loading = ref(true);
const busy = ref(false);
const failed = ref(false);
const dataView = ref<"summary" | "table">("summary");
const dictionaryOpen = ref(false);
const lastBatchExcludedIds = ref<string[]>([]);
const exportMenu = ref<InstanceType<typeof Menu> | null>(null);
const responseTableRef = ref<InstanceType<typeof SurveyResponseTable> | null>(null);
const variableDictionaryRef = ref<InstanceType<typeof SurveyVariableDictionary> | null>(null);
const researchPanelRef = ref<{ selectStageNavigation?: (id: string) => void } | null>(null);
const revisionNumber = computed(
  () => props.survey.revisions.find((item) => item.id === revisionId.value)?.revision ?? null,
);
const activeBatch = computed<AiFillBatchSummary | null>(() =>
  sourceKey.value === "real"
    ? null
    : (batches.value.find((item) => item.id === sourceKey.value) ?? null),
);
const runningBatch = computed<AiFillBatchSummary | null>(
  () => allBatches.value.find((item) => item.status === "running") ?? null,
);
const sourceOptions = computed(() => [
  { value: "real", label: t("surveys.aiFill.realSource") },
  ...batches.value.map((batch) => ({
    value: batch.id,
    label: t("surveys.aiFill.batchOption", {
      name: batch.name,
      completed: batch.completedCount,
      target: batch.targetCount,
    }),
  })),
]);
const dataViewOptions = computed(() => [
  { value: "summary" as const, label: t("surveys.summaryTab") },
  { value: "table" as const, label: t("surveys.responsesTab") },
]);
const collectHealth = computed<SurveyCollectHealth | null>(() => {
  if (!dataset.value) return null;
  return summarizeDatasetHealth(dataset.value, exclusions.value, {
    isSynthetic: Boolean(activeBatch.value),
    isHistorical: Boolean(
      props.survey.currentRevisionId && revisionId.value && revisionId.value !== props.survey.currentRevisionId,
    ),
    syntheticBatchName: activeBatch.value?.name ?? null,
    recentBatchExcluded: lastBatchExcludedIds.value.length,
  });
});
const flaggedBreakdown = computed(() => {
  const health = collectHealth.value;
  if (!health) return "";
  return [
    health.fastCount > 0 ? t("surveys.quality.fastShort", { n: health.fastCount }) : "",
    health.straightlineCount > 0 ? t("surveys.quality.straightlineShort", { n: health.straightlineCount }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
});
watch(
  collectHealth,
  (next) => {
    emit("health-change", next);
  },
  { immediate: true },
);
const exportItems = computed(() => [
  {
    label: t("surveys.exportData"),
    icon: Download,
    command: () => void exportCsv(),
  },
  {
    label: t("surveys.quality.exportExcel"),
    icon: FileSpreadsheet,
    command: () => void exportExcelCsv(),
  },
  {
    label: t("surveys.quality.exportSpssData"),
    icon: Download,
    command: () => void exportSpssData(),
  },
  {
    label: t("surveys.quality.exportSpssSyntax"),
    icon: FileCode2,
    command: () => void exportSpssSyntax(),
  },
  {
    label: t("surveys.codebook"),
    icon: BookOpen,
    command: () => void exportCodebook(),
  },
  {
    label: t("surveys.report.exportBriefingHtml"),
    icon: FileText,
    command: () => exportBriefingHtml(),
  },
  {
    label: t("surveys.report.printBriefing"),
    icon: Printer,
    command: () => printBriefing(),
  },
]);
const researchPanel = useSurveysResearchPanel();
const researchContext = computed<SurveysResearchContext>(() => {
  const design = revisionDefinition.value?.researchDesign;
  const purposeToType =
    design?.purpose === "describe"
      ? "status_survey"
      : design?.purpose === "compare"
        ? "group_comparison"
        : design?.purpose === "measure"
          ? "attitude_scale"
          : undefined;
  return {
    surveyId: props.survey.id,
    revisionId: revisionId.value,
    ...(revisionNumber.value ? { revisionNumber: revisionNumber.value } : {}),
    surveyStatus: props.survey.status,
    ...(design?.researchQuestion ? { researchGoal: design.researchQuestion } : {}),
    ...(design?.population ? { targetPopulation: design.population } : {}),
    ...(purposeToType ? { researchType: purposeToType } : {}),
    canWrite: props.survey.canWrite,
    exclusions: exclusions.value,
    ...(props.focusVariableId ? { focusVariableId: props.focusVariableId } : {}),
    ...(props.focusIntent ? { focusIntent: props.focusIntent } : {}),
    syntheticBatchId: activeBatch.value?.id ?? null,
    syntheticBatchName: activeBatch.value?.name ?? null,
  };
});
const navigation = computed<SurveyStageNavigation | null>(() => {
  if (!dataset.value || props.mode !== "data") return null;
  if (dataView.value === "summary") {
    const excludedIds = new Set(exclusions.value.map((item) => item.responseId));
    const activeRows = excludedIds.size
      ? dataset.value.rows.filter((row) => !excludedIds.has(row.responseId))
      : dataset.value.rows;
    const activeDataset = excludedIds.size
      ? { ...dataset.value, rows: activeRows, responseCount: activeRows.length }
      : dataset.value;
    return {
      title: t("surveys.summaryTab"),
      groups: [{
        id: "questions",
        items: summarizeDataset(activeDataset).map((summary, idx) => ({
          id: `question:${summary.questionId}`,
          label: `Q${idx + 1} · ${summary.title}`,
          meta: `${summary.answered}/${activeDataset.responseCount}`,
        })),
      }],
    };
  }
    return {
      title: t("surveys.responsesTab"),
      groups: [{
        id: "responses",
        items: dataset.value.rows.map((row, index) => {
          const isExcluded = exclusions.value.some((item) => item.responseId === row.responseId);
          const timePart = row.completedAt
            ? `${String(new Date(row.completedAt).getHours()).padStart(2, "0")}:${String(new Date(row.completedAt).getMinutes()).padStart(2, "0")}`
            : "";
          const durPart =
            !activeBatch.value && row.durationMs !== undefined
              ? formatDurationSeconds(row.durationMs)
              : "";
          const metaParts = [timePart, durPart].filter(Boolean).join(" · ");
          return {
            id: `response:${row.responseId}`,
            label: t("surveys.responseRecord", { n: index + 1 }),
            meta: isExcluded ? t("surveys.excluded") : metaParts || undefined,
          };
        }),
      }],
    };
  });
let generation = 0;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollGeneration = 0;
let componentActive = true;

function stopPolling() {
  pollGeneration += 1;
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function sourceStorageKey(surveyId: string, revId: string): string {
  return `mango:survey:data-source:${surveyId}:${revId}`;
}

function readStoredSource(surveyId: string, revId: string): string | null {
  if (!revId || typeof sessionStorage === "undefined") return null;
  try {
    return sessionStorage.getItem(sourceStorageKey(surveyId, revId));
  } catch {
    return null;
  }
}

function writeStoredSource(surveyId: string, revId: string, value: string): void {
  if (!revId || typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(sourceStorageKey(surveyId, revId), value);
  } catch {
    // 隐私模式或测试环境忽略存储失败。
  }
}

function resolveInitialSource(): string {
  const saved = readStoredSource(props.survey.id, revisionId.value);
  if (saved === "real") return "real";
  if (saved && batches.value.some((b) => b.id === saved)) return saved;
  if (!saved && props.survey.completedCount === 0) {
    const latestWithData = batches.value.find((b) => b.completedCount > 0);
    if (latestWithData) return latestWithData.id;
  }
  return "real";
}

function isAiFillBatchSummary(item: unknown): item is AiFillBatchSummary {
  if (!item || typeof item !== "object") return false;
  const record = item as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.revisionId === "string" &&
    typeof record.status === "string" &&
    typeof record.targetCount === "number"
  );
}

async function loadBatches(): Promise<boolean> {
  if (!revisionId.value) {
    allBatches.value = [];
    sourceKey.value = "real";
    return true;
  }
  try {
    const res = await api.aiFill.listBatches(props.survey.id);
    const items = Array.isArray(res?.items) ? res.items.filter(isAiFillBatchSummary) : [];
    allBatches.value = items;
    pollStalled.value = false;
    pollFailures = 0;
    const nextSource = resolveInitialSource();
    if (sourceKey.value !== nextSource) {
      sourceKey.value = nextSource;
    }
    schedulePollIfRunning();
    return true;
  } catch {
    // 兼容未挂载 aiFill 路由的旧宿主；若此前已有已加载批次，则保留现状与合成标识，避免瞬时断网误将合成数据退回真实标签。
    return false;
  }
}

const tableInitialFilter = ref<"all" | "flagged" | "valid" | "excluded" | undefined>(undefined);
const missingQuestionFilter = ref<{ questionId: string; title: string } | null>(null);
const subsetFilter = ref<{ label: string; responseIds: string[] } | null>(null);
const runningProgressPercent = computed(() => {
  const b = runningBatch.value;
  if (!b || b.targetCount <= 0) return 0;
  return Math.min(100, Math.round(((b.completedCount + b.failedCount) / b.targetCount) * 100));
});
let pollFailures = 0;
const pollStalled = ref(false);

async function resumePolling() {
  pollFailures = 0;
  const ok = await loadBatches();
  if (!ok) {
    pollStalled.value = true;
    notify.warn(t("surveys.requestFailed"));
  }
}

function refreshAll() {
  emit("refresh");
  void loadBatches();
  void load();
}
function inspectResponses(filter: "flagged" | "excluded" = "flagged") {
  missingQuestionFilter.value = null;
  subsetFilter.value = null;
  tableInitialFilter.value = filter;
  dataView.value = "table";
}
function inspectMissingQuestion(payload: { questionId: string; title: string }) {
  subsetFilter.value = null;
  tableInitialFilter.value = "all";
  missingQuestionFilter.value = payload;
  dataView.value = "table";
}
function inspectSubset(payload: { label: string; responseIds: string[] }) {
  missingQuestionFilter.value = null;
  tableInitialFilter.value = "all";
  subsetFilter.value = payload;
  dataView.value = "table";
}
async function backToQuestion(questionId: string) {
  missingQuestionFilter.value = null;
  subsetFilter.value = null;
  dataView.value = "summary";
  await nextTick();
  document
    .getElementById(`survey-summary-${questionId}`)
    ?.scrollIntoView({ block: "start", behavior: "smooth" });
}
function backToSummary() {
  subsetFilter.value = null;
  missingQuestionFilter.value = null;
  dataView.value = "summary";
}
async function excludeFlagged() {
  if (!dataset.value || !props.survey.canWrite) return;
  const excludedIds = new Set(exclusions.value.map((item) => item.responseId));
  const next = [...exclusions.value];
  const added: string[] = [];
  for (const row of dataset.value.rows) {
    if (excludedIds.has(row.responseId)) continue;
    const flags = detectRowQualityFlags(dataset.value, row, Boolean(activeBatch.value));
    if (!flags.length) continue;
    const reason = flags
      .map((f) => t(f === "fast" ? "surveys.quality.reasonPresets.fast" : "surveys.quality.reasonPresets.straightline"))
      .join(" / ");
    next.push({ responseId: row.responseId, reason });
    added.push(row.responseId);
  }
  if (!added.length) return;
  lastBatchExcludedIds.value = added;
  await updateExclusions(next, { keepBatchUndo: true });
}
async function undoExcludeFlagged() {
  if (!lastBatchExcludedIds.value.length || !props.survey.canWrite) return;
  const undoSet = new Set(lastBatchExcludedIds.value);
  lastBatchExcludedIds.value = [];
  await updateExclusions(exclusions.value.filter((item) => !undoSet.has(item.responseId)));
}
function exportFileName(kind: string, ext: string) {
  const rev = revisionNumber.value ? `v${revisionNumber.value}` : "draft";
  const sourceTag = activeBatch.value ? "_synthetic" : "";
  return `survey_${rev}${sourceTag}_${kind}.${ext}`;
}

function schedulePollIfRunning() {
  stopPolling();
  if (!componentActive) return;
  const active = runningBatch.value;
  if (!active) return;
  const ownPoll = ++pollGeneration;
  pollTimer = setTimeout(async () => {
    try {
      const fresh = await api.aiFill.getBatch(props.survey.id, active.id);
      if (ownPoll !== pollGeneration || !componentActive) return;
      pollFailures = 0;
      pollStalled.value = false;
      allBatches.value = allBatches.value.map((item) => (item.id === fresh.id ? fresh : item));
      if (fresh.status === "running") {
        schedulePollIfRunning();
        return;
      }
      const sameRevision = fresh.revisionId === revisionId.value;
      if (fresh.status === "completed") {
        notify.success(t("surveys.aiFill.completedNotice", { n: fresh.completedCount }));
        if (sameRevision) {
          const changed = sourceKey.value !== fresh.id;
          sourceKey.value = fresh.id;
          if (!changed) await load();
        }
      } else if (fresh.status === "cancelled") {
        notify.info(t("surveys.aiFill.cancelledNotice"));
        if (sameRevision && fresh.completedCount > 0) {
          const changed = sourceKey.value !== fresh.id;
          sourceKey.value = fresh.id;
          if (!changed) await load();
        }
      } else if (fresh.status === "failed") {
        notify.error(
          t("surveys.aiFill.failedNotice", { reason: fresh.errorMessage ?? "" }),
        );
        if (sameRevision && fresh.completedCount > 0) {
          const changed = sourceKey.value !== fresh.id;
          sourceKey.value = fresh.id;
          if (!changed) await load();
        }
      }
    } catch {
      if (ownPoll !== pollGeneration || !componentActive) return;
      pollFailures += 1;
      if (pollFailures >= 3) {
        stopPolling();
        pollStalled.value = true;
        notify.warn(t("surveys.requestFailed"));
      } else {
        schedulePollIfRunning();
      }
    }
  }, 2000);
}

async function selectSyntheticBatch(batchId: string | null) {
  const next = batchId ?? "real";
  if (next !== "real" && !allBatches.value.some((b) => b.id === next)) {
    await loadBatches();
  }
  if (next === "real" || batches.value.some((b) => b.id === next)) {
    sourceKey.value = next;
  }
}

async function onBatchStarted(batch: AiFillBatchSummary) {
  allBatches.value = [batch, ...allBatches.value.filter((item) => item.id !== batch.id)];
  schedulePollIfRunning();
}

async function cancelRunningBatch() {
  const active = runningBatch.value;
  if (!active) return;
  await perform(async () => {
    const updated = await api.aiFill.cancelBatch(props.survey.id, active.id);
    allBatches.value = allBatches.value.map((item) => (item.id === updated.id ? updated : item));
    stopPolling();
    notify.info(t("surveys.aiFill.cancelledNotice"));
    if (updated.completedCount > 0) {
      sourceKey.value = updated.id;
      await load();
    }
  });
}

function deleteActiveBatch() {
  const target = activeBatch.value;
  if (!target) return;
  confirm.require({
    header: t("surveys.aiFill.deleteBatch"),
    message: t("surveys.aiFill.deleteConfirm"),
    acceptLabel: t("surveys.aiFill.deleteBatch"),
    rejectLabel: t("surveys.cancel"),
    rejectProps: { severity: "secondary", text: true },
    acceptProps: { severity: "danger" },
    accept: () => {
      void perform(async () => {
        await api.aiFill.deleteBatch(props.survey.id, target.id);
        allBatches.value = allBatches.value.filter((item) => item.id !== target.id);
        sourceKey.value = "real";
        notify.success(t("surveys.aiFill.deletedNotice"));
        await load();
      });
    },
  });
}

async function load() {
  const own = ++generation;
  loading.value = true;
  failed.value = false;
  dataset.value = null;
  const batchId = activeBatch.value?.id ?? null;
  exclusionsReady.value = Boolean(batchId) || !exclusionsPort;
  try {
    if (!revisionId.value) {
      dataset.value = null;
      revisionDefinition.value = null;
      return;
    }
    const [views, codebook, savedExclusions] = await Promise.all([
      batchId
        ? api.aiFill.responses(props.survey.id, batchId)
        : api.responses(props.survey.id, revisionId.value),
      api.codebook(props.survey.id, revisionId.value),
      !batchId && exclusionsPort
        ? exclusionsPort.list(props.survey.id, revisionId.value)
        : Promise.resolve(null),
    ]);
    if (own !== generation) return;
    if (!batchId && savedExclusions) {
      exclusions.value = savedExclusions;
      exclusionsReady.value = true;
    }
    revisionDefinition.value = codebook.definition;
    dataset.value = buildSurveyDataset({
      surveyId: props.survey.id,
      revisionId: revisionId.value,
      title: props.survey.title,
      definition: codebook.definition,
      variables: toDatasetVariables(codebook.variables),
      responses: views.items,
    });
    if (!batchId) {
      emit("responses-loaded", {
        revisionId: revisionId.value,
        count: dataset.value.responseCount,
      });
    }
    void loadRelatedRuns(own);
  } catch {
    if (own === generation) failed.value = true;
  } finally {
    if (own === generation) loading.value = false;
  }
}
async function loadRelatedRuns(ownGeneration = generation) {
  if (!analysesIndexPort || !revisionId.value) {
    relatedRuns.value = [];
    return;
  }
  const batchId = sourceKey.value === "real" ? null : sourceKey.value;
  try {
    const items = await analysesIndexPort.listRuns(
      props.survey.id,
      revisionId.value,
      batchId,
    );
    if (ownGeneration === generation) relatedRuns.value = items;
  } catch {
    // 已有分析索引仅用于角标与快捷直达，失败静默降级不阻断看板。
  }
}
function askAiAnalyze(payload: { variableId: string; title: string }) {
  const prompt = t("surveys.report.askAiAnalyzePrompt", {
    title: payload.title,
    variableId: payload.variableId,
  });
  if (host.copilot?.dockSkill) {
    host.copilot.dockSkill("survey-analysis", {
      label: t("surveys.assistant.analyze"),
      prompt,
      replace: true,
    });
    return;
  }
  host.copilot?.fillComposer(prompt);
  host.copilot?.focusComposer();
}
let exclusionSaveSeq = 0;
async function updateExclusions(
  next: SurveySampleExclusion[],
  options: { keepBatchUndo?: boolean } = {},
) {
  if (!options.keepBatchUndo) lastBatchExcludedIds.value = [];
  const isSynthetic = Boolean(activeBatch.value);
  if (!isSynthetic && exclusionsPort && !exclusionsReady.value) {
    notify.error(t("surveys.quality.exclusionsSaveFailed"));
    return;
  }
  const targetRevision = revisionId.value;
  const seq = ++exclusionSaveSeq;
  const prev = exclusions.value;
  exclusions.value = next;
  // 合成批次排除仅保留在前端会话内，不写真实版本的 research_sample_exclusions。
  if (isSynthetic || !exclusionsPort || !targetRevision || !props.survey.canWrite) return;
  try {
    const saved = await exclusionsPort.replace(
      props.survey.id,
      targetRevision,
      next,
    );
    if (seq === exclusionSaveSeq && revisionId.value === targetRevision && !activeBatch.value) {
      exclusions.value = saved;
      notify.success(t("surveys.quality.exclusionsSaved"));
    }
  } catch {
    if (seq === exclusionSaveSeq && revisionId.value === targetRevision && !activeBatch.value) {
      exclusions.value = prev;
    }
    notify.error(t("surveys.quality.exclusionsSaveFailed"));
  }
}
function triggerBlobDownload(content: string, filename: string, mime: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function exportExcelCsv() {
  if (!dataset.value || dataset.value.revisionId !== revisionId.value) return;
  triggerBlobDownload(
    buildExcelLabelsCsv(dataset.value, exclusions.value),
    exportFileName("excel", "csv"),
    "text/csv;charset=utf-8",
  );
}
async function exportSpssData() {
  if (!dataset.value || dataset.value.revisionId !== revisionId.value) return;
  const dataName = exportFileName("spss_data", "csv");
  const { csv } = buildSpssExport(dataset.value, exclusions.value, dataName);
  triggerBlobDownload(csv, dataName, "text/csv;charset=utf-8");
}
async function exportSpssSyntax() {
  if (!dataset.value || dataset.value.revisionId !== revisionId.value) return;
  const dataName = exportFileName("spss_data", "csv");
  const { syntax } = buildSpssExport(dataset.value, exclusions.value, dataName);
  triggerBlobDownload(syntax, exportFileName("spss_labels", "sps"), "text/plain;charset=utf-8");
}
async function perform(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  failed.value = false;
  try {
    await fn();
  } catch {
    failed.value = true;
  } finally {
    busy.value = false;
  }
}
async function exportCsv() {
  const filename = exportFileName("raw", "csv");
  await perform(() =>
    activeBatch.value
      ? api.aiFill.downloadExport(props.survey.id, activeBatch.value.id, filename)
      : api.downloadExport(props.survey.id, filename, revisionId.value),
  );
}
function formatExportTakeaway(fact: TakeawayFact | null): string {
  if (!fact) return "";
  switch (fact.kind) {
    case "unreached":
      return t("surveys.report.takeaway.unreached");
    case "all_missing":
      return t("surveys.report.takeaway.allMissing", { exposed: fact.exposed });
    case "high_missing_small":
      return t("surveys.report.takeaway.highMissingSmall", {
        exposed: fact.exposed,
        unanswered: fact.unanswered,
      });
    case "high_missing":
      return t("surveys.report.takeaway.highMissing", {
        exposed: fact.exposed,
        unanswered: fact.unanswered,
        pct: fact.pct,
      });
    case "small_choice":
      return t("surveys.report.takeaway.smallChoice", {
        answered: fact.answered,
        count: fact.count,
        label: fact.label,
      });
    case "choice_lead":
      return t("surveys.report.takeaway.choiceLead", {
        answered: fact.answered,
        top: fact.topLabel,
        pct: fact.topPct,
        second: fact.secondLabel,
        lead: fact.leadPp,
      });
    case "choice_tie":
      return t("surveys.report.takeaway.choiceTie", {
        answered: fact.answered,
        first: fact.firstLabel,
        firstPct: fact.firstPct,
        second: fact.secondLabel,
        secondPct: fact.secondPct,
      });
    case "multi_lead":
      return fact.medianPicks !== null
        ? t("surveys.report.takeaway.multiLeadWithMedian", {
            answered: fact.answered,
            top: fact.topLabel,
            pct: fact.topPct,
            median: fact.medianPicks,
          })
        : t("surveys.report.takeaway.multiLead", {
            answered: fact.answered,
            top: fact.topLabel,
            pct: fact.topPct,
          });
    case "ordinal_top2":
      return t("surveys.report.takeaway.ordinalTop2", {
        answered: fact.answered,
        pct: fact.top2Pct,
        median: fact.median ?? "—",
      });
    case "ordinal_bottom2":
      return t("surveys.report.takeaway.ordinalBottom2", {
        answered: fact.answered,
        pct: fact.bottom2Pct,
        median: fact.median ?? "—",
      });
    case "ordinal_polarized":
      return t("surveys.report.takeaway.ordinalPolarized", {
        answered: fact.answered,
        topPct: fact.top2Pct,
        bottomPct: fact.bottom2Pct,
      });
    case "nps_fact":
      return t("surveys.report.takeaway.npsFact", {
        answered: fact.answered,
        promoters: fact.promotersPct,
        detractors: fact.detractorsPct,
        net: fact.net > 0 ? `+${fact.net}` : String(fact.net),
      });
    case "number_iqr":
      return t("surveys.report.takeaway.numberIqr", {
        answered: fact.answered,
        median: fact.median,
        q1: fact.q1,
        q3: fact.q3,
      });
    case "ranking_lead":
      return t("surveys.report.takeaway.rankingLead", {
        answered: fact.answered,
        top: fact.topLabel,
        pct: fact.firstPct,
        lead: fact.leadPp,
      });
    case "matrix_extremes":
      return t("surveys.report.takeaway.matrixExtremes", {
        rows: fact.rowCount,
        high: fact.highLabel,
        highMean: fact.highMean.toFixed(2),
        low: fact.lowLabel,
        lowMean: fact.lowMean.toFixed(2),
      });
    case "matrix_divergence":
      return t("surveys.report.takeaway.matrixDivergence", {
        first: fact.firstLabel,
        second: fact.secondLabel,
        pct: fact.secondBottomPct,
      });
  }
}

function exportKindLabel(entry: CollectQuestionEntry): string {
  const { summary } = entry;
  if (summary.questionType) return t(`surveys.type.${summary.questionType}`);
  switch (summary.view) {
    case "choice":
      return t(summary.multi ? "surveys.summary.kindMulti" : "surveys.summary.kindChoice");
    case "ordinal":
      return t("surveys.summary.kindScale");
    case "nps":
      return t("surveys.summary.kindNps");
    case "number":
      return t("surveys.summary.kindNumber");
    case "text":
      return t("surveys.summary.kindText");
    case "date":
      return t("surveys.summary.kindDate");
    case "ranking":
      return t("surveys.summary.kindRanking");
    case "matrix":
      return t(
        `surveys.type.${summary.rowView === "multi" ? "matrix_multiple" : summary.rowView === "text" ? "matrix_text" : "matrix_single"}`,
      );
  }
}

function buildBriefingHtml(): string | null {
  if (!dataset.value) return null;
  const excludedIds = new Set(exclusions.value.map((i) => i.responseId));
  const activeRows = excludedIds.size
    ? dataset.value.rows.filter((r) => !excludedIds.has(r.responseId))
    : dataset.value.rows;
  const activeDataset = excludedIds.size
    ? { ...dataset.value, rows: activeRows, responseCount: activeRows.length }
    : dataset.value;
  const report = organizeCollectReport(activeDataset, revisionDefinition.value);
  const pulse = buildCollectionPulse(dataset.value.rows, activeRows, {
    isSynthetic: Boolean(activeBatch.value),
  });
  return renderCollectBriefingHtml({
    dataset: dataset.value,
    activeCount: activeRows.length,
    excludedCount: excludedIds.size,
    revisionNumber: revisionNumber.value,
    researchQuestion: revisionDefinition.value?.researchDesign?.researchQuestion,
    targetPopulation: revisionDefinition.value?.researchDesign?.population,
    isSynthetic: Boolean(activeBatch.value),
    syntheticBatchName: activeBatch.value?.name ?? null,
    health: collectHealth.value,
    pulse,
    report,
    generatedAtText: formatSurveyDateTime(new Date().toISOString()),
    cutoffText: pulse.latestCompletedAt ? formatSurveyDateTime(pulse.latestCompletedAt) : "",
    labels: {
      brandProduct: "MangoWrite",
      eyebrow: t("surveys.report.eyebrow"),
      realSourceBadge: t("surveys.report.realSourceBadge"),
      syntheticBadge: t("surveys.aiFill.syntheticTag"),
      syntheticBoundary: t("surveys.aiFill.disclaimerBanner"),
      revisionTag: (n) => t("surveys.revisionNumber", { n }),
      goalLabel: t("surveys.report.goalLabel"),
      populationLabel: t("surveys.report.populationLabel"),
      includedLabel: t("surveys.report.includedSampleLabel"),
      submittedLabel: (n) => t("surveys.report.submittedTotal", { n }),
      excludedLabel: (n) => t("surveys.excludedCount", { n }),
      medianDurationLabel: t("surveys.quality.medianDuration"),
      cutoffLabel: (time) => t("surveys.report.cutoffTime", { time }),
      exportedAtLabel: (time, tz) => t("surveys.report.exportedAt", { time, tz }),
      constructTitle: t("surveys.report.constructTitle"),
      itemCol: t("surveys.report.matrixItemCol"),
      meanLabel: t("surveys.stat.mean"),
      medianLabel: t("surveys.stat.median"),
      sdLabel: "SD",
      firstChoiceLabel: t("surveys.report.firstChoiceCol"),
      avgRankLabel: t("surveys.summary.averageRank"),
      answeredMeta: (n, exposed) => t("surveys.summary.answered", { n, total: exposed }),
      notDisplayedMeta: (n) => t("surveys.report.notDisplayedCount", { n }),
      multiHint: t("surveys.summary.multiHint"),
      textPrivacyNote: (answered, exposed) =>
        t("surveys.report.textExportOmitted", { answered, exposed }),
      kindLabel: exportKindLabel,
      formatTakeaway: formatExportTakeaway,
      detractorsLabel: t("surveys.summary.detractors"),
      passivesLabel: t("surveys.summary.passives"),
      promotersLabel: t("surveys.summary.promoters"),
      partialRankingNote: t("surveys.report.partialRankingNote"),
      timelineTitle: (g) =>
        g === "week" ? t("surveys.report.timelineWeekly") : t("surveys.report.timelineDaily"),
      footerProvenance: t("surveys.report.exportFooterNote"),
    },
  });
}

function exportBriefingHtml() {
  const html = buildBriefingHtml();
  if (!html) return;
  triggerBlobDownload(html, exportFileName("briefing", "html"), "text/html;charset=utf-8");
}

function printBriefing() {
  const html = buildBriefingHtml();
  if (!html || typeof window === "undefined") return;
  const win = window.open("", "_blank");
  if (!win) {
    exportBriefingHtml();
    return;
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 250);
}

async function exportCodebook() {
  await perform(async () => {
    if (!revisionId.value) return;
    const codebook = await api.codebook(props.survey.id, revisionId.value);
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(codebook, null, 2)], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = exportFileName("codebook", "json");
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}
async function selectStageNavigation(id: string) {
  const [kind, ...rest] = id.split(":");
  const target = rest.join(":");
  if (kind === "question") {
    dataView.value = "summary";
    await nextTick();
    document.getElementById(`survey-summary-${target}`)
      ?.scrollIntoView({ block: "start", behavior: "smooth" });
    return;
  }
  if (kind === "response") {
    dataView.value = "table";
    await nextTick();
    await responseTableRef.value?.locateResponse(target);
    return;
  }
  if (kind === "variable") {
    dictionaryOpen.value = true;
    await nextTick();
    await variableDictionaryRef.value?.locateVariable(target);
    return;
  }
  researchPanelRef.value?.selectStageNavigation?.(id);
}
defineExpose({ selectStageNavigation, excludeFlagged, undoExcludeFlagged, inspectResponses });
onMounted(() => {
  componentActive = true;
  void loadBatches();
  void load();
});
onActivated(() => {
  componentActive = true;
  if (runningBatch.value) void loadBatches();
});
onDeactivated(() => {
  componentActive = false;
  stopPolling();
});
onBeforeUnmount(() => {
  componentActive = false;
  stopPolling();
});
watch(revisionId, () => {
  exclusions.value = [];
  lastBatchExcludedIds.value = [];
  missingQuestionFilter.value = null;
  subsetFilter.value = null;
  const nextSource = resolveInitialSource();
  emit("revision-change", revisionId.value);
  schedulePollIfRunning();
  if (sourceKey.value !== nextSource) {
    sourceKey.value = nextSource;
  } else {
    void load();
  }
});
watch(sourceKey, (value) => {
  writeStoredSource(props.survey.id, revisionId.value, value);
  exclusions.value = [];
  lastBatchExcludedIds.value = [];
  missingQuestionFilter.value = null;
  subsetFilter.value = null;
  void load();
});
watch(
  () => props.revisionId,
  (value) => {
    if (value && value !== revisionId.value) revisionId.value = value;
  },
);
watch(
  () => props.survey.currentRevisionId,
  (value) => {
    if (!revisionId.value && value) revisionId.value = value;
  },
);
watch(
  () => props.mode,
  (nextMode) => {
    if (nextMode === "data") void loadRelatedRuns();
  },
);
watch(navigation, (value) => {
  if (value) emit("navigation-change", value);
}, { immediate: true });
watch(
  [revisionId, activeBatch],
  ([rev, batch]) => {
    emit("source-change", {
      revisionId: rev,
      syntheticBatchId: batch?.id ?? null,
      syntheticBatchName: batch?.name ?? null,
    });
  },
  { immediate: true },
);
</script>

<template>
  <section class="data-analysis">
    <div v-if="mode === 'data' || batches.length > 0" class="data-context mw-toolbar mw-size-sm">
      <div class="data-context__scope">
        <SelectButton
          v-if="mode === 'data' && dataset"
          v-model="dataView"
          :options="dataViewOptions"
          option-label="label"
          option-value="value"
          :allow-empty="false"
          :aria-label="t('surveys.dataViewLabel')"
        />
        <span
          v-if="batches.length > 0"
          class="data-context__source-select"
          v-tooltip.bottom="t('surveys.aiFill.dataSource')"
        >
          <Select
            v-model="sourceKey"
            :options="sourceOptions"
            option-label="label"
            option-value="value"
            :aria-label="t('surveys.aiFill.dataSource')"
            :disabled="busy"
          />
        </span>
        <Tag
          v-if="activeBatch"
          severity="warn"
          :value="t('surveys.aiFill.syntheticTag')"
          v-tooltip.bottom="t('surveys.aiFill.disclaimerBanner')"
        />
      </div>
      <div class="data-context__actions">
        <Button
          v-if="mode === 'data' && survey.canWrite && revisionId"
          :label="t('surveys.aiFill.button')"
          :icon="Sparkles"
          :severity="dataset && dataset.responseCount > 0 && !activeBatch ? 'secondary' : undefined"
          :variant="dataset && dataset.responseCount > 0 && !activeBatch ? 'outlined' : undefined"
          :disabled="busy || Boolean(runningBatch)"
          @click="aiFillOpen = true"
        />
        <Button
          v-if="survey.canWrite && activeBatch && activeBatch.status !== 'running'"
          :icon="Trash2"
          text
          severity="danger"
          :aria-label="t('surveys.aiFill.deleteBatch')"
          v-tooltip.bottom="t('surveys.aiFill.deleteBatch')"
          :disabled="busy"
          @click="deleteActiveBatch"
        />
        <Button
          v-if="mode === 'data' && dataset"
          :icon="BookOpen"
          text
          severity="secondary"
          :aria-label="t('surveys.variableDictionary')"
          v-tooltip.bottom="t('surveys.variableDictionary')"
          @click="dictionaryOpen = true"
        />
        <Button
          :icon="RefreshCw"
          text
          :aria-label="t('surveys.refresh')"
          v-tooltip.bottom="t('surveys.refresh')"
          :loading="busy"
          :disabled="!revisionId"
          @click="refreshAll"
        />
        <Button
          v-if="mode === 'data'"
          :label="t('surveys.export')"
          :icon="Download"
          severity="secondary"
          :disabled="!revisionId || loading || !dataset"
          @click="exportMenu?.toggle($event)"
        />
        <Menu ref="exportMenu" :model="exportItems" popup />
      </div>
    </div>
    <!-- 同屏提示互斥：至多渲染 1 条（错误 > 进行中任务 > 样本质量微提示），绝不堆叠；空态失败交由 AsyncSlot 承接，不双重报错。 -->
    <Message v-if="failed && dataset" severity="error" :closable="false">
      {{ mode === "data" ? t("surveys.research.loadFailed") : t("surveys.analysisFailed") }}
    </Message>
    <Message v-else-if="runningBatch" severity="info" :closable="false">
      <div class="data-context__running-wrap">
        <div class="data-context__running">
          <span>
            {{
              pollStalled
                ? t("surveys.aiFill.pollStalled", {
                    name: runningBatch.name,
                    completed: runningBatch.completedCount,
                    target: runningBatch.targetCount,
                  })
                : t("surveys.aiFill.runningProgress", {
                    name: runningBatch.name,
                    completed: runningBatch.completedCount,
                    target: runningBatch.targetCount,
                  })
            }}{{
              runningBatch.failedCount > 0
                ? t("surveys.aiFill.runningFailedNote", { failed: runningBatch.failedCount })
                : ""
            }}
          </span>
          <div class="data-context__running-actions mw-size-sm">
            <Button
              v-if="pollStalled"
              :label="t('surveys.aiFill.retryPoll')"
              :icon="RefreshCw"
              severity="secondary"
              variant="outlined"
              @click="resumePolling"
            />
            <Button
              v-if="survey.canWrite"
              :label="t('surveys.aiFill.stopRun')"
              :icon="Square"
              severity="secondary"
              text
              :disabled="busy"
              @click="cancelRunningBatch"
            />
          </div>
        </div>
        <ProgressBar :value="runningProgressPercent" :show-value="false" />
      </div>
    </Message>
    <div
      v-else-if="mode === 'data' && dataView === 'table' && collectHealth && (collectHealth.flaggedCount > 0 || collectHealth.recentBatchExcluded > 0)"
      class="data-quality-strip mw-size-sm"
      :class="{ 'is-done': collectHealth.flaggedCount === 0 }"
      role="status"
      aria-live="polite"
    >
      <template v-if="collectHealth.flaggedCount > 0">
        <span class="data-quality-strip__text">
          {{ t("surveys.quality.suspectSummary", { n: collectHealth.flaggedCount }) }}<template v-if="flaggedBreakdown">（{{ flaggedBreakdown }}）</template>
        </span>
        <div class="data-quality-strip__actions">
          <Button
            v-if="survey.canWrite"
            severity="warn"
            variant="outlined"
            :label="t('surveys.quality.excludeAllNow')"
            @click="excludeFlagged"
          />
          <Button
            severity="secondary"
            variant="text"
            :label="t('surveys.quality.viewFlagged')"
            @click="inspectResponses('flagged')"
          />
        </div>
      </template>
      <template v-else>
        <span class="data-quality-strip__text">
          {{ t("surveys.quality.batchExcludedDone", { n: collectHealth.recentBatchExcluded }) }}
        </span>
        <div class="data-quality-strip__actions">
          <Button
            v-if="survey.canWrite"
            severity="secondary"
            variant="text"
            :label="t('surveys.quality.undoExclude')"
            @click="undoExcludeFlagged"
          />
          <Button
            severity="secondary"
            variant="text"
            :label="t('surveys.quality.viewFlagged')"
            @click="inspectResponses('excluded')"
          />
        </div>
      </template>
    </div>
    <SurveyAiFillDialog
      v-if="aiFillOpen"
      v-model:visible="aiFillOpen"
      :survey-id="survey.id"
      :revision-id="revisionId"
      :definition="revisionDefinition"
      @started="onBatchStarted"
    />
    <AsyncSlot
      :status="loading ? 'loading' : failed && !dataset ? 'error' : !revisionId ? 'empty' : 'ready'"
      skeleton="list"
      empty-title="surveys.publishFirst"
      empty-hint="surveys.publishFirstHint"
      error-title="surveys.research.loadFailed"
      @retry="load"
    >
      <template #empty-action>
        <span class="tw:text-muted">{{ t("surveys.returnToDesign") }}</span>
      </template>
      <template v-if="dataset">
        <div v-if="mode === 'data'" class="data-stage-body">
          <SurveyResponseSummary
            v-if="dataView === 'summary'"
            :dataset="dataset"
            :revision-number="revisionNumber"
            :definition="revisionDefinition"
            :exclusions="exclusions"
            :health="collectHealth"
            :started-count="survey.startedCount"
            :response-limit="survey.responseLimit"
            :is-synthetic="Boolean(activeBatch)"
            :is-historical="Boolean(survey.currentRevisionId && revisionId && revisionId !== survey.currentRevisionId)"
            :synthetic-batch-name="activeBatch?.name ?? null"
            :can-write="survey.canWrite"
            :can-analyze="!!researchPanel"
            :can-simulate="survey.canWrite && Boolean(revisionId)"
            :can-ask-ai="Boolean(host.copilot?.dockSkill || host.copilot?.fillComposer)"
            :related-runs="relatedRuns"
            @analyze-variable="emit('analyze-variable', $event)"
            @analyze-intent="emit('analyze-intent', $event)"
            @ask-ai-analyze="askAiAnalyze($event)"
            @open-analysis="emit('open-analysis')"
            @open-simulate="aiFillOpen = true"
            @exclude-flagged="excludeFlagged"
            @undo-exclude-flagged="undoExcludeFlagged"
            @inspect-responses="inspectResponses"
            @inspect-missing="inspectMissingQuestion"
            @inspect-subset="inspectSubset"
          />
          <SurveyResponseTable
            v-else
            ref="responseTableRef"
            :dataset="dataset"
            :exclusions="exclusions"
            :is-synthetic="Boolean(activeBatch)"
            :initial-filter="tableInitialFilter"
            :missing-question-filter="missingQuestionFilter"
            :subset-filter="subsetFilter"
            :can-write="survey.canWrite"
            @consume-initial-filter="tableInitialFilter = undefined"
            @clear-missing-filter="missingQuestionFilter = null"
            @clear-subset-filter="subsetFilter = null"
            @back-to-question="backToQuestion"
            @back-to-summary="backToSummary"
            @update:exclusions="updateExclusions($event)"
          />
          <Dialog
            v-model:visible="dictionaryOpen"
            modal
            :header="t('surveys.variableDictionary')"
            class="variable-dict-dialog"
          >
            <SurveyVariableDictionary
              ref="variableDictionaryRef"
              :dataset="dataset"
            />
          </Dialog>
        </div>
        <KeepAlive>
          <component
            :is="researchPanel"
            v-if="mode === 'analysis' && researchPanel"
            ref="researchPanelRef"
            :context="researchContext"
            @select-revision="revisionId = $event"
            @select-synthetic-batch="void selectSyntheticBatch($event)"
            @update-exclusions="updateExclusions($event)"
            @navigation-change="emit('navigation-change', $event)"
            @run-change="emit('run-change', $event)"
            @consume-focus-variable="emit('consume-focus-variable')"
            @consume-focus-intent="emit('consume-focus-intent')"
          />
        </KeepAlive>
      </template>
    </AsyncSlot>
  </section>
</template>

<style scoped>
.data-analysis {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  min-width: 0;
}
.data-context,
.data-context__scope,
.data-context__actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.data-context {
  justify-content: space-between;
  flex-wrap: wrap;
  row-gap: 6px;
  min-height: 32px;
}
.data-context__scope {
  min-width: 0;
  flex-wrap: wrap;
  row-gap: 6px;
}
.data-stage-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}
.data-context__running-wrap {
  display: grid;
  gap: 8px;
  width: 100%;
}
.data-context__running {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.data-context__running-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.data-quality-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  min-height: 40px;
  padding: 6px 12px;
  border: 1px solid var(--color-warning-500);
  border-radius: var(--radius-md);
  background: var(--color-warning-surface);
  color: var(--color-warning-700);
  font-size: var(--font-size-body-sm);
}
.data-quality-strip.is-done {
  border-color: var(--color-border-subtle);
  background: var(--color-bg-soft);
  color: var(--color-text-secondary);
}
.data-quality-strip__text {
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.data-quality-strip__actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
@media (max-width: 767.98px) {
  .data-context {
    align-items: flex-start;
  }
  .data-context__scope {
    align-items: flex-start;
    flex-direction: column;
    gap: 8px;
  }
  .data-context__actions {
    flex: none;
  }
  .data-context__actions :deep(.mw-btn) {
    padding-right: 8px;
    padding-left: 8px;
  }
}
</style>
