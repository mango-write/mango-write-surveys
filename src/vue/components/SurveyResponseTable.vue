<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Eye, FilterX, Search, Undo2 } from "lucide-vue-next";
import Button from "@mango-write/ui-vue/components/Button";
import Column from "@mango-write/ui-vue/components/Column";
import DataTable from "@mango-write/ui-vue/components/DataTable";
import Dialog from "@mango-write/ui-vue/components/Dialog";
import InputText from "@mango-write/ui-vue/components/InputText";
import Message from "@mango-write/ui-vue/components/Message";
import Tag from "@mango-write/ui-vue/components/Tag";
import Textarea from "@mango-write/ui-vue/components/Textarea";
import {
  formatDurationSeconds,
  formatSurveyDateTime,
  type SurveyDataset,
  type SurveyDatasetRow,
  type SurveyDatasetValue,
  type SurveySampleExclusion,
} from "../lib/dataset.js";

const props = defineProps<{
  dataset: SurveyDataset;
  exclusions: SurveySampleExclusion[];
  canWrite: boolean;
  isSynthetic?: boolean;
  initialFilter?: "all" | "flagged" | "valid" | "excluded";
}>();
const emit = defineEmits<{
  "update:exclusions": [items: SurveySampleExclusion[]];
  "consume-initial-filter": [];
}>();
const { t } = useI18n();
const search = ref("");
const quickFilter = ref<"all" | "flagged" | "valid" | "excluded">(props.initialFilter ?? "all");
watch(
  () => props.initialFilter,
  (next) => {
    if (next) {
      quickFilter.value = next;
      first.value = 0;
      emit("consume-initial-filter");
    }
  },
  { immediate: true },
);
const selectedRows = ref<SurveyDatasetRow[]>([]);
const excludeOpen = ref(false);
const excludeTargets = ref<SurveyDatasetRow[]>([]);
const reason = ref("");
const first = ref(0);
const rowsPerPage = 20;
const detailRow = ref<SurveyDatasetRow | null>(null);

const recordNumbers = computed(
  () => new Map(props.dataset.rows.map((row, index) => [row.responseId, index + 1])),
);
const ordinalVariables = computed(() =>
  props.dataset.variables.filter((v) => v.kind === "ordinal"),
);
const questionCount = computed(
  () => Object.keys(props.dataset.questionTypes ?? {}).length || props.dataset.variables.length,
);

function qualityFlags(row: SurveyDatasetRow): string[] {
  const flags: string[] = [];
  if (
    !props.isSynthetic &&
    questionCount.value >= 5 &&
    typeof row.durationMs === "number" &&
    row.durationMs < 15_000
  ) {
    flags.push(t("surveys.quality.flagFast"));
  }
  if (ordinalVariables.value.length >= 3) {
    const vals = ordinalVariables.value
      .map((v) => row.values[v.id])
      .filter((v): v is number => typeof v === "number");
    if (vals.length >= 3 && new Set(vals).size === 1) {
      flags.push(t("surveys.quality.flagStraightline"));
    }
  }
  return flags;
}

const flagsByRow = computed(
  () => new Map(props.dataset.rows.map((row) => [row.responseId, qualityFlags(row)])),
);
const flaggedRows = computed(() =>
  props.dataset.rows.filter((row) => (flagsByRow.value.get(row.responseId)?.length ?? 0) > 0),
);
const searchMatchedRows = computed(() => {
  const term = search.value.trim().toLocaleLowerCase();
  if (!term) return props.dataset.rows;
  return props.dataset.rows.filter((row) =>
    props.dataset.variables.some((variable) =>
      (row.missing[variable.id]
        ? t(`surveys.missingKind.${row.missing[variable.id]}`)
        : displayValue(variable.id, row.values[variable.id])
      )
        .toLocaleLowerCase()
        .includes(term),
    ),
  );
});
const unexcludedFlaggedRows = computed(() =>
  searchMatchedRows.value.filter(
    (row) => (flagsByRow.value.get(row.responseId)?.length ?? 0) > 0 && !exclusion(row.responseId),
  ),
);
const reasonPresets = computed(() => [
  t("surveys.quality.reasonPresets.fast"),
  t("surveys.quality.reasonPresets.straightline"),
  t("surveys.quality.reasonPresets.attention"),
  t("surveys.quality.reasonPresets.duplicate"),
]);

watch(
  [() => flaggedRows.value.length, () => props.exclusions.length],
  ([flaggedCount, excludedCount]) => {
    if (quickFilter.value === "flagged" && flaggedCount === 0) quickFilter.value = "all";
    if (quickFilter.value === "excluded" && excludedCount === 0) quickFilter.value = "all";
  },
);

const tableRows = computed(() =>
  searchMatchedRows.value.filter((row) => {
    const isExcluded = !!exclusion(row.responseId);
    const hasFlags = (flagsByRow.value.get(row.responseId)?.length ?? 0) > 0;
    if (quickFilter.value === "flagged" && !hasFlags) return false;
    if (quickFilter.value === "valid" && isExcluded) return false;
    if (quickFilter.value === "excluded" && !isExcluded) return false;
    return true;
  }),
);

const selectedIncluded = computed(() =>
  selectedRows.value.filter((row) => !exclusion(row.responseId)),
);
const selectedExcluded = computed(() =>
  selectedRows.value.filter((row) => !!exclusion(row.responseId)),
);

function displayValue(id: string, value: SurveyDatasetValue | undefined) {
  const variable = props.dataset.variables.find((item) => item.id === id);
  const one = (entry: string | number) =>
    variable?.options?.find((option) => option.id === entry)?.label ?? String(entry);
  return value === null || value === undefined
    ? t("surveys.missing")
    : Array.isArray(value)
      ? value.map(one).join(" / ")
      : one(value);
}
function cellText(row: SurveyDatasetRow, variableId: string) {
  return row.missing[variableId]
    ? t(`surveys.missingKind.${row.missing[variableId]}`)
    : displayValue(variableId, row.values[variableId]);
}
function shortHeader(label: string, index: number) {
  const trimmed = label.replace(/[：:？?]+$/, "").trim();
  const base = trimmed.length > 10 ? `${trimmed.slice(0, 10)}…` : trimmed;
  return `Q${index + 1} ${base}`;
}
function exclusion(id: string) {
  return props.exclusions.find((item) => item.responseId === id);
}
function openExcludeDialog(targets: SurveyDatasetRow[]) {
  excludeTargets.value = targets;
  reason.value = "";
  excludeOpen.value = true;
}
function exclude() {
  const next = [...props.exclusions];
  for (const row of excludeTargets.value) {
    if (!next.some((item) => item.responseId === row.responseId)) {
      next.push({ responseId: row.responseId, reason: reason.value.trim() });
    }
  }
  emit("update:exclusions", next);
  selectedRows.value = [];
  excludeTargets.value = [];
  reason.value = "";
  excludeOpen.value = false;
}
function restore(responseId: string) {
  emit(
    "update:exclusions",
    props.exclusions.filter((item) => item.responseId !== responseId),
  );
}
function restoreSelected() {
  const ids = new Set(selectedExcluded.value.map((row) => row.responseId));
  emit(
    "update:exclusions",
    props.exclusions.filter((item) => !ids.has(item.responseId)),
  );
  selectedRows.value = [];
}
function toggleRowExclusion(row: SurveyDatasetRow) {
  if (!props.canWrite) return;
  if (exclusion(row.responseId)) restore(row.responseId);
  else openExcludeDialog([row]);
}
function rowClass(row: SurveyDatasetRow) {
  return [
    `response-record-${recordNumbers.value.get(row.responseId)}`,
    exclusion(row.responseId) ? "is-excluded-row" : "",
  ]
    .filter(Boolean)
    .join(" ");
}
async function locateResponse(responseId: string) {
  const index = props.dataset.rows.findIndex((row) => row.responseId === responseId);
  if (index < 0) return;
  search.value = "";
  quickFilter.value = "all";
  first.value = Math.floor(index / rowsPerPage) * rowsPerPage;
  detailRow.value = props.dataset.rows[index] ?? null;
  await nextTick();
  document
    .querySelector(`.response-record-${index + 1}`)
    ?.scrollIntoView({ block: "center", behavior: "smooth" });
}
defineExpose({ locateResponse });
</script>

<template>
  <section class="response-table-view">
    <div class="response-toolbar mw-toolbar">
      <label class="response-search">
        <Search class="response-search__icon" :size="15" aria-hidden="true" />
        <InputText
          v-model="search"
          :placeholder="t('surveys.searchData')"
          :aria-label="t('surveys.searchData')"
        />
      </label>
      <span class="response-count">
        {{ t("surveys.responsesCount", { n: dataset.responseCount }) }}
        <template v-if="exclusions.length">
          · {{ t("surveys.excludedCount", { n: exclusions.length }) }}
        </template>
      </span>
    </div>
    <div class="response-filters mw-size-sm">
      <div class="response-filters__chips" role="group">
        <Button
          :label="t('surveys.quality.filterAll')"
          severity="secondary"
          :variant="quickFilter === 'all' ? undefined : 'text'"
          @click="quickFilter = 'all'; first = 0"
        />
        <Button
          v-if="flaggedRows.length"
          :label="t('surveys.quality.filterFlagged', { n: flaggedRows.length })"
          severity="warn"
          :variant="quickFilter === 'flagged' ? undefined : 'text'"
          @click="quickFilter = 'flagged'; first = 0"
        />
        <Button
          :label="t('surveys.quality.filterValid')"
          severity="secondary"
          :variant="quickFilter === 'valid' ? undefined : 'text'"
          @click="quickFilter = 'valid'; first = 0"
        />
        <Button
          v-if="exclusions.length"
          :label="t('surveys.quality.filterExcluded', { n: exclusions.length })"
          severity="secondary"
          :variant="quickFilter === 'excluded' ? undefined : 'text'"
          @click="quickFilter = 'excluded'; first = 0"
        />
      </div>
      <Button
        v-if="canWrite && unexcludedFlaggedRows.length"
        :label="t('surveys.quality.excludeFlagged', { n: unexcludedFlaggedRows.length })"
        :icon="FilterX"
        severity="warn"
        variant="outlined"
        @click="openExcludeDialog(unexcludedFlaggedRows)"
      />
    </div>
    <Message v-if="isSynthetic && exclusions.length" severity="info" :closable="false">
      {{ t("surveys.quality.syntheticExclusionVolatile") }}
    </Message>
    <div v-if="selectedRows.length" class="selection-bar">
      <span>{{ t("surveys.selectedCount", { n: selectedRows.length }) }}</span>
      <div class="selection-bar__actions">
        <Button
          v-if="selectedIncluded.length"
          :label="t('surveys.excludeSelected', { n: selectedIncluded.length })"
          :icon="FilterX"
          severity="secondary"
          :disabled="!canWrite"
          @click="openExcludeDialog(selectedIncluded)"
        />
        <Button
          v-if="selectedExcluded.length"
          :label="t('surveys.quality.restoreSelected', { n: selectedExcluded.length })"
          :icon="Undo2"
          severity="secondary"
          variant="outlined"
          :disabled="!canWrite"
          @click="restoreSelected"
        />
      </div>
    </div>
    <DataTable
      v-model:selection="selectedRows"
      v-model:first="first"
      :value="tableRows"
      data-key="responseId"
      paginator
      :rows="rowsPerPage"
      scrollable
      :row-class="rowClass"
      :empty-message="t('surveys.noResponses')"
    >
      <Column selection-mode="multiple" header-style="width:3rem" />
      <Column :header="t('surveys.responseRecordLabel')" frozen>
        <template #body="{ data }">
          <button
            type="button"
            class="record-link"
            @click="detailRow = data"
          >
            <Eye :size="13" aria-hidden="true" />
            <span>{{ t("surveys.responseRecord", { n: recordNumbers.get(data.responseId) }) }}</span>
          </button>
        </template>
      </Column>
      <Column :header="t('surveys.sampleState')" frozen>
        <template #body="{ data }">
          <div class="state-cell">
            <button
              type="button"
              class="state-pill"
              :class="{ 'is-excluded': !!exclusion(data.responseId) }"
              :disabled="!canWrite"
              :aria-label="exclusion(data.responseId) ? t('surveys.restoreSample') : t('surveys.quality.excludeThis')"
              :title="exclusion(data.responseId)?.reason || t('surveys.quality.excludeThis')"
              @click="toggleRowExclusion(data)"
            >
              {{ exclusion(data.responseId) ? t("surveys.excluded") : t("surveys.included") }}
            </button>
            <span
              v-if="exclusion(data.responseId)?.reason"
              class="state-reason"
              :title="exclusion(data.responseId)?.reason"
            >
              {{ exclusion(data.responseId)?.reason }}
            </span>
          </div>
        </template>
      </Column>
      <Column v-if="!isSynthetic" :header="t('surveys.quality.duration')">
        <template #body="{ data }">
          <span class="duration-cell">{{ formatDurationSeconds(data.durationMs) }}</span>
        </template>
      </Column>
      <Column v-if="flaggedRows.length" :header="t('surveys.quality.flagsCol')">
        <template #body="{ data }">
          <div v-if="flagsByRow.get(data.responseId)?.length" class="table-flags">
            <Tag
              v-for="flag in flagsByRow.get(data.responseId)"
              :key="flag"
              :value="flag"
              severity="warn"
            />
          </div>
          <span v-else class="tw:text-muted">—</span>
        </template>
      </Column>
      <Column
        v-for="(variable, index) in dataset.variables"
        :key="variable.id"
        :field="`values.${variable.id}`"
        sortable
      >
        <template #header>
          <span class="col-header-truncate" :title="variable.label">
            {{ shortHeader(variable.label, index) }}
          </span>
        </template>
        <template #body="{ data }">
          <span
            class="cell-truncate"
            :class="{ 'tw:text-muted': data.values[variable.id] == null }"
            :title="cellText(data, variable.id)"
          >
            {{ cellText(data, variable.id) }}
          </span>
        </template>
      </Column>
      <template #empty>{{ t("surveys.noResponses") }}</template>
    </DataTable>

    <Dialog
      :visible="!!detailRow"
      modal
      :header="
        detailRow
          ? t('surveys.quality.detailTitle', { n: recordNumbers.get(detailRow.responseId) ?? '?' })
          : ''
      "
      class="response-detail-dialog"
      @update:visible="(val) => { if (!val) detailRow = null; }"
    >
      <template v-if="detailRow">
        <div class="detail-meta">
          <div>
            <span>{{ t("surveys.quality.submittedAt") }}</span>
            <strong>{{ detailRow.completedAt ? formatSurveyDateTime(detailRow.completedAt) : "—" }}</strong>
          </div>
          <div>
            <span>{{ t("surveys.quality.duration") }}</span>
            <strong>{{ isSynthetic ? "—" : formatDurationSeconds(detailRow.durationMs) }}</strong>
          </div>
          <div>
            <span>{{ t("surveys.quality.sampleStatus") }}</span>
            <Tag
              :value="exclusion(detailRow.responseId) ? t('surveys.excluded') : t('surveys.included')"
              :severity="exclusion(detailRow.responseId) ? 'warn' : 'success'"
            />
          </div>
        </div>
        <div v-if="qualityFlags(detailRow).length" class="detail-flags">
          <Tag
            v-for="flag in qualityFlags(detailRow)"
            :key="flag"
            :value="flag"
            severity="warn"
          />
        </div>
        <dl class="detail-answers">
          <div
            v-for="(variable, index) in dataset.variables"
            :key="variable.id"
            class="detail-answer-row"
          >
            <dt>Q{{ index + 1 }} · {{ variable.label }}</dt>
            <dd :class="{ 'tw:text-muted': detailRow.values[variable.id] == null }">
              {{ cellText(detailRow, variable.id) }}
            </dd>
          </div>
        </dl>
      </template>
      <template #footer>
        <Button
          v-if="detailRow && canWrite && exclusion(detailRow.responseId)"
          :label="t('surveys.quality.restoreThis')"
          :icon="Undo2"
          severity="secondary"
          @click="restore(detailRow.responseId)"
        />
        <Button
          v-else-if="detailRow && canWrite"
          :label="t('surveys.quality.excludeThis')"
          :icon="FilterX"
          severity="secondary"
          @click="openExcludeDialog([detailRow])"
        />
        <Button :label="t('surveys.done')" @click="detailRow = null" />
      </template>
    </Dialog>

    <Dialog
      v-model:visible="excludeOpen"
      modal
      :header="t('surveys.excludeSamples')"
      class="survey-dialog"
    >
      <div class="reason-presets mw-size-sm">
        <Button
          v-for="preset in reasonPresets"
          :key="preset"
          :label="preset"
          severity="secondary"
          variant="outlined"
          @click="reason = preset"
        />
      </div>
      <label class="exclusion-field">
        {{ t("surveys.exclusionReason") }}
        <Textarea v-model="reason" fluid :maxlength="200" rows="3" />
      </label>
      <Message v-if="isSynthetic" severity="info" :closable="false" class="tw:mt-3">
        {{ t("surveys.quality.syntheticExclusionVolatile") }}
      </Message>
      <template #footer>
        <Button :label="t('surveys.cancel')" text severity="secondary" @click="excludeOpen = false" />
        <Button :label="t('surveys.excludeSamples')" :disabled="!reason.trim()" @click="exclude" />
      </template>
    </Dialog>
  </section>
</template>

<style scoped>
.response-table-view {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}
.response-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.response-filters__chips,
.table-flags,
.reason-presets {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.reason-presets {
  margin-bottom: 10px;
}
.duration-cell {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.response-toolbar,
.selection-bar,
.selection-bar__actions,
.exclusion-row {
  display: flex;
  align-items: center;
  gap: 12px;
}
.response-toolbar {
  justify-content: space-between;
}
.response-search {
  position: relative;
  display: flex;
  align-items: center;
  width: min(100%, 24rem);
}
.response-search__icon {
  position: absolute;
  z-index: 1;
  left: 12px;
  pointer-events: none;
  color: var(--color-text-tertiary);
}
.response-search :deep(input) {
  width: 100%;
  padding-left: 36px;
}
.response-count,
.selection-bar span,
.exclusion-row span {
  color: var(--color-text-secondary);
  font-size: var(--font-size-body-sm);
}
.selection-bar {
  justify-content: space-between;
  padding: 12px 16px;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-md);
  background: var(--color-surface-base);
}
.record-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-primary);
  font: inherit;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
}
.record-link:hover {
  background: var(--color-bg-hover);
  color: var(--color-brand-600);
}
.state-cell {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 14rem;
}
.state-reason {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-caption);
  color: var(--color-text-secondary);
}
.state-pill {
  padding: 2px 10px;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-pill);
  background: var(--color-surface-base);
  color: var(--color-success-600);
  font-size: var(--font-size-caption);
  white-space: nowrap;
  cursor: pointer;
}
.state-pill.is-excluded {
  border-color: var(--color-warning-500);
  background: var(--color-warning-surface);
  color: var(--color-warning-700);
}
.state-pill:disabled {
  cursor: default;
  opacity: 0.7;
}
.col-header-truncate {
  display: inline-block;
  max-width: 9rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}
.cell-truncate {
  display: inline-block;
  max-width: 11rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.exclusion-field {
  display: grid;
  gap: 8px;
}
.detail-meta {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--color-surface-muted);
}
.detail-meta > div {
  display: grid;
  gap: 4px;
}
.detail-meta span {
  font-size: var(--font-size-caption);
  color: var(--color-text-tertiary);
}
.detail-meta strong {
  font-size: var(--font-size-body-sm);
  font-variant-numeric: tabular-nums;
}
.detail-flags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}
.detail-answers {
  display: grid;
  gap: 10px;
  margin: 16px 0 0;
  max-height: 50vh;
  overflow-y: auto;
}
.detail-answer-row {
  display: grid;
  gap: 4px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--color-border-subtle);
}
.detail-answer-row dt {
  font-size: var(--font-size-caption);
  color: var(--color-text-secondary);
}
.detail-answer-row dd {
  margin: 0;
  font-size: var(--font-size-body-sm);
  overflow-wrap: anywhere;
}
.response-table-view :deep(.mw-datatable__table-container) {
  overflow-x: auto;
}
.response-table-view :deep(.is-excluded-row) {
  opacity: 0.6;
}
@media (max-width: 767.98px) {
  .response-toolbar {
    align-items: stretch;
    flex-direction: column;
  }
  .response-search {
    width: 100%;
  }
  .detail-meta {
    grid-template-columns: 1fr;
  }
}
</style>
