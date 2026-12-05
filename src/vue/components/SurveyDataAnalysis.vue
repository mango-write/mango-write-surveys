<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { BookOpen, Download, RefreshCw, Sparkles, Square, Trash2 } from "lucide-vue-next";
import { useConfirm } from "@mango-write/ui-vue/lib/confirm";
import Button from "@mango-write/ui-vue/components/Button";
import Select from "@mango-write/ui-vue/components/Select";
import SelectButton from "@mango-write/ui-vue/components/SelectButton";
import Menu from "@mango-write/ui-vue/components/Menu";
import Message from "@mango-write/ui-vue/components/Message";
import { AsyncSlot } from "@mango-write/ui-vue";
import type { AiFillBatchSummary, SurveyDefinition, SurveyDetail } from "../../contracts/index.js";
import { useSurveysApi } from "../api.js";
import { useSurveysNotify } from "../notify.js";
import type { SurveyDataset, SurveySampleExclusion } from "../lib/dataset.js";
import { buildSurveyDataset, toDatasetVariables } from "../lib/dataset.js";
import { summarizeDataset } from "../lib/summary.js";
import {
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
}>();
const emit = defineEmits<{
  "responses-loaded": [info: { revisionId: string; count: number }];
  "revision-change": [revisionId: string];
  "navigation-change": [model: SurveyStageNavigation];
  "run-change": [runId: string];
}>();
const { t } = useI18n();
const api = useSurveysApi();
const notify = useSurveysNotify();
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
  () => batches.value.find((item) => item.status === "running") ?? null,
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
  syntheticBatchId: activeBatch.value?.id ?? null,
  syntheticBatchName: activeBatch.value?.name ?? null,
}));
const navigation = computed<SurveyStageNavigation | null>(() => {
  if (!dataset.value || props.mode !== "data") return null;
  if (dataView.value === "summary") {
    return {
      title: t("surveys.summaryTab"),
      groups: [{
        id: "questions",
        items: summarizeDataset(dataset.value).map((summary) => ({
          id: `question:${summary.questionId}`,
          label: summary.title,
          meta: `${summary.answered}/${dataset.value!.responseCount}`,
        })),
      }],
    };
  }
  if (dataView.value === "table") {
    return {
      title: t("surveys.responsesTab"),
      groups: [{
        id: "responses",
        items: dataset.value.rows.map((row, index) => ({
          id: `response:${row.responseId}`,
          label: t("surveys.responseRecord", { n: index + 1 }),
          meta: exclusions.value.some((item) => item.responseId === row.responseId)
            ? t("surveys.excluded")
            : undefined,
        })),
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

function stopPolling() {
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

function schedulePollIfRunning() {
  stopPolling();
  const active = runningBatch.value;
  if (!active) return;
  pollTimer = setTimeout(async () => {
    try {
      const fresh = await api.aiFill.getBatch(props.survey.id, active.id);
      allBatches.value = allBatches.value.map((item) => (item.id === fresh.id ? fresh : item));
      if (fresh.status === "running") {
        schedulePollIfRunning();
        return;
      }
      if (fresh.status === "completed") {
        notify.success(t("surveys.aiFill.completedNotice", { n: fresh.completedCount }));
        sourceKey.value = fresh.id;
        await load();
      } else if (fresh.status === "cancelled") {
        notify.info(t("surveys.aiFill.cancelledNotice"));
        if (fresh.completedCount > 0) {
          sourceKey.value = fresh.id;
          await load();
        }
      } else if (fresh.status === "failed") {
        notify.error(
          t("surveys.aiFill.failedNotice", { reason: fresh.errorMessage ?? "" }),
        );
      }
    } catch {
      stopPolling();
    }
  }, 2000);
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
  try {
    if (!revisionId.value) {
      dataset.value = null;
      revisionDefinition.value = null;
      return;
    }
    const batchId = activeBatch.value?.id ?? null;
    const [views, codebook] = await Promise.all([
      batchId
        ? api.aiFill.responses(props.survey.id, batchId)
        : api.responses(props.survey.id, revisionId.value),
      api.codebook(props.survey.id, revisionId.value),
    ]);
    if (own !== generation) return;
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
  await perform(() =>
    activeBatch.value
      ? api.aiFill.downloadExport(props.survey.id, activeBatch.value.id, "survey.csv")
      : api.downloadExport(props.survey.id, "survey.csv", revisionId.value),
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
    link.download = "codebook.json";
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
  void loadBatches();
  void load();
});
onBeforeUnmount(() => stopPolling());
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
          :disabled="!revisionId"
          @click="exportMenu?.toggle($event)"
        />
        <Menu ref="exportMenu" :model="exportItems" popup />
      </div>
    </div>
    <Message v-if="runningBatch" severity="info" :closable="false">
      <div class="data-context__running">
        <span>
          {{
            t("surveys.aiFill.runningProgress", {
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
        <template v-if="mode === 'data'">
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
          />
          <SurveyResponseTable
            v-else-if="dataView === 'table'"
            ref="responseTableRef"
            :dataset="dataset"
            :exclusions="exclusions"
            :can-write="survey.canWrite"
            @update:exclusions="exclusions = $event"
          />
          <SurveyVariableDictionary
            v-else
            ref="variableDictionaryRef"
            :dataset="dataset"
          />
        </template>
        <KeepAlive>
          <component
            :is="researchPanel"
            v-if="mode === 'analysis' && researchPanel"
            ref="researchPanelRef"
            :context="researchContext"
            @select-revision="revisionId = $event"
            @update-exclusions="exclusions = $event"
            @navigation-change="emit('navigation-change', $event)"
            @run-change="emit('run-change', $event)"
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
  min-height: 40px;
}
.data-context__scope {
  min-width: 0;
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
.data-context__running {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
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
