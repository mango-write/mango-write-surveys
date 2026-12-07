<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowUpRight, BarChart3 } from "lucide-vue-next";
import Button from "@mango-write/ui-vue/components/Button";
import Message from "@mango-write/ui-vue/components/Message";
import {
  formatDurationSeconds,
  type SurveyDataset,
  type SurveySampleExclusion,
} from "../lib/dataset.js";
import {
  summarizeDataset,
  type ChoiceSummary,
  type DateSummary,
  type MatrixSummary,
  type NpsSummary,
  type NumberSummary,
  type OrdinalSummary,
  type QuestionSummary,
  type RankingSummary,
  type TextSummary,
} from "../lib/summary.js";
import SurveySummaryBars from "./SurveySummaryBars.vue";
import SurveyTextWordCloud from "./SurveyTextWordCloud.vue";

const TEXT_DEFAULT_VISIBLE = 10;
const TEXT_MAX_VISIBLE = 200;
const TEXT_CLIP = 140;
const MATRIX_TEXT_VISIBLE = 5;
const props = defineProps<{
  dataset: SurveyDataset;
  revisionNumber: number | null;
  exclusions?: SurveySampleExclusion[];
  startedCount?: number;
  canAnalyze?: boolean;
  isSynthetic?: boolean;
}>();
const emit = defineEmits<{
  "inspect-responses": [];
  "analyze-variable": [variableId: string];
}>();
const { locale, t } = useI18n();
const expanded = ref(new Set<string>());
const excludedSet = computed(
  () => new Set((props.exclusions ?? []).map((item) => item.responseId)),
);
const activeDataset = computed<SurveyDataset>(() => {
  if (!excludedSet.value.size) return props.dataset;
  const rows = props.dataset.rows.filter((row) => !excludedSet.value.has(row.responseId));
  return { ...props.dataset, rows, responseCount: rows.length };
});
const qualityStats = computed(() => {
  const total = props.dataset.responseCount;
  const excluded = excludedSet.value.size;
  const valid = Math.max(0, total - excluded);
  const validRate = total > 0 ? Math.round((valid / total) * 100) : 0;
  const durations = props.isSynthetic
    ? []
    : activeDataset.value.rows
        .map((row) => row.durationMs)
        .filter((ms): ms is number => typeof ms === "number" && Number.isFinite(ms))
        .sort((a, b) => a - b);
  const mid = Math.floor(durations.length / 2);
  const medianMs = durations.length
    ? durations.length % 2 === 1
      ? durations[mid]
      : (durations[mid - 1]! + durations[mid]!) / 2
    : undefined;
  const questionCount = Object.keys(props.dataset.questionTypes ?? {}).length || props.dataset.variables.length;
  const fastCount =
    !props.isSynthetic && questionCount >= 5
      ? activeDataset.value.rows.filter(
          (row) => typeof row.durationMs === "number" && row.durationMs < 15_000,
        ).length
      : 0;
  const ordinalVars = props.dataset.variables.filter((v) => v.kind === "ordinal");
  const straightlineCount =
    ordinalVars.length >= 3
      ? activeDataset.value.rows.filter((row) => {
          const vals = ordinalVars
            .map((v) => row.values[v.id])
            .filter((v): v is number => typeof v === "number");
          return vals.length >= 3 && new Set(vals).size === 1;
        }).length
      : 0;
  return {
    total,
    valid,
    excluded,
    completionRate: validRate,
    medianDuration: formatDurationSeconds(medianMs),
    fastCount,
    straightlineCount,
  };
});
function analyzableVariableId(summary: QuestionSummary): string | null {
  if (summary.view === "text" || summary.view === "date") return null;
  const match = props.dataset.variables.find(
    (v) =>
      (v.id === summary.questionId || v.id.startsWith(`${summary.questionId}.`)) &&
      v.kind !== "text" &&
      v.kind !== "date",
  );
  return match?.id ?? null;
}
function toggleExpanded(questionId: string) {
  const next = new Set(expanded.value);
  if (!next.delete(questionId)) next.add(questionId);
  expanded.value = next;
}
interface CardModel {
  summary: QuestionSummary;
  choice: ChoiceSummary | null;
  ordinal: OrdinalSummary | null;
  nps: NpsSummary | null;
  number: NumberSummary | null;
  list: TextSummary | DateSummary | null;
  ranking: RankingSummary | null;
  matrix: MatrixSummary | null;
  visibleCount: number;
  expandable: boolean;
  capped: boolean;
  wide: boolean;
}
const cards = computed<CardModel[]>(() =>
  summarizeDataset(activeDataset.value).map((summary) => {
    const entries = summary.view === "text" || summary.view === "date" ? summary.entries : [];
    const expandable = entries.length > TEXT_DEFAULT_VISIBLE;
    const open = expanded.value.has(summary.questionId);
    return {
      summary,
      choice: summary.view === "choice" ? summary : null,
      ordinal: summary.view === "ordinal" ? summary : null,
      nps: summary.view === "nps" ? summary : null,
      number: summary.view === "number" ? summary : null,
      list: summary.view === "text" || summary.view === "date" ? summary : null,
      ranking: summary.view === "ranking" ? summary : null,
      matrix: summary.view === "matrix" ? summary : null,
      visibleCount: !expandable ? entries.length : open ? Math.min(entries.length, TEXT_MAX_VISIBLE) : TEXT_DEFAULT_VISIBLE,
      expandable,
      capped: open && entries.length > TEXT_MAX_VISIBLE,
      wide: summary.view === "matrix" || summary.view === "text",
    };
  }),
);
function kindLabel(card: CardModel): string {
  const { summary } = card;
  if (summary.questionType) return t(`surveys.type.${summary.questionType}`);
  switch (summary.view) {
    case "choice": return t(summary.multi ? "surveys.summary.kindMulti" : "surveys.summary.kindChoice");
    case "ordinal": return t("surveys.summary.kindScale");
    case "nps": return t("surveys.summary.kindNps");
    case "number": return t("surveys.summary.kindNumber");
    case "text": return t("surveys.summary.kindText");
    case "date": return t("surveys.summary.kindDate");
    case "ranking": return t("surveys.summary.kindRanking");
    case "matrix":
      return t(`surveys.type.${summary.rowView === "multi" ? "matrix_multiple" : summary.rowView === "text" ? "matrix_text" : "matrix_single"}`);
  }
}
function metric(card: CardModel): { label: string; value: string } | null {
  if (card.ordinal?.mean !== null && card.ordinal?.mean !== undefined) {
    return { label: t("surveys.stat.mean"), value: meanText(card.ordinal.mean) };
  }
  if (card.nps) return { label: "NPS", value: String(card.nps.netPercent) };
  if (card.number?.mean !== null && card.number?.mean !== undefined) {
    return { label: t("surveys.stat.mean"), value: meanText(card.number.mean) };
  }
  return null;
}
function meanText(value: number): string {
  return Number(value.toFixed(2)).toLocaleString("en-US", { useGrouping: false });
}
function percentText(count: number, base: number): string {
  if (!base) return "0%";
  const percent = Math.round((count / base) * 1000) / 10;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(1)}%`;
}
function truncate(text: string): string {
  return text.length > TEXT_CLIP ? `${text.slice(0, TEXT_CLIP)}…` : text;
}
</script>

<template>
  <section class="response-summary">
    <div v-if="!dataset.responseCount" class="summary-empty tw:text-muted">
      <BarChart3 aria-hidden="true" />
      <p>{{ t("surveys.summary.empty") }}</p>
      <p class="tw:text-sm">{{ t("surveys.summary.emptyHint") }}</p>
    </div>
    <template v-else>
      <dl class="quality-strip">
        <div class="quality-kpi">
          <dt>{{ t("surveys.quality.totalResponses") }}</dt>
          <dd>{{ qualityStats.total }}</dd>
        </div>
        <div class="quality-kpi">
          <dt>{{ t("surveys.quality.validResponses") }}</dt>
          <dd>{{ qualityStats.valid }}</dd>
        </div>
        <div class="quality-kpi">
          <dt>{{ t("surveys.quality.completionRate") }}</dt>
          <dd>{{ qualityStats.completionRate }}%</dd>
        </div>
        <div class="quality-kpi">
          <dt>{{ t("surveys.quality.medianDuration") }}</dt>
          <dd>{{ qualityStats.medianDuration }}</dd>
        </div>
      </dl>
      <Message v-if="qualityStats.excluded > 0" severity="info" :closable="false">
        {{
          t("surveys.quality.activeSampleHint", {
            valid: qualityStats.valid,
            total: qualityStats.total,
            excluded: qualityStats.excluded,
          })
        }}
      </Message>
      <Message
        v-if="qualityStats.fastCount > 0 || qualityStats.straightlineCount > 0"
        severity="warn"
        :closable="false"
      >
        <div class="quality-alert">
          <span>
            {{
              [
                qualityStats.fastCount > 0
                  ? t("surveys.quality.alertFast", { n: qualityStats.fastCount })
                  : "",
                qualityStats.straightlineCount > 0
                  ? t("surveys.quality.alertStraightline", { n: qualityStats.straightlineCount })
                  : "",
              ]
                .filter(Boolean)
                .join(" ")
            }}
          </span>
          <Button
            :label="t('surveys.quality.goInspect')"
            text
            severity="warn"
            @click="emit('inspect-responses')"
          />
        </div>
      </Message>
      <div class="summary-grid">
      <article
        v-for="card in cards"
        :id="`survey-summary-${card.summary.questionId}`"
        :key="card.summary.questionId"
        class="summary-card"
        :class="{ 'is-wide': card.wide }"
      >
        <header class="summary-head">
          <div class="summary-heading">
            <h3 class="summary-title">{{ card.summary.title }}</h3>
            <div class="summary-meta">
              <span class="summary-kind">{{ kindLabel(card) }}</span>
              <span v-if="card.summary.inferred" class="summary-kind summary-kind--inferred">
                {{ t("surveys.summary.inferredShape") }}
              </span>
              <span>{{ t("surveys.summary.answered", { n: card.summary.answered, total: activeDataset.responseCount }) }}</span>
              <span v-if="card.summary.unanswered" class="summary-missing">
                {{ t("surveys.summary.missingOnly", { n: card.summary.unanswered }) }}
              </span>
            </div>
          </div>
          <div class="summary-head-right mw-size-sm">
            <div v-if="metric(card)" class="summary-metric">
              <strong>{{ metric(card)!.value }}</strong>
              <span>{{ metric(card)!.label }}</span>
            </div>
            <Button
              v-if="canAnalyze && analyzableVariableId(card.summary)"
              :label="t('surveys.quality.analyzeVariable')"
              :icon="ArrowUpRight"
              text
              severity="secondary"
              @click="emit('analyze-variable', analyzableVariableId(card.summary)!)"
            />
          </div>
        </header>

        <template v-if="card.choice">
          <p v-if="card.choice.multi" class="summary-hint">{{ t("surveys.summary.multiHint") }}</p>
          <SurveySummaryBars :buckets="card.choice.options" :base="card.choice.answered" color-mode="categorical" />
        </template>
        <SurveySummaryBars v-else-if="card.ordinal" :buckets="card.ordinal.buckets" :base="card.ordinal.answered" />

        <template v-else-if="card.nps">
          <dl class="nps-segments">
            <div class="nps-segment nps-segment--detractor">
              <dt>{{ t("surveys.summary.detractors") }}</dt>
              <dd>{{ card.nps.detractors }} · {{ percentText(card.nps.detractors, card.nps.answered) }}</dd>
            </div>
            <div class="nps-segment nps-segment--passive">
              <dt>{{ t("surveys.summary.passives") }}</dt>
              <dd>{{ card.nps.passives }} · {{ percentText(card.nps.passives, card.nps.answered) }}</dd>
            </div>
            <div class="nps-segment nps-segment--promoter">
              <dt>{{ t("surveys.summary.promoters") }}</dt>
              <dd>{{ card.nps.promoters }} · {{ percentText(card.nps.promoters, card.nps.answered) }}</dd>
            </div>
          </dl>
          <details class="nps-distribution">
            <summary>{{ t("surveys.summary.scoreDistribution") }}</summary>
            <SurveySummaryBars :buckets="card.nps.buckets" :base="card.nps.answered" />
          </details>
        </template>

        <template v-else-if="card.number">
          <dl class="number-stats">
            <div><dt>{{ t("surveys.minimum") }}</dt><dd>{{ card.number.min }}</dd></div>
            <div><dt>{{ t("surveys.maximum") }}</dt><dd>{{ card.number.max }}</dd></div>
          </dl>
          <SurveySummaryBars :buckets="card.number.buckets" :base="card.number.answered" />
        </template>

        <template v-else-if="card.list">
          <SurveyTextWordCloud v-if="card.summary.view === 'text'" :entries="card.list.entries" :locale="locale" />
          <ul class="text-entries">
            <li v-for="entry in card.list.entries.slice(0, card.visibleCount)" :key="entry.text">
              <span class="text-entry-body" :title="entry.text">{{ truncate(entry.text) }}</span>
              <span v-if="entry.count > 1" class="text-entry-count">×{{ entry.count }}</span>
            </li>
            <li v-if="!card.list.entries.length" class="tw:text-muted">{{ t("surveys.summary.noAnswers") }}</li>
          </ul>
          <div v-if="card.expandable" class="text-more">
            <p v-if="card.capped" class="tw:text-muted tw:text-sm">{{ t("surveys.summary.textCapped", { n: TEXT_MAX_VISIBLE }) }}</p>
            <Button
              variant="text"
              severity="secondary"
              :label="expanded.has(card.summary.questionId)
                ? t('surveys.summary.textCollapse')
                : t('surveys.summary.textExpand', { n: card.list.entries.length - card.visibleCount })"
              @click="toggleExpanded(card.summary.questionId)"
            />
          </div>
        </template>

        <template v-else-if="card.ranking">
          <p class="summary-section-label">{{ t("surveys.summary.averageRank") }}</p>
          <ol class="ranking-averages">
            <li v-for="item in card.ranking.items" :key="item.id">
              <span class="rank-badge">{{ item.averageRank === null ? "–" : meanText(item.averageRank) }}</span>
              <span class="rank-label">{{ item.label }}</span>
            </li>
          </ol>
        </template>

        <template v-else-if="card.matrix">
          <div v-for="row in card.matrix.rows" :key="row.id" class="matrix-row-group">
            <h4 class="matrix-row-label">{{ row.label }}</h4>
            <template v-if="row.summary.view === 'text'">
              <ul class="text-entries text-entries--compact">
                <li v-for="entry in row.summary.entries.slice(0, MATRIX_TEXT_VISIBLE)" :key="entry.text">
                  <span class="text-entry-body" :title="entry.text">{{ truncate(entry.text) }}</span>
                  <span v-if="entry.count > 1" class="text-entry-count">×{{ entry.count }}</span>
                </li>
                <li v-if="!row.summary.entries.length" class="tw:text-muted">{{ t("surveys.summary.noAnswers") }}</li>
              </ul>
              <p class="summary-hint">{{ t("surveys.summary.rowTotal", { n: row.summary.answered }) }}</p>
            </template>
            <SurveySummaryBars
              v-else
              :buckets="row.summary.view === 'choice' ? row.summary.options : row.summary.buckets"
              :base="row.summary.answered"
              :color-mode="row.summary.view === 'choice' ? 'categorical' : 'single'"
            />
          </div>
        </template>
      </article>
      </div>
    </template>
  </section>
</template>

<style scoped>
.response-summary {
  container-type: inline-size;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  min-width: 0;
}
.summary-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  align-items: start;
  min-width: 0;
}
.summary-empty {
  display: grid;
  justify-items: center;
  gap: 8px;
  padding: var(--layout-section-spacing-compact) 16px;
  text-align: center;
}
.summary-empty p { margin: 0; }
.summary-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 16px;
  min-width: 0;
  margin: 0;
  padding: 18px 20px;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-md);
  background: var(--color-surface-base);
  box-shadow: var(--shadow-xs);
  scroll-margin-top: 16px;
}
.summary-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.summary-heading {
  display: grid;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}
.summary-title {
  margin: 0;
  font-size: var(--font-size-body);
  font-weight: 600;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.summary-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  color: var(--color-text-tertiary);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
}
.summary-kind { color: var(--color-text-secondary); }
.summary-kind--inferred { border-bottom: 1px dashed var(--color-border-strong); }
.summary-missing { color: var(--color-warning-600); }
.summary-metric {
  flex: none;
  display: grid;
  justify-items: end;
  gap: 2px;
  padding-left: 12px;
  border-left: 1px solid var(--color-border-subtle);
}
.summary-metric strong {
  color: var(--color-text-primary);
  font-size: 1.35rem;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}
.summary-metric span {
  color: var(--color-text-tertiary);
  font-size: var(--font-size-caption);
}
.summary-hint,
.summary-section-label {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: var(--font-size-caption);
}
.nps-segments {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
}
.nps-segment {
  display: grid;
  gap: 4px;
  padding: 12px;
  border-radius: var(--radius);
}
.nps-segment dt {
  color: var(--color-text-secondary);
  font-size: var(--font-size-caption);
}
.nps-segment dd {
  margin: 0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.nps-segment--detractor { background: var(--color-danger-surface); }
.nps-segment--passive { background: var(--color-warning-surface); }
.nps-segment--promoter { background: var(--color-success-surface); }
.nps-distribution summary {
  cursor: pointer;
  color: var(--color-text-secondary);
  font-size: var(--font-size-body-sm);
}
.nps-distribution[open] summary { margin-bottom: 16px; }
.number-stats {
  display: flex;
  gap: 24px;
  margin: 0;
}
.number-stats dt {
  color: var(--color-text-tertiary);
  font-size: var(--font-size-caption);
}
.number-stats dd {
  margin: 4px 0 0;
  font-size: var(--font-size-title-sm);
  font-variant-numeric: tabular-nums;
}
.text-entries {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.text-entries li {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.text-entry-body { min-width: 0; overflow-wrap: anywhere; }
.text-entry-count {
  flex: none;
  color: var(--color-text-tertiary);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
}
.text-more { display: grid; justify-items: start; gap: 4px; }
.text-more p { margin: 0; }
.ranking-averages {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.ranking-averages li { display: flex; align-items: center; gap: 12px; }
.rank-badge {
  flex: none;
  min-width: 2.5rem;
  padding: 4px 8px;
  border-radius: var(--radius);
  background: var(--color-bg-soft);
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.rank-label { min-width: 0; overflow-wrap: anywhere; }
.matrix-row-group {
  display: grid;
  gap: 12px;
  padding-top: 16px;
  border-top: 1px solid var(--color-border-subtle);
}
.matrix-row-group:first-of-type { padding-top: 0; border-top: 0; }
.matrix-row-label { margin: 0; font-size: var(--font-size-body-sm); overflow-wrap: anywhere; }
.text-entries--compact { font-size: var(--font-size-body-sm); }
.summary-card.is-wide { grid-column: 1 / -1; }
.quality-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 0;
}
.quality-kpi {
  min-width: 0;
  padding: 12px 16px;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-md);
  background: var(--color-surface-base);
}
.quality-kpi dt {
  color: var(--color-text-secondary);
  font-size: var(--font-size-caption);
  white-space: nowrap;
}
.quality-kpi dd {
  margin: 6px 0 0;
  font-size: 1.4rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.quality-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  width: 100%;
}
.summary-head-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
@container (max-width: 720px) {
  .summary-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .quality-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 767.98px) {
  .summary-grid { grid-template-columns: minmax(0, 1fr); }
  .quality-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .summary-card { padding: 16px; }
  .summary-head { gap: 10px; }
  .summary-metric { padding-left: 10px; }
  .summary-metric strong { font-size: 1.25rem; }
  .nps-segments { grid-template-columns: 1fr; }
}
</style>
