<script setup lang="ts">
// 研究设计摘要与编辑器：Design 段可直接查看并编辑研究问题、量表构念（题项/计分/反向题）与分析计划。
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ChevronRight, Pencil, Plus, Trash2 } from "lucide-vue-next";
import Button from "@mango-write/ui-vue/components/Button";
import Dialog from "@mango-write/ui-vue/components/Dialog";
import InputNumber from "@mango-write/ui-vue/components/InputNumber";
import InputText from "@mango-write/ui-vue/components/InputText";
import Select from "@mango-write/ui-vue/components/Select";
import Textarea from "@mango-write/ui-vue/components/Textarea";
import type { SurveyDefinition, SurveyResearchDesign } from "../../contracts/index.js";
import {
  AI_GENERATED_SOURCE_ID,
  SURVEY_SOURCE_CATALOG,
  surveySourceState,
  surveyVariablesOf,
} from "../../core/index.js";
import { uid } from "../lib/definition-ops.js";

const props = defineProps<{
  design: SurveyResearchDesign | null;
  definition: SurveyDefinition;
  editable?: boolean;
  layout?: "card" | "sidebar";
}>();
const emit = defineEmits<{
  "update-design": [next: SurveyResearchDesign];
}>();
const { t } = useI18n();
function isLegacyReversedWho5(questionId: string): boolean {
  const q = props.definition.questions.find((item) => item.id === questionId);
  if (!q || (q.type !== "matrix_single" && q.type !== "matrix_multiple")) return false;
  const first = q.columns[0]?.label.trim().toLowerCase() ?? "";
  return first === "所有时间" || first === "all of the time"; // i18n-allow: 匹配历史已冻结旧版 WHO-5 列标签
}

const sources = computed(() => (props.definition.sourceRecords ?? []).filter((record) => record.sourceId !== AI_GENERATED_SOURCE_ID).map((record) => ({
  ...record,
  questionNumber: questionNumbers.value.get(record.questionId),
  legacyWho5Scoring: record.sourceId === "who5-who-1998" && isLegacyReversedWho5(record.questionId),
  source: Object.hasOwn(SURVEY_SOURCE_CATALOG, record.sourceId)
    ? SURVEY_SOURCE_CATALOG[record.sourceId as keyof typeof SURVEY_SOURCE_CATALOG] : null,
  state: surveySourceState(props.definition, record.questionId, record.baselineQuestion),
})));

// 与发布确认同判据：保存试填反馈会在无设计草稿上合成空基底，只看
// researchDesign 存在会把空设计当「已填写」。
const usable = computed(
  () => !!props.design && !!props.design.researchQuestion.trim(),
);

// 题号与大纲同口径：页序展开递增，说明块也占号。
const questionNumbers = computed(() => {
  const numbers = new Map<string, number>();
  let number = 0;
  for (const page of props.definition.pages)
    for (const id of page.questionIds) numbers.set(id, ++number);
  return numbers;
});
const generatedQuestions = computed(() => (props.definition.sourceRecords ?? [])
  .filter((record) => record.sourceId === AI_GENERATED_SOURCE_ID)
  .flatMap((record) => {
    const number = questionNumbers.value.get(record.questionId);
    return number === undefined ? [] : [{ number, state: surveySourceState(props.definition, record.questionId, record.baselineQuestion) }];
  })
  .filter((item) => item.state !== "missing")
  .sort((a, b) => a.number - b.number));

const constructRows = computed(() =>
  (props.design?.constructs ?? []).map((construct) => ({
    id: construct.id,
    label: construct.label,
    numbers: construct.questionIds.flatMap((id) => {
      const number = questionNumbers.value.get(id);
      return number === undefined ? [] : [number];
    }),
    scoring: scoringLine(construct.scoring),
  })),
);
function scoringLine(scoring: SurveyResearchDesign["constructs"][number]["scoring"]) {
  if (!scoring) return t("surveys.designSummary.scoringNone");
  return scoring.method === "mean"
    ? t("surveys.designSummary.scoringMean", { min: scoring.minValid })
    : t("surveys.designSummary.scoringSum", { min: scoring.minValid });
}
function numberList(numbers: number[]) {
  return numbers.join(t("surveys.designSummary.numberSeparator"));
}

interface EditableConstruct {
  id: string;
  label: string;
  definition: string;
  questionIds: string[];
  hasScoring: boolean;
  method: "mean" | "sum";
  minValid: number;
  reverseVariableIds: string[];
}

const editorOpen = ref(false);
const draftQuestion = ref("");
const draftPlan = ref("");
const draftConstructs = ref<EditableConstruct[]>([]);

const numericQuestions = computed(() => {
  const existingIds = new Set(
    draftConstructs.value.flatMap((c) => c.questionIds),
  );
  const result: Array<{ id: string; label: string }> = [];
  for (const page of props.definition.pages) {
    for (const id of page.questionIds) {
      const q = props.definition.questions.find((item) => item.id === id);
      if (!q || q.type === "statement") continue;
      const vars = surveyVariablesOf(q);
      if (
        vars.some((v) => v.kind === "number" || v.kind === "ordinal") ||
        existingIds.has(q.id)
      ) {
        const num = questionNumbers.value.get(q.id);
        result.push({ id: q.id, label: `Q${num ?? "?"} · ${q.title.slice(0, 36)}` });
      }
    }
  }
  return result;
});

function reverseOptionsFor(questionIds: string[]) {
  const opts: Array<{ id: string; label: string }> = [];
  for (const qid of questionIds) {
    const q = props.definition.questions.find((item) => item.id === qid);
    if (!q) continue;
    for (const v of surveyVariablesOf(q)) {
      if (v.kind === "ordinal") {
        opts.push({ id: v.id, label: v.label.slice(0, 40) });
      }
    }
  }
  return opts;
}

const scoringMethodOptions = computed(() => [
  { value: "mean" as const, label: t("surveys.designEditor.scoringMean") },
  { value: "sum" as const, label: t("surveys.designEditor.scoringSum") },
]);

function numericItemCountFor(questionIds: string[]): number {
  let count = 0;
  for (const qid of questionIds) {
    const q = props.definition.questions.find((item) => item.id === qid);
    if (!q) continue;
    count += surveyVariablesOf(q).filter(
      (v) => v.kind === "number" || v.kind === "ordinal",
    ).length;
  }
  return Math.max(1, count);
}

function openEditor() {
  draftQuestion.value = props.design?.researchQuestion ?? "";
  draftPlan.value = props.design?.analysisPlan ?? "";
  draftConstructs.value = (props.design?.constructs ?? []).map((item) => ({
    id: item.id,
    label: item.label,
    definition: item.definition,
    questionIds: [...item.questionIds],
    hasScoring: !!item.scoring,
    method: item.scoring?.method ?? "mean",
    minValid: item.scoring?.minValid ?? 1,
    reverseVariableIds: [...(item.scoring?.reverseVariableIds ?? [])],
  }));
  editorOpen.value = true;
}

function addConstruct() {
  draftConstructs.value.push({
    id: uid("c"),
    label: "",
    definition: "",
    questionIds: [],
    hasScoring: true,
    method: "mean",
    minValid: 2,
    reverseVariableIds: [],
  });
}

function saveEditor() {
  const constructs = draftConstructs.value
    .filter((item) => item.label.trim())
    .map((item) => {
      const validRev = new Set(reverseOptionsFor(item.questionIds).map((o) => o.id));
      const reverseVariableIds = item.reverseVariableIds.filter((id) => validRev.has(id));
      const label = item.label.trim();
      const maxItems = numericItemCountFor(item.questionIds);
      const shouldKeepScoring = item.hasScoring || reverseVariableIds.length > 0 || item.minValid > 1 || item.method === "sum";
      return {
        id: item.id,
        label,
        definition: item.definition.trim() || label,
        questionIds: item.questionIds,
        ...(shouldKeepScoring && item.questionIds.length > 0
          ? {
              scoring: {
                method: item.method,
                minValid: Math.max(1, Math.min(item.minValid || 1, maxItems)),
                reverseVariableIds,
              },
            }
          : {}),
      };
    });
  const next: SurveyResearchDesign = {
    ...(props.design ?? {
      researchQuestion: "",
      population: "",
      recruitment: "",
      constructs: [],
      analysisPlan: "",
      assumptions: [],
      pendingDecisions: [],
    }),
    researchQuestion: draftQuestion.value.trim(),
    analysisPlan: draftPlan.value.trim(),
    constructs,
  };
  emit("update-design", next);
  editorOpen.value = false;
}
</script>
<template>
  <component
    :is="layout === 'sidebar' ? 'section' : 'details'"
    class="design-summary"
    :class="{ 'design-summary--sidebar': layout === 'sidebar' }"
  >
    <header v-if="layout === 'sidebar'" class="design-sidebar-head">
      <span class="summary-title">{{ t("surveys.designSummary.title") }}</span>
      <span v-if="usable" class="summary-state is-ok">{{ t("surveys.designSummary.ready") }}</span>
      <span v-else class="summary-state">{{ t("surveys.designSummary.missing") }}</span>
      <span v-if="editable" class="design-edit-btn mw-size-sm">
        <Button
          :icon="Pencil"
          :label="t('surveys.designEditor.editButton')"
          text
          severity="secondary"
          @click="openEditor"
        />
      </span>
    </header>
    <summary v-else>
      <ChevronRight :size="15" class="summary-chevron" aria-hidden="true" />
      <span class="summary-title">{{ t("surveys.designSummary.title") }}</span>
      <span v-if="usable" class="summary-state is-ok">{{ t("surveys.designSummary.ready") }}</span>
      <span v-else class="summary-state">{{ t("surveys.designSummary.missing") }}</span>
      <Button
        v-if="editable"
        class="design-edit-btn"
        :icon="Pencil"
        :label="t('surveys.designEditor.editButton')"
        text
        severity="secondary"
        @click.stop.prevent="openEditor"
      />
    </summary>
    <p v-if="!usable" class="design-empty">{{ t("surveys.designSummary.empty") }}</p>
    <template v-else>
      <dl class="design-rows">
        <div class="design-row">
          <dt>{{ t("surveys.assistant.question") }}</dt>
          <dd>{{ design!.researchQuestion }}</dd>
        </div>
        <div class="design-row">
          <dt>{{ t("surveys.designSummary.constructsTitle") }}</dt>
          <dd>
            <p v-if="!constructRows.length" class="design-sub">{{ t("surveys.designSummary.constructsEmpty") }}</p>
            <p v-for="row in constructRows" :key="row.id" class="construct-line">
              <span class="construct-label">{{ row.label }}</span>
              <span class="construct-nums">{{
                row.numbers.length
                  ? t("surveys.assistant.questionIndex", { n: numberList(row.numbers) })
                  : t("surveys.assistant.unmapped")
              }}</span>
              <span class="construct-scoring">{{ row.scoring }}</span>
            </p>
          </dd>
        </div>
        <div class="design-row">
          <dt>{{ t("surveys.assistant.analysis") }}</dt>
          <dd>{{ design!.analysisPlan.trim() || t("surveys.designSummary.planEmpty") }}</dd>
        </div>
      </dl>
      <div v-if="design!.pendingDecisions.length" class="design-pending">
        <p class="pending-title">{{ t("surveys.designSummary.pendingTitle") }}</p>
        <p v-for="note in design!.pendingDecisions" :key="note" class="pending-note">{{ note }}</p>
      </div>
    </template>
    <div v-if="sources.length || generatedQuestions.length" class="design-sources">
      <strong>{{ t("surveys.sourceRecord.title") }}</strong>
      <p v-if="generatedQuestions.length" class="generated-source">{{ t("surveys.sourceRecord.generated", { numbers: numberList(generatedQuestions.map((item) => item.number)) }) }}</p>
      <p v-if="generatedQuestions.some((item) => item.state === 'modified')" class="generated-source">{{ t("surveys.sourceRecord.generatedModified") }}</p>
      <div v-for="source in sources" :key="source.questionId + source.sourceId" class="source-record">
        <template v-if="source.source">
          <p>
            <template v-if="source.questionNumber !== undefined">{{ t("surveys.assistant.questionIndex", { n: source.questionNumber }) }} · </template>{{ t(`surveys.sourceRecord.catalog.${source.sourceId}.name`) }}
          </p>
          <p>{{ t(`surveys.sourceRecord.${source.state}`) }}</p>
          <p>{{ t(source.language.startsWith('zh') ? 'surveys.sourceRecord.languageZh' : source.language.startsWith('en') ? 'surveys.sourceRecord.languageEn' : 'surveys.sourceRecord.languageUnknown') }}</p>
          <p>{{ t(`surveys.sourceRecord.catalog.${source.sourceId}.population`) }}</p>
          <p>{{ t(`surveys.sourceRecord.catalog.${source.sourceId}.permission`) }}</p>
          <p>{{ t(source.legacyWho5Scoring ? "surveys.sourceRecord.catalog.who5-who-1998.scoringLegacy" : `surveys.sourceRecord.catalog.${source.sourceId}.scoring`) }}</p>
          <p>{{ t(`surveys.sourceRecord.catalog.${source.sourceId}.evidence`) }}</p>
          <p><a :href="source.source.sourceUrl" target="_blank" rel="noopener noreferrer">{{ t("surveys.sourceRecord.original") }}</a> ·
            <a :href="source.source.evidenceUrl" target="_blank" rel="noopener noreferrer">{{ t("surveys.sourceRecord.evidenceLink") }}</a></p>
        </template>
        <p v-else>{{ t("surveys.sourceRecord.unknown", { id: source.sourceId }) }}</p>
      </div>
    </div>
  </component>
  <Dialog
    v-model:visible="editorOpen"
    modal
    size="md"
    :header="t('surveys.designEditor.dialogTitle')"
    class="design-editor-dialog"
  >
    <div class="design-editor">
      <label class="design-field">
        <span>{{ t("surveys.designEditor.researchQuestion") }}</span>
        <Textarea
          v-model="draftQuestion"
          rows="2"
          fluid
          :placeholder="t('surveys.designEditor.researchQuestionPlaceholder')"
        />
      </label>
      <section class="design-constructs">
        <header class="design-constructs__head">
          <div>
            <strong>{{ t("surveys.designEditor.constructsTitle") }}</strong>
            <p class="tw:text-muted tw:text-xs">{{ t("surveys.designEditor.constructsHint") }}</p>
          </div>
          <Button
            :icon="Plus"
            :label="t('surveys.designEditor.addConstruct')"
            severity="secondary"
            variant="outlined"
            @click="addConstruct"
          />
        </header>
        <div
          v-for="(construct, idx) in draftConstructs"
          :key="construct.id"
          class="construct-card"
        >
          <div class="construct-card__top">
            <InputText
              v-model="construct.label"
              fluid
              :placeholder="t('surveys.designEditor.constructNamePlaceholder')"
              :aria-label="t('surveys.designEditor.constructName')"
            />
            <Button
              :icon="Trash2"
              text
              severity="danger"
              :aria-label="t('surveys.designEditor.removeConstruct')"
              @click="draftConstructs.splice(idx, 1)"
            />
          </div>
          <label class="design-field">
            <span>{{ t("surveys.designEditor.constructQuestions") }}</span>
            <Select
              v-model="construct.questionIds"
              :options="numericQuestions"
              option-label="label"
              option-value="id"
              multiple
              fluid
            />
          </label>
          <div class="construct-card__scoring">
            <label class="design-field">
              <span>{{ t("surveys.designEditor.scoringMethod") }}</span>
              <Select
                v-model="construct.method"
                :options="scoringMethodOptions"
                option-label="label"
                option-value="value"
                fluid
              />
            </label>
            <label class="design-field">
              <span>{{ t("surveys.designEditor.minValid") }}</span>
              <InputNumber
                v-model="construct.minValid"
                :min="1"
                :max="numericItemCountFor(construct.questionIds)"
                fluid
              />
            </label>
          </div>
          <label v-if="reverseOptionsFor(construct.questionIds).length" class="design-field">
            <span>{{ t("surveys.designEditor.reverseQuestions") }}</span>
            <Select
              v-model="construct.reverseVariableIds"
              :options="reverseOptionsFor(construct.questionIds)"
              option-label="label"
              option-value="id"
              multiple
              fluid
            />
          </label>
        </div>
      </section>
      <label class="design-field">
        <span>{{ t("surveys.designEditor.analysisPlan") }}</span>
        <Textarea
          v-model="draftPlan"
          rows="2"
          fluid
          :placeholder="t('surveys.designEditor.analysisPlanPlaceholder')"
        />
      </label>
    </div>
    <template #footer>
      <Button :label="t('surveys.cancel')" text severity="secondary" @click="editorOpen = false" />
      <Button :label="t('surveys.designEditor.save')" @click="saveEditor" />
    </template>
  </Dialog>
</template>
<style scoped>
.design-summary {
  width: 100%;
  max-width: 48rem;
  margin-inline: auto;
  box-sizing: border-box;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
  background: var(--elevation-2-surface);
  box-shadow: var(--elevation-2-shadow);
  padding: 0.75rem 1rem;
  font-size: 0.85rem;
}
.design-summary--sidebar {
  max-width: none;
  margin: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  padding: 10px 12px 16px;
  font-size: var(--font-size-body-sm);
}
.design-sidebar-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--color-border-subtle);
}
.design-summary--sidebar .design-rows {
  margin-top: 10px;
  gap: 12px;
}
.design-summary--sidebar .design-row {
  grid-template-columns: minmax(0, 1fr);
  gap: 3px;
}
.design-summary--sidebar .design-row dt {
  font-size: var(--font-size-caption);
  font-weight: 600;
}
.design-summary summary {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  cursor: pointer;
  list-style: none;
}
.design-summary summary::-webkit-details-marker {
  display: none;
}
.summary-chevron {
  flex: none;
  color: var(--color-text-tertiary);
  transition: transform var(--motion-duration-fast, 120ms) var(--motion-ease-standard, ease);
}
.design-summary[open] .summary-chevron {
  transform: rotate(90deg);
}
.design-edit-btn {
  margin-left: auto;
}
.design-editor {
  display: grid;
  gap: 16px;
}
.design-field {
  display: grid;
  gap: 6px;
  font-size: var(--font-size-body-sm);
  font-weight: 500;
}
.design-constructs {
  display: grid;
  gap: 12px;
}
.design-constructs__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.design-constructs__head p {
  margin: 4px 0 0;
}
.construct-card {
  display: grid;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-md);
  background: var(--color-surface-muted);
}
.construct-card__top {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
}
.construct-card__scoring {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.summary-title {
  font-weight: 600;
  color: var(--color-text-primary);
}
.summary-state {
  font-size: 0.78rem;
  color: var(--color-text-tertiary);
}
.summary-state.is-ok {
  color: var(--color-success-600);
}
.design-empty {
  margin: 0.6rem 0 0;
  color: var(--color-text-tertiary);
  line-height: 1.6;
}
.design-sources { display: grid; gap: 0.5rem; margin-top: 0.75rem; padding-top: 0.75rem; border-top: 1px solid var(--color-border-subtle); }
.source-record { display: grid; gap: 0.35rem; color: var(--color-text-secondary); }
.source-record p { margin: 0; line-height: 1.5; overflow-wrap: anywhere; }
.generated-source { margin: 0; color: var(--color-text-secondary); line-height: 1.5; overflow-wrap: anywhere; }
.design-rows {
  margin: 0.6rem 0 0;
  display: grid;
  gap: 0.6rem;
}
.design-row {
  display: grid;
  grid-template-columns: minmax(5rem, auto) minmax(0, 1fr);
  gap: 0.25rem 0.75rem;
  align-items: baseline;
}
.design-row dt {
  color: var(--color-text-tertiary);
  white-space: nowrap;
}
.design-row dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.design-sub {
  margin: 0;
  color: var(--color-text-tertiary);
}
.construct-line {
  margin: 0 0 0.2rem;
}
.construct-label {
  font-weight: 600;
}
.construct-nums {
  margin-left: 0.4rem;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}
.construct-scoring {
  display: block;
  font-size: 0.78rem;
  color: var(--color-text-tertiary);
}
.design-pending {
  margin-top: 0.6rem;
  padding-top: 0.6rem;
  border-top: 1px solid var(--color-border-subtle);
}
.pending-title {
  margin: 0;
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--color-warning-600);
}
.pending-note {
  margin: 0.2rem 0 0;
  color: var(--color-text-secondary);
  overflow-wrap: anywhere;
}
@media (max-width: 767.98px) {
  .design-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
