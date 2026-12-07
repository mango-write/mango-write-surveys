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
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
} from "lucide-vue-next";
import { useConfirm } from "@mango-write/ui-vue/lib/confirm";
import Button from "@mango-write/ui-vue/components/Button";
import Select from "@mango-write/ui-vue/components/Select";
import SelectButton from "@mango-write/ui-vue/components/SelectButton";
import Menu from "@mango-write/ui-vue/components/Menu";
import Message from "@mango-write/ui-vue/components/Message";
import ProgressBar from "@mango-write/ui-vue/components/ProgressBar";
import { AsyncSlot } from "@mango-write/ui-vue";
import type { AiFillBatchSummary, SurveyDefinition, SurveyDetail } from "../../contracts/index.js";
import { useSurveysApi } from "../api.js";
import { useSurveysNotify } from "../notify.js";
import type { SurveyDataset, SurveySampleExclusion } from "../lib/dataset.js";
import {
  buildSurveyDataset,
  formatDurationSeconds,
  toDatasetVariables,
} from "../lib/dataset.js";
import { buildExcelLabelsCsv, buildSpssExport } from "../lib/export-spss.js";
import { summarizeDataset } from "../lib/summary.js";
import {
  useSurveysExclusionsPort,
  useSurveysResearchPanel,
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
}>();
const emit = defineEmits<{
  "responses-loaded": [info: { revisionId: string; count: number }];
  "revision-change": [revisionId: string];
  "navigation-change": [model: SurveyStageNavigation];
  "run-change": [runId: string];
  "analyze-variable": [variableId: string];
  "consume-focus-variable": [];
  "source-change": [
    source: { revisionId: string; syntheticBatchId: string | null; syntheticBatchName: string | null },
  ];
}>();
const { t } = useI18n();
const api = useSurveysApi();
const notify = useSurveysNotify();
const exclusionsPort = useSurveysExclusionsPort();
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
const loading = ref(true);
const busy = ref(false);
const failed = ref(false);
const dataView = ref<"summary" | "table" | "variables">("summary");
const exportMenu = ref<InstanceType<typeof Menu> | null>(null);
const responseTableRef = ref<InstanceType<typeof SurveyResponseTable> | null>(null);
const variableDictionaryRef = ref<InstanceType<typeof SurveyVariableDictionary> | null>(null);
const researchPanelRef = ref<{ selectStageNavigation?: (id: string) => void } | null>(null);
const revisionNumber = computed(
  () => props.survey.revisions.find((item) => item.id === revisionId.value)?.revision ?? null,
);
const revisionOptions = computed(() =>
  props.survey.revisions.map((item) => ({
    value: item.id,
    label: t("surveys.revisionNumber", { n: item.revision }),
  })),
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
  { value: "variables" as const, label: t("surveys.variableDictionary") },
]);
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
]);
const researchPanel = useSurveysResearchPanel();
const researchContext = computed<SurveysResearchContext>(() => ({
  surveyId: props.survey.id,
  revisionId: revisionId.value,
  canWrite: props.survey.canWrite,
  exclusions: exclusions.value,
  ...(props.focusVariableId ? { focusVariableId: props.focusVariableId } : {}),
  syntheticBatchId: activeBatch.value?.id ?? null,
  syntheticBatchName: activeBatch.value?.name ?? null,
}));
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
  if (dataView.value === "table") {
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
  }
  return {
    title: t("surveys.variableDictionary"),
    groups: [{
      id: "variables",
      items: dataset.value.variables.map((variable) => ({
        id: `variable:${variable.id}`,
        label: variable.label,
        meta: t(`surveys.variableKind.${variable.kind}`),
      })),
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

async function loadBatches() {
  if (!revisionId.value) {
    allBatches.value = [];
    sourceKey.value = "real";
    return;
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
  } catch {
    // 兼容未挂载 aiFill 路由的内存演示宿主或旧后端。
    allBatches.value = [];
  }
}

const tableInitialFilter = ref<"all" | "flagged" | "valid" | "excluded" | undefined>(undefined);
const runningProgressPercent = computed(() => {
  const b = runningBatch.value;
  if (!b || b.targetCount <= 0) return 0;
  return Math.min(100, Math.round(((b.completedCount + b.failedCount) / b.targetCount) * 100));
});
let pollFailures = 0;
const pollStalled = ref(false);

function resumePolling() {
  pollFailures = 0;
  pollStalled.value = false;
  void loadBatches();
}

function inspectFlaggedResponses() {
  tableInitialFilter.value = "flagged";
  dataView.value = "table";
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
  } catch {
    if (own === generation) failed.value = true;
  } finally {
    if (own === generation) loading.value = false;
  }
}
let exclusionSaveSeq = 0;
async function updateExclusions(next: SurveySampleExclusion[]) {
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
    dataView.value = "variables";
    await nextTick();
    await variableDictionaryRef.value?.locateVariable(target);
    return;
  }
  researchPanelRef.value?.selectStageNavigation?.(id);
}
defineExpose({ selectStageNavigation });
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
    <div class="data-context mw-toolbar">
      <div class="data-context__scope">
        <label>
          <span>{{ t("surveys.dataVersion") }}</span>
          <Select
            v-model="revisionId"
            :options="revisionOptions"
            option-label="label"
            option-value="value"
            :disabled="busy"
          />
        </label>
        <label v-if="batches.length > 0">
          <span>{{ t("surveys.aiFill.dataSource") }}</span>
          <Select
            v-model="sourceKey"
            :options="sourceOptions"
            option-label="label"
            option-value="value"
            :disabled="busy"
          />
        </label>
        <span v-if="dataset" class="data-context__count">
          {{ t("surveys.responsesCount", { n: dataset.responseCount }) }}
        </span>
      </div>
      <div class="data-context__actions">
        <Button
          v-if="survey.canWrite && revisionId"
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
          :icon="RefreshCw"
          text
          :aria-label="t('surveys.refresh')"
          v-tooltip.bottom="t('surveys.refresh')"
          :loading="busy"
          :disabled="!revisionId"
          @click="() => { void loadBatches(); void load(); }"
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
    <Message v-if="runningBatch" severity="info" :closable="false">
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
    <Message v-if="activeBatch" severity="warn" :closable="false">
      <strong>{{ t("surveys.aiFill.disclaimerTitle") }}</strong>
      <span class="data-context__synthetic-note">{{ t("surveys.aiFill.disclaimerBanner") }}</span>
    </Message>
    <SurveyAiFillDialog
      v-if="aiFillOpen"
      v-model:visible="aiFillOpen"
      :survey-id="survey.id"
      :revision-id="revisionId"
      :definition="revisionDefinition"
      @started="onBatchStarted"
    />
    <Message v-if="failed" severity="error" :closable="false">
      {{ t("surveys.analysisFailed") }}
    </Message>
    <AsyncSlot
      :status="loading ? 'loading' : failed && !dataset ? 'error' : !revisionId ? 'empty' : 'ready'"
      skeleton="list"
      empty-title="surveys.publishFirst"
      empty-hint="surveys.publishFirstHint"
      error-title="surveys.requestFailed"
      @retry="load"
    >
      <template #empty-action>
        <span class="tw:text-muted">{{ t("surveys.returnToDesign") }}</span>
      </template>
      <template v-if="dataset">
        <div v-if="mode === 'data'" class="data-stage-body">
          <div class="data-view-switch">
            <SelectButton
              v-model="dataView"
              :options="dataViewOptions"
              option-label="label"
              option-value="value"
              :allow-empty="false"
              :aria-label="t('surveys.dataViewLabel')"
            />
          </div>
          <SurveyResponseSummary
            v-if="dataView === 'summary'"
            :dataset="dataset"
            :revision-number="revisionNumber"
            :exclusions="exclusions"
            :started-count="activeBatch ? undefined : survey.startedCount"
            :is-synthetic="Boolean(activeBatch)"
            :can-analyze="!!researchPanel"
            @inspect-responses="inspectFlaggedResponses"
            @analyze-variable="emit('analyze-variable', $event)"
          />
          <SurveyResponseTable
            v-else-if="dataView === 'table'"
            ref="responseTableRef"
            :dataset="dataset"
            :exclusions="exclusions"
            :is-synthetic="Boolean(activeBatch)"
            :initial-filter="tableInitialFilter"
            :can-write="survey.canWrite"
            @consume-initial-filter="tableInitialFilter = undefined"
            @update:exclusions="updateExclusions($event)"
          />
          <SurveyVariableDictionary
            v-else
            ref="variableDictionaryRef"
            :dataset="dataset"
          />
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
  gap: var(--layout-card-padding);
  min-width: 0;
}
.data-context,
.data-context__scope,
.data-context__actions {
  display: flex;
  align-items: center;
  gap: 12px;
}
.data-context {
  justify-content: space-between;
  flex-wrap: wrap;
  row-gap: 8px;
  min-height: 40px;
}
.data-context__scope {
  min-width: 0;
  flex-wrap: wrap;
  row-gap: 6px;
}
.data-context label {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--color-text-secondary);
  font-size: var(--font-size-body-sm);
  white-space: nowrap;
}
.data-context__count {
  color: var(--color-text-secondary);
  font-size: var(--font-size-body-sm);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.data-stage-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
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
.data-context__synthetic-note {
  margin-left: 8px;
}
.data-view-switch {
  display: flex;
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
