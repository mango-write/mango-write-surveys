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
import { detectRowQualityFlags } from "../lib/quality.js";

const props = defineProps<{
  dataset: SurveyDataset;
  exclusions: SurveySampleExclusion[];
  canWrite: boolean;
  isSynthetic?: boolean;
  initialFilter?: "all" | "flagged" | "valid" | "excluded";
  missingQuestionFilter?: { questionId: string; title: string } | null;
  subsetFilter?: { label: string; responseIds: string[] } | null;
}>();
const emit = defineEmits<{
  "update:exclusions": [items: SurveySampleExclusion[]];
  "consume-initial-filter": [];
  "clear-missing-filter": [];
  "clear-subset-filter": [];
  "back-to-question": [questionId: string];
  "back-to-summary": [];
}>();
const { t } = useI18n();
const search = ref("");
const first = ref(0);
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
const rowsPerPage = 20;
const detailRow = ref<SurveyDatasetRow | null>(null);
const dialogTriggerEl = ref<HTMLElement | null>(null);
const detailActionRef = ref<HTMLElement | null>(null);

const dialogVisible = computed(() => Boolean(detailRow.value) || excludeOpen.value);
const isDetailExcludeStep = computed(() => Boolean(detailRow.value && excludeOpen.value));
const dialogHeader = computed(() => {
  if (excludeOpen.value) return t("surveys.excludeSamples");
  if (detailRow.value) {
    return t("surveys.quality.detailTitle", {
      n: recordNumbers.value.get(detailRow.value.responseId) ?? "?",
    });
  }
  return "";
});

const recordNumbers = computed(
  () => new Map(props.dataset.rows.map((row, index) => [row.responseId, index + 1])),
);

function qualityFlags(row: SurveyDatasetRow): string[] {
  return detectRowQualityFlags(props.dataset, row, Boolean(props.isSynthetic)).map((flag) =>
    t(flag === "fast" ? "surveys.quality.flagFast" : "surveys.quality.flagStraightline"),
  );
}
function autoFlagReason(row: SurveyDatasetRow): string {
  return detectRowQualityFlags(props.dataset, row, Boolean(props.isSynthetic))
    .map((flag) =>
      t(flag === "fast" ? "surveys.quality.reasonPresets.fast" : "surveys.quality.reasonPresets.straightline"),
    )
    .join(" / ");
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

const missingFilterVars = computed(() => {
  const filter = props.missingQuestionFilter;
  if (!filter) return [];
  return props.dataset.variables.filter(
    (v) => v.id === filter.questionId || v.id.startsWith(`${filter.questionId}.`),
  );
});

function isRowUnansweredForFilter(row: SurveyDatasetRow): boolean {
  const vars = missingFilterVars.value;
  if (!vars.length) return false;
  if (vars.every((v) => row.missing[v.id] === "not_displayed")) return false;
  return vars.every((v) => {
    if (row.missing[v.id] === "not_displayed") return true;
    if (row.missing[v.id] === "unanswered") return true;
    const val = row.values[v.id];
    if (val === undefined || val === null) return true;
    if (Array.isArray(val)) return val.length === 0;
    if (typeof val === "string") return val.trim().length === 0;
    return false;
  });
}

const subsetIdSet = computed(() =>
  props.subsetFilter ? new Set(props.subsetFilter.responseIds) : null,
);

const tableRows = computed(() =>
  searchMatchedRows.value.filter((row) => {
    const isExcluded = !!exclusion(row.responseId);
    const hasFlags = (flagsByRow.value.get(row.responseId)?.length ?? 0) > 0;
    if (subsetIdSet.value && !subsetIdSet.value.has(row.responseId)) return false;
    if (props.missingQuestionFilter) {
      if (isExcluded || !isRowUnansweredForFilter(row)) return false;
    }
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
function openDetailDialog(row: SurveyDatasetRow, event?: Event) {
  dialogTriggerEl.value =
    (event?.currentTarget as HTMLElement | null) ??
    (typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null);
  detailRow.value = row;
  excludeOpen.value = false;
  excludeTargets.value = [];
  reason.value = "";
}
function openExcludeDialog(targets: SurveyDatasetRow[], event?: Event) {
  if (!detailRow.value) {
    dialogTriggerEl.value =
      (event?.currentTarget as HTMLElement | null) ??
      (typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null);
  }
  excludeTargets.value = targets;
  reason.value = "";
  excludeOpen.value = true;
}
function focusDetailAction() {
  void nextTick(() => {
    const btn = detailActionRef.value?.querySelector<HTMLElement>("button:not(:disabled)");
    btn?.focus();
  });
}
function backToDetail() {
  excludeOpen.value = false;
  excludeTargets.value = [];
  reason.value = "";
  focusDetailAction();
}
function closeDialog() {
  excludeOpen.value = false;
  excludeTargets.value = [];
  reason.value = "";
  detailRow.value = null;
}
function onDialogKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && isDetailExcludeStep.value) {
    event.preventDefault();
    event.stopPropagation();
    backToDetail();
  }
}
function onDialogHide() {
  const trigger = dialogTriggerEl.value;
  dialogTriggerEl.value = null;
  if (trigger && trigger.isConnected) {
    void nextTick(() => {
      if (
        trigger.isConnected &&
        (document.activeElement === document.body ||
          document.activeElement === null ||
          document.activeElement === trigger)
      ) {
        trigger.focus();
      }
    });
  }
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
  if (detailRow.value) focusDetailAction();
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
function excludeFlaggedInstant(targets: SurveyDatasetRow[]) {
  if (!props.canWrite || !targets.length) return;
  const next = [...props.exclusions];
  for (const row of targets) {
    if (!next.some((item) => item.responseId === row.responseId)) {
      next.push({ responseId: row.responseId, reason: autoFlagReason(row) });
    }
  }
  emit("update:exclusions", next);
}
function excludeSingleRow(row: SurveyDatasetRow, event?: Event) {
  if (!props.canWrite) return;
  const autoReason = autoFlagReason(row);
  if (autoReason) {
    excludeFlaggedInstant([row]);
    return;
  }
  openExcludeDialog([row], event);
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
    <!-- 单行等高工具条：勾选行时原地切换为批量操作，避免把表格往下推造成布局跳动。 -->
    <div v-if="selectedRows.length" class="response-bar response-bar--selecting mw-toolbar mw-size-sm">
      <div class="response-bar__left">
        <span class="response-bar__selected">{{ t("surveys.selectedCount", { n: selectedRows.length }) }}</span>
        <Button
          :label="t('surveys.cancel')"
          severity="secondary"
          variant="text"
          @click="selectedRows = []"
        />
      </div>
      <div class="selection-bar__actions">
        <Button
          v-if="selectedIncluded.length"
          :label="t('surveys.excludeSelected', { n: selectedIncluded.length })"
          :icon="FilterX"
          severity="secondary"
          :disabled="!canWrite"
          @click="openExcludeDialog(selectedIncluded, $event)"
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
    <div v-else class="response-bar mw-toolbar mw-size-sm">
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
          v-tooltip.bottom="isSynthetic ? t('surveys.quality.syntheticExclusionVolatile') : null"
          @click="quickFilter = 'excluded'; first = 0"
        />
        <Button
          v-if="canWrite && unexcludedFlaggedRows.length"
          :label="t('surveys.quality.excludeFlagged', { n: unexcludedFlaggedRows.length })"
          :icon="FilterX"
          severity="warn"
          variant="outlined"
          @click="excludeFlaggedInstant(unexcludedFlaggedRows)"
        />
      </div>
      <label class="response-search">
        <Search class="response-search__icon" :size="15" aria-hidden="true" />
        <InputText
          v-model="search"
          class="response-search__input"
          :placeholder="t('surveys.searchData')"
          :aria-label="t('surveys.searchData')"
        />
      </label>
    </div>
    <div v-if="subsetFilter" class="missing-filter-banner mw-size-sm" role="status">
      <span>
        {{
          t("surveys.report.subsetFilterBanner", {
            label: subsetFilter.label,
            n: tableRows.length,
          })
        }}
      </span>
      <div class="missing-filter-banner__actions">
        <Button
          severity="secondary"
          variant="text"
          :label="t('surveys.report.backToBoard')"
          @click="emit('back-to-summary')"
        />
        <Button
          severity="secondary"
          variant="text"
          :label="t('surveys.report.clearFilter')"
          @click="emit('clear-subset-filter')"
        />
      </div>
    </div>
    <div v-else-if="missingQuestionFilter" class="missing-filter-banner mw-size-sm" role="status">
      <span>
        {{
          t("surveys.report.missingFilterBanner", {
            title: missingQuestionFilter.title,
            n: tableRows.length,
          })
        }}
      </span>
      <div class="missing-filter-banner__actions">
        <Button
          severity="secondary"
          variant="text"
          :label="t('surveys.report.backToQuestion')"
          @click="emit('back-to-question', missingQuestionFilter.questionId)"
        />
        <Button
          severity="secondary"
          variant="text"
          :label="t('surveys.report.clearFilter')"
          @click="emit('clear-missing-filter')"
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
            @click="openDetailDialog(data, $event)"
          >
            <Eye :size="13" aria-hidden="true" />
            <span>{{ t("surveys.responseRecord", { n: recordNumbers.get(data.responseId) }) }}</span>
          </button>
        </template>
      </Column>
      <Column :header="t('surveys.sampleState')" frozen>
        <template #body="{ data }">
          <div class="state-cell">
            <template v-if="exclusion(data.responseId)">
              <span class="state-badge state-badge--excluded">{{ t("surveys.excluded") }}</span>
              <span
                v-if="exclusion(data.responseId)?.reason"
                class="state-reason"
                :title="exclusion(data.responseId)?.reason"
              >
                {{ exclusion(data.responseId)?.reason }}
              </span>
              <button
                v-if="canWrite"
                type="button"
                class="state-action"
                :aria-label="t('surveys.restoreSample')"
                @click="restore(data.responseId)"
              >
                {{ t("surveys.quality.restoreAction") }}
              </button>
            </template>
            <template v-else>
              <span class="state-badge state-badge--valid">{{ t("surveys.included") }}</span>
              <button
                v-if="canWrite"
                type="button"
                class="state-action"
                :aria-label="t('surveys.quality.excludeThis')"
                @click="excludeSingleRow(data, $event)"
              >
                {{ t("surveys.quality.excludeAction") }}
              </button>
            </template>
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
      :visible="dialogVisible"
      modal
      :header="dialogHeader"
      :can-back="isDetailExcludeStep"
      :back-label="t('surveys.quality.backToDetail')"
      :close-on-escape="!isDetailExcludeStep"
      :class="excludeOpen ? 'survey-dialog' : 'response-detail-dialog'"
      @back="backToDetail"
      @keydown="onDialogKeydown"
      @hide="onDialogHide"
      @update:visible="(val) => { if (!val) closeDialog(); }"
    >
      <template v-if="excludeOpen">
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
      </template>
      <template v-else-if="detailRow">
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
        <template v-if="excludeOpen">
          <Button
            v-if="detailRow"
            :label="t('surveys.quality.backToDetail')"
            text
            severity="secondary"
            @click="backToDetail"
          />
          <Button
            v-else
            :label="t('surveys.cancel')"
            text
            severity="secondary"
            @click="closeDialog"
          />
          <Button :label="t('surveys.excludeSamples')" :disabled="!reason.trim()" @click="exclude" />
        </template>
        <div v-else-if="detailRow" ref="detailActionRef" class="detail-footer-actions">
          <Button
            v-if="canWrite && exclusion(detailRow.responseId)"
            :label="t('surveys.quality.restoreThis')"
            :icon="Undo2"
            severity="secondary"
            @click="restore(detailRow.responseId)"
          />
          <Button
            v-else-if="canWrite"
            :label="t('surveys.quality.excludeThis')"
            :icon="FilterX"
            severity="secondary"
            @click="openExcludeDialog([detailRow])"
          />
          <Button :label="t('surveys.done')" @click="closeDialog" />
        </div>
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
.missing-filter-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 6px 12px;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-md);
  background: var(--color-bg-soft);
  color: var(--color-text-secondary);
  font-size: var(--font-size-body-sm);
}
.missing-filter-banner__actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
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
.response-bar,
.response-bar__left,
.selection-bar__actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.response-bar {
  justify-content: space-between;
  flex-wrap: wrap;
  min-height: 36px;
}
.response-bar--selecting {
  padding: 0 10px;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-md);
  background: var(--color-surface-base);
}
.response-search {
  position: relative;
  isolation: isolate;
  display: flex;
  align-items: center;
  width: min(100%, 16rem);
}
.response-search__icon {
  position: absolute;
  z-index: var(--z-raised);
  left: 10px;
  pointer-events: none;
  color: var(--color-text-tertiary);
}
.response-search .response-search__input {
  width: 100%;
  padding-left: 32px;
}
.response-bar__selected {
  color: var(--color-text-secondary);
  font-size: var(--font-size-body-sm);
  font-variant-numeric: tabular-nums;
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
.state-badge {
  font-size: var(--font-size-caption);
  font-weight: 500;
  white-space: nowrap;
}
.state-badge--valid {
  color: var(--color-success-600);
}
.state-badge--excluded {
  color: var(--warning-text);
}
.state-action {
  padding: 2px 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-secondary);
  font-size: var(--font-size-caption);
  white-space: nowrap;
  cursor: pointer;
}
.record-link:focus-visible,
.state-action:focus-visible {
  outline: var(--focus-width) solid var(--focus-color);
  outline-offset: var(--focus-offset);
}
@media (pointer: coarse) {
  .record-link,
  .state-action {
    min-height: var(--hit-min);
  }
}
.state-action:hover {
  background: var(--color-bg-hover);
  color: var(--color-text-primary);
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
.detail-footer-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.detail-meta {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--fill-subtle);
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
.response-table-view :deep(.is-excluded-row) {
  opacity: 0.6;
}
@media (max-width: 767.98px) {
  .response-search {
    width: 100%;
  }
  .detail-meta {
    grid-template-columns: 1fr;
  }
}
</style>
