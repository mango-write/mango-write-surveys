<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  ArrowRight,
  ArrowUpRight,
  BarChart2,
  BarChart3,
  CheckCircle2,
  Filter,
  PieChart,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-vue-next";
import Button from "@mango-write/ui-vue/components/Button";
import Popover from "@mango-write/ui-vue/components/Popover";
import Tag from "@mango-write/ui-vue/components/Tag";
import type { SurveyDefinition } from "../../contracts/index.js";
import type {
  SurveysAnalysisFocusIntent,
  SurveysRelatedRunItem,
} from "../research-host.js";
import {
  formatDurationSeconds,
  type SurveyDataset,
  type SurveySampleExclusion,
} from "../lib/dataset.js";
import type { SurveyCollectHealth } from "../lib/quality.js";
import {
  buildCollectionPulse,
  filterRowsByCrossFilters,
  organizeCollectReport,
  type CollectCrossFilter,
  type CollectQuestionEntry,
} from "../lib/collect-report.js";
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
import CollectChoiceChart from "./collect/CollectChoiceChart.vue";
import CollectConstructOverview from "./collect/CollectConstructOverview.vue";
import CollectMatrixChart from "./collect/CollectMatrixChart.vue";
import CollectOrdinalChart from "./collect/CollectOrdinalChart.vue";
import CollectTimelineChart from "./collect/CollectTimelineChart.vue";
import SurveyTextWordCloud from "./SurveyTextWordCloud.vue";

const TEXT_DEFAULT_VISIBLE = 5;
const TEXT_MAX_VISIBLE = 200;
const TEXT_CLIP = 120;

const props = defineProps<{
  dataset: SurveyDataset;
  revisionNumber: number | null;
  definition?: SurveyDefinition | null;
  exclusions?: SurveySampleExclusion[];
  health?: SurveyCollectHealth | null;
  startedCount?: number;
  responseLimit?: number;
  isSynthetic?: boolean;
  isHistorical?: boolean;
  syntheticBatchName?: string | null;
  canWrite?: boolean;
  canAnalyze?: boolean;
  canSimulate?: boolean;
  canAskAi?: boolean;
  relatedRuns?: SurveysRelatedRunItem[];
}>();

const emit = defineEmits<{
  "analyze-variable": [variableId: string];
  "analyze-intent": [intent: SurveysAnalysisFocusIntent];
  "ask-ai-analyze": [payload: { variableId: string; title: string }];
  "open-analysis": [];
  "open-simulate": [];
  "exclude-flagged": [];
  "undo-exclude-flagged": [];
  "inspect-responses": [filter: "flagged" | "excluded"];
  "inspect-missing": [payload: { questionId: string; title: string }];
  "inspect-subset": [payload: { label: string; responseIds: string[] }];
}>();

const { locale, t } = useI18n();
const expanded = ref(new Set<string>());
const chartModeByQuestion = ref<Record<string, "donut" | "bar">>({});
const crossFilters = ref<CollectCrossFilter[]>([]);

interface AnalyzeMenuTarget {
  anchorKey: string;
  variableId: string;
  matchIds: string[];
  title: string;
  targetKind: "ordinal" | "categorical" | "construct";
}
const analyzePopover = ref<{
  toggle: (event: Event) => void;
  show: (event: Event) => void;
  hide: () => void;
} | null>(null);
const activeAnalyzeTarget = ref<AnalyzeMenuTarget | null>(null);

// 切换版本或数据源时清空联动筛选，避免悬空条件。
watch(
  () => [props.dataset.revisionId, props.isSynthetic, props.syntheticBatchName],
  () => {
    crossFilters.value = [];
  },
);

const excludedSet = computed(
  () => new Set((props.exclusions ?? []).map((item) => item.responseId)),
);
const activeDataset = computed<SurveyDataset>(() => {
  if (!excludedSet.value.size) return props.dataset;
  const rows = props.dataset.rows.filter((row) => !excludedSet.value.has(row.responseId));
  return { ...props.dataset, rows, responseCount: rows.length };
});

const filteredDataset = computed<SurveyDataset>(() => {
  if (!crossFilters.value.length) return activeDataset.value;
  const rows = filterRowsByCrossFilters(activeDataset.value.rows, crossFilters.value);
  return { ...activeDataset.value, rows, responseCount: rows.length };
});

const report = computed(() =>
  organizeCollectReport(filteredDataset.value, props.definition),
);

// 飞书看板联动体验：被点击作为筛选源的卡片自身保留可选分项（仅受其他卡片筛选影响），
// 方便用户单点切换同一题下的不同选项，而无需先清除再重选。
const selfPreservedSummaries = computed(() => {
  const map = new Map<string, QuestionSummary>();
  if (!crossFilters.value.length) return map;
  for (const filter of crossFilters.value) {
    const rows = filterRowsByCrossFilters(
      activeDataset.value.rows,
      crossFilters.value,
      filter.questionId,
    );
    const ds: SurveyDataset = { ...activeDataset.value, rows, responseCount: rows.length };
    const found = summarizeDataset(ds).find((s) => s.questionId === filter.questionId);
    if (found) map.set(filter.questionId, found);
  }
  return map;
});

const pulse = computed(() =>
  buildCollectionPulse(props.dataset.rows, filteredDataset.value.rows, {
    isSynthetic: Boolean(props.isSynthetic),
  }),
);

const completionRate = computed(() => {
  if (props.isSynthetic || props.isHistorical || !props.startedCount || props.startedCount <= 0) {
    return null;
  }
  return Math.min(100, Math.round((props.dataset.responseCount / props.startedCount) * 100));
});

const quotaProgress = computed(() => {
  if (!props.responseLimit || props.responseLimit <= 0) return 0;
  return Math.min(100, Math.round((props.dataset.responseCount / props.responseLimit) * 100));
});

const flaggedBreakdown = computed(() => {
  const h = props.health;
  if (!h) return "";
  return [
    h.fastCount > 0 ? t("surveys.quality.fastShort", { n: h.fastCount }) : "",
    h.straightlineCount > 0 ? t("surveys.quality.straightlineShort", { n: h.straightlineCount }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
});

const allExcluded = computed(
  () => props.dataset.responseCount > 0 && activeDataset.value.responseCount === 0,
);
const showTimelineCard = computed(() => Boolean(!props.isSynthetic && pulse.value.timeline));
const showConstructCard = computed(() => Boolean(report.value.constructs));
const contextRowDual = computed(() => showTimelineCard.value && showConstructCard.value);

function toggleCrossFilter(next: CollectCrossFilter) {
  const existing = crossFilters.value.find((f) => f.questionId === next.questionId);
  if (existing && existing.valueKey === next.valueKey) {
    crossFilters.value = crossFilters.value.filter((f) => f.questionId !== next.questionId);
    return;
  }
  crossFilters.value = [
    ...crossFilters.value.filter((f) => f.questionId !== next.questionId),
    next,
  ];
}

function removeCrossFilter(questionId: string) {
  crossFilters.value = crossFilters.value.filter((f) => f.questionId !== questionId);
}

function clearCrossFilters() {
  crossFilters.value = [];
}

function activeKeyFor(questionId: string): string | null {
  return crossFilters.value.find((f) => f.questionId === questionId)?.valueKey ?? null;
}

function inspectCrossFilteredRows() {
  if (!crossFilters.value.length) return;
  const label = crossFilters.value
    .map((f) => `${f.questionTitle} = ${f.valueLabel}`)
    .join(" · ");
  emit("inspect-subset", {
    label,
    responseIds: filteredDataset.value.rows.map((r) => r.responseId),
  });
}

function effectiveSummary(entry: CollectQuestionEntry): QuestionSummary {
  return selfPreservedSummaries.value.get(entry.summary.questionId) ?? entry.summary;
}

function canToggleDonut(summary: QuestionSummary): boolean {
  return summary.view === "choice" && !summary.multi && summary.options.length >= 2 && summary.options.length <= 6;
}

function chartModeFor(summary: QuestionSummary): "donut" | "bar" {
  const saved = chartModeByQuestion.value[summary.questionId];
  if (saved) return saved;
  return summary.view === "choice" && !summary.multi && summary.options.length >= 2 && summary.options.length <= 5
    ? "donut"
    : "bar";
}

function toggleChartMode(summary: QuestionSummary) {
  const current = chartModeFor(summary);
  chartModeByQuestion.value = {
    ...chartModeByQuestion.value,
    [summary.questionId]: current === "donut" ? "bar" : "donut",
  };
}

function isWideCard(entry: CollectQuestionEntry): boolean {
  const s = entry.summary;
  if (s.view === "matrix") return true;
  if (s.view === "text" && s.entries.length >= 4) return true;
  return false;
}

function toggleExpanded(questionId: string) {
  const next = new Set(expanded.value);
  if (!next.delete(questionId)) next.add(questionId);
  expanded.value = next;
}

function jumpTo(anchorId: string) {
  document.getElementById(anchorId)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function truncate(text: string): string {
  return text.length > TEXT_CLIP ? `${text.slice(0, TEXT_CLIP)}…` : text;
}

function fmtMean(v: number): string {
  return Number(v.toFixed(2)).toLocaleString("en-US", { useGrouping: false });
}

function entryMatchIds(entry: CollectQuestionEntry): string[] {
  const ids = new Set<string>([entry.summary.questionId]);
  if (entry.analyzableVariableId) ids.add(entry.analyzableVariableId);
  if (entry.summary.view === "matrix") {
    for (const row of entry.summary.rows) ids.add(row.id);
  }
  return [...ids];
}

function relatedRunsForIds(matchIds: string[]): SurveysRelatedRunItem[] {
  if (!props.relatedRuns?.length) return [];
  const set = new Set(matchIds);
  return props.relatedRuns.filter((run) => run.variableIds.some((id) => set.has(id)));
}

function relatedRunsForEntry(entry: CollectQuestionEntry): SurveysRelatedRunItem[] {
  return relatedRunsForIds(entryMatchIds(entry));
}

function analyzeTargetKind(entry: CollectQuestionEntry): "ordinal" | "categorical" {
  const s = entry.summary;
  if (s.view === "ordinal" || s.view === "number" || s.view === "nps" || s.view === "matrix") {
    return "ordinal";
  }
  return "categorical";
}

function openAnalyzeMenu(event: Event, target: AnalyzeMenuTarget) {
  if (activeAnalyzeTarget.value?.anchorKey === target.anchorKey) {
    analyzePopover.value?.hide();
    activeAnalyzeTarget.value = null;
    return;
  }
  activeAnalyzeTarget.value = target;
  analyzePopover.value?.show(event);
}

function openEntryAnalyzeMenu(event: Event, entry: CollectQuestionEntry) {
  if (!entry.analyzableVariableId) return;
  openAnalyzeMenu(event, {
    anchorKey: `q:${entry.summary.questionId}`,
    variableId: entry.analyzableVariableId,
    matchIds: entryMatchIds(entry),
    title: entry.summary.title,
    targetKind: analyzeTargetKind(entry),
  });
}

const activeAnalyzeRuns = computed<SurveysRelatedRunItem[]>(() =>
  activeAnalyzeTarget.value ? relatedRunsForIds(activeAnalyzeTarget.value.matchIds) : [],
);

interface QuickAnalyzeOption {
  id: string;
  label: string;
  hint: string;
  intent: "difference" | "correlation" | "crosstab" | "reliability";
  asGroupBy?: boolean;
}

const activeQuickOptions = computed<QuickAnalyzeOption[]>(() => {
  const target = activeAnalyzeTarget.value;
  if (!target) return [];
  if (target.targetKind === "construct") {
    return [
      {
        id: "reliability",
        label: t("surveys.report.quickReliability"),
        hint: t("surveys.report.quickReliabilityHint"),
        intent: "reliability",
      },
      {
        id: "difference",
        label: t("surveys.report.quickDifference"),
        hint: t("surveys.report.quickDifferenceHint"),
        intent: "difference",
      },
    ];
  }
  if (target.targetKind === "categorical") {
    return [
      {
        id: "group-diff",
        label: t("surveys.report.quickGroupBy"),
        hint: t("surveys.report.quickGroupByHint"),
        intent: "difference",
        asGroupBy: true,
      },
      {
        id: "crosstab",
        label: t("surveys.report.quickCrosstab"),
        hint: t("surveys.report.quickCrosstabHint"),
        intent: "crosstab",
      },
    ];
  }
  return [
    {
      id: "difference",
      label: t("surveys.report.quickDifference"),
      hint: t("surveys.report.quickDifferenceHint"),
      intent: "difference",
    },
    {
      id: "correlation",
      label: t("surveys.report.quickCorrelation"),
      hint: t("surveys.report.quickCorrelationHint"),
      intent: "correlation",
    },
  ];
});

function shortRunKindLabel(kind: string): string {
  const key = `surveys.report.runKind.${kind}`;
  const translated = t(key);
  return translated === key ? kind : translated;
}

function triggerOpenRun(runId: string) {
  analyzePopover.value?.hide();
  activeAnalyzeTarget.value = null;
  emit("analyze-intent", { mode: "open-run", runId });
}

function triggerQuickOption(opt: QuickAnalyzeOption) {
  const target = activeAnalyzeTarget.value;
  if (!target) return;
  analyzePopover.value?.hide();
  activeAnalyzeTarget.value = null;
  emit("analyze-intent", {
    mode: "quick-run",
    variableId: target.variableId,
    intent: opt.intent,
    ...(opt.asGroupBy ? { asGroupBy: true } : {}),
  });
}

function triggerAskAi() {
  const target = activeAnalyzeTarget.value;
  if (!target) return;
  analyzePopover.value?.hide();
  activeAnalyzeTarget.value = null;
  emit("ask-ai-analyze", { variableId: target.variableId, title: target.title });
}

function triggerCustomAnalyze() {
  const target = activeAnalyzeTarget.value;
  if (!target) return;
  analyzePopover.value?.hide();
  activeAnalyzeTarget.value = null;
  emit("analyze-intent", { mode: "custom", variableId: target.variableId });
}

function headlineBadge(summary: QuestionSummary): { value: string; label: string } | null {
  if (summary.view === "ordinal" && summary.mean !== null) {
    return { value: fmtMean(summary.mean), label: t("surveys.stat.mean") };
  }
  if (summary.view === "nps") {
    return {
      value: summary.netPercent > 0 ? `+${summary.netPercent}` : String(summary.netPercent),
      label: "NPS",
    };
  }
  if (summary.view === "number" && summary.mean !== null) {
    return { value: fmtMean(summary.mean), label: t("surveys.stat.mean") };
  }
  return null;
}

function kindLabel(summary: QuestionSummary): string {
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

function asChoice(s: QuestionSummary): ChoiceSummary | null {
  return s.view === "choice" ? s : null;
}
function asOrdinal(s: QuestionSummary): OrdinalSummary | null {
  return s.view === "ordinal" ? s : null;
}
function asNps(s: QuestionSummary): NpsSummary | null {
  return s.view === "nps" ? s : null;
}
function asNumber(s: QuestionSummary): NumberSummary | null {
  return s.view === "number" ? s : null;
}
function asRanking(s: QuestionSummary): RankingSummary | null {
  return s.view === "ranking" ? s : null;
}
function asMatrix(s: QuestionSummary): MatrixSummary | null {
  return s.view === "matrix" ? s : null;
}
function asTextList(s: QuestionSummary): TextSummary | DateSummary | null {
  return s.view === "text" || s.view === "date" ? s : null;
}
function visibleTextCount(s: QuestionSummary): number {
  const list = asTextList(s);
  if (!list) return 0;
  if (list.entries.length <= TEXT_DEFAULT_VISIBLE) return list.entries.length;
  return expanded.value.has(s.questionId)
    ? Math.min(list.entries.length, TEXT_MAX_VISIBLE)
    : TEXT_DEFAULT_VISIBLE;
}
</script>

<template>
  <section class="response-summary">
    <!-- 0 份答卷空态 -->
    <div v-if="!dataset.responseCount" class="summary-empty tw:text-muted">
      <BarChart3 aria-hidden="true" />
      <p class="summary-empty__title">{{ t("surveys.summary.empty") }}</p>
      <p class="tw:text-sm">{{ t("surveys.summary.emptyHint") }}</p>
      <div v-if="canSimulate" class="summary-empty__actions mw-size-sm">
        <Button
          severity="secondary"
          variant="outlined"
          :icon="Sparkles"
          :label="t('surveys.summary.simulateCta')"
          @click="emit('open-simulate')"
        />
      </div>
    </div>

    <!-- 飞书风 12 列高密度 Bento 采集看板 -->
    <div v-else class="bento-board">
      <!-- 联动筛选状态条（点击任意图表项实时触发） -->
      <div v-if="crossFilters.length" class="cross-filter-bar mw-size-sm" role="status">
        <div class="cross-filter-bar__chips">
          <span class="cross-filter-bar__label">
            <Filter :size="13" aria-hidden="true" />
            {{ t("surveys.report.crossFilterLabel") }}
          </span>
          <span
            v-for="f in crossFilters"
            :key="f.questionId"
            class="cross-filter-chip"
          >
            <span>{{ f.questionTitle }} = <strong>{{ f.valueLabel }}</strong></span>
            <button
              type="button"
              class="cross-filter-chip__remove"
              :aria-label="t('surveys.report.clearFilter')"
              @click="removeCrossFilter(f.questionId)"
            >
              <X :size="12" aria-hidden="true" />
            </button>
          </span>
          <span class="cross-filter-bar__count">
            {{
              t("surveys.report.crossFilterMatched", {
                matched: filteredDataset.responseCount,
                total: activeDataset.responseCount,
              })
            }}
          </span>
        </div>
        <div class="cross-filter-bar__actions">
          <Button
            severity="secondary"
            variant="text"
            :label="t('surveys.report.viewFilteredRows')"
            @click="inspectCrossFilteredRows"
          />
          <Button
            severity="secondary"
            variant="text"
            :label="t('surveys.report.clearFilter')"
            @click="clearCrossFilters"
          />
        </div>
      </div>

      <!-- Row 1：4 张等宽等高核心指标卡（~84px 高，一秒扫清全局） -->
      <div class="kpi-row">
        <div class="kpi-card">
          <div class="kpi-card__top">
            <span class="kpi-card__label">{{ t("surveys.report.kpiIncluded") }}</span>
            <Tag
              :value="isSynthetic ? (syntheticBatchName || t('surveys.aiFill.syntheticTag')) : t('surveys.report.realSourceBadge')"
              :severity="isSynthetic ? 'warn' : 'success'"
            />
          </div>
          <div class="kpi-card__value">
            <strong>{{ filteredDataset.responseCount }}</strong>
            <span v-if="crossFilters.length" class="kpi-card__denom">/ {{ activeDataset.responseCount }}</span>
          </div>
          <div class="kpi-card__sub">
            <span>{{ t("surveys.report.submittedTotal", { n: dataset.responseCount }) }}</span>
            <button
              v-if="excludedSet.size > 0"
              type="button"
              class="kpi-link"
              @click="emit('inspect-responses', 'excluded')"
            >
              {{ t("surveys.excludedCount", { n: excludedSet.size }) }}
            </button>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-card__top">
            <span class="kpi-card__label">
              {{ completionRate !== null ? t("surveys.completionRate") : t("surveys.collectProgress") }}
            </span>
            <span v-if="revisionNumber" class="kpi-card__tag">
              {{ t("surveys.revisionNumber", { n: revisionNumber }) }}
            </span>
          </div>
          <div class="kpi-card__value">
            <strong v-if="completionRate !== null">{{ completionRate }}%</strong>
            <strong v-else-if="!isSynthetic && !isHistorical && responseLimit">{{ quotaProgress }}%</strong>
            <strong v-else>{{ dataset.responseCount }}</strong>
          </div>
          <div class="kpi-card__sub">
            <template v-if="!isSynthetic && !isHistorical && responseLimit">
              <span class="kpi-mini-bar" aria-hidden="true">
                <span class="kpi-mini-fill" :style="{ width: `${quotaProgress}%` }" />
              </span>
              <span>{{ dataset.responseCount }} / {{ responseLimit }}</span>
            </template>
            <span v-else>{{ t("surveys.report.kpiLoadedScope") }}</span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-card__top">
            <span class="kpi-card__label">{{ t("surveys.quality.medianDuration") }}</span>
          </div>
          <div class="kpi-card__value">
            <strong>{{ isSynthetic ? "—" : (health?.medianDuration ?? "—") }}</strong>
          </div>
          <div class="kpi-card__sub">
            <template v-if="!isSynthetic && pulse.duration && pulse.duration.q1Ms !== null && pulse.duration.q3Ms !== null">
              <span>
                Q1–Q3 {{ formatDurationSeconds(pulse.duration.q1Ms) }}–{{ formatDurationSeconds(pulse.duration.q3Ms) }}
              </span>
            </template>
            <span v-else-if="isSynthetic">{{ t("surveys.report.kpiSyntheticNoDuration") }}</span>
            <span v-else>{{ t("surveys.report.kpiDurationNA") }}</span>
          </div>
        </div>

        <div
          class="kpi-card kpi-card--quality"
          :class="{
            'is-warn': Boolean(health && health.flaggedCount > 0),
          }"
        >
          <div class="kpi-card__top">
            <span class="kpi-card__label">{{ t("surveys.report.kpiQuality") }}</span>
          </div>
          <div
            v-if="health && (health.flaggedCount > 0 || health.recentBatchExcluded > 0)"
            class="data-quality-strip mw-size-sm"
            :class="{ 'is-done': health.flaggedCount === 0 }"
            role="status"
            aria-live="polite"
          >
            <template v-if="health.flaggedCount > 0">
              <div class="kpi-quality__headline">
                <strong>{{ t("surveys.quality.suspectSummary", { n: health.flaggedCount }) }}</strong>
                <span v-if="flaggedBreakdown" class="kpi-quality__meta">{{ flaggedBreakdown }}</span>
              </div>
              <div class="kpi-quality__actions">
                <Button
                  v-if="canWrite"
                  severity="warn"
                  variant="outlined"
                  :label="t('surveys.quality.excludeAllNow')"
                  @click="emit('exclude-flagged')"
                />
                <Button
                  severity="secondary"
                  variant="text"
                  :label="t('surveys.quality.viewFlagged')"
                  @click="emit('inspect-responses', 'flagged')"
                />
              </div>
            </template>
            <template v-else>
              <div class="kpi-quality__headline">
                <strong>{{ t("surveys.quality.batchExcludedDone", { n: health.recentBatchExcluded }) }}</strong>
              </div>
              <div class="kpi-quality__actions">
                <Button
                  v-if="canWrite"
                  severity="secondary"
                  variant="text"
                  :label="t('surveys.quality.undoExclude')"
                  @click="emit('undo-exclude-flagged')"
                />
                <Button
                  severity="secondary"
                  variant="text"
                  :label="t('surveys.quality.viewFlagged')"
                  @click="emit('inspect-responses', 'excluded')"
                />
              </div>
            </template>
          </div>
          <template v-else>
            <div class="kpi-card__value kpi-card__value--ok">
              <CheckCircle2 :size="18" aria-hidden="true" />
              <strong>{{ t("surveys.report.kpiQualityClean") }}</strong>
            </div>
            <div class="kpi-card__sub">
              <span>{{ t("surveys.report.kpiQualityCleanHint") }}</span>
            </div>
          </template>
        </div>
      </div>

      <!-- 全部被排除时的引导态 -->
      <div v-if="allExcluded" class="all-excluded-card">
        <p>{{ t("surveys.report.allExcludedHint", { n: excludedSet.size }) }}</p>
        <div class="mw-size-sm">
          <Button
            severity="secondary"
            variant="outlined"
            :label="t('surveys.report.viewExcludedResponses')"
            @click="emit('inspect-responses', 'excluded')"
          />
        </div>
      </div>

      <template v-else>
        <!-- 12 列统一 Bento 网格：趋势/构念卡 + 分章逐题卡 -->
        <div class="bento-grid">
          <CollectTimelineChart
            v-if="showTimelineCard && pulse.timeline"
            :timeline="pulse.timeline"
            :class="contextRowDual ? 'col-6' : 'col-12'"
          />
          <CollectConstructOverview
            v-if="showConstructCard && report.constructs"
            :overview="report.constructs"
            :can-analyze="canAnalyze"
            :related-runs="relatedRuns"
            :class="contextRowDual ? 'col-6' : 'col-12'"
            @jump-question="jumpTo(`survey-summary-${$event}`)"
            @open-analyze-menu="openAnalyzeMenu($event.event, $event)"
          />

          <template v-for="chapter in report.chapters" :key="chapter.id">
            <div v-if="report.showChapters && chapter.title" class="chapter-divider col-12">
              <span class="chapter-divider__idx">{{ chapter.indexLabel }}</span>
              <span class="chapter-divider__title">{{ chapter.title }}</span>
              <span class="chapter-divider__rule" aria-hidden="true" />
            </div>

            <article
              v-for="entry in chapter.entries"
              :id="`survey-summary-${entry.summary.questionId}`"
              :key="entry.summary.questionId"
              class="summary-card bento-q-card"
              :class="[
                isWideCard(entry) ? 'col-12 is-wide' : 'col-6',
                activeKeyFor(entry.summary.questionId) && 'is-filter-source',
              ]"
            >
              <!-- 统一 1 行卡片头部：Q编号 + 题干 | 右侧核心指标 + 轻操作 -->
              <header class="q-card__head">
                <div class="q-card__title-wrap">
                  <span class="q-card__code">{{ entry.code }}</span>
                  <h4 class="summary-title" :title="entry.summary.title">{{ entry.summary.title }}</h4>
                </div>
                <div class="q-card__right mw-size-sm">
                  <span v-if="headlineBadge(effectiveSummary(entry))" class="q-card__badge">
                    <strong>{{ headlineBadge(effectiveSummary(entry))!.value }}</strong>
                    <span>{{ headlineBadge(effectiveSummary(entry))!.label }}</span>
                  </span>
                  <Button
                    v-if="canToggleDonut(effectiveSummary(entry))"
                    type="button"
                    text
                    severity="secondary"
                    :icon="chartModeFor(effectiveSummary(entry)) === 'donut' ? BarChart2 : PieChart"
                    :aria-label="t('surveys.report.switchChartMode')"
                    v-tooltip.bottom="t('surveys.report.switchChartMode')"
                    @click="toggleChartMode(effectiveSummary(entry))"
                  />
                  <button
                    v-if="canAnalyze && entry.analyzableVariableId"
                    type="button"
                    class="q-analyze-trigger"
                    :class="{ 'is-has-runs': relatedRunsForEntry(entry).length > 0 }"
                    :aria-label="t('surveys.quality.analyzeVariable')"
                    v-tooltip.bottom="
                      relatedRunsForEntry(entry).length > 0
                        ? t('surveys.report.analyzeHasRunsTooltip', { n: relatedRunsForEntry(entry).length })
                        : t('surveys.quality.analyzeVariable')
                    "
                    @click="openEntryAnalyzeMenu($event, entry)"
                  >
                    <span v-if="relatedRunsForEntry(entry).length > 0" class="q-analyze-trigger__count">
                      {{ relatedRunsForEntry(entry).length }}
                    </span>
                    <span v-else class="q-analyze-trigger__label">
                      {{ t("surveys.quality.analyzeVariable") }}
                    </span>
                    <ArrowUpRight :size="13" aria-hidden="true" />
                  </button>
                </div>
              </header>

              <!-- 图表主体区（占卡片核心面积，等高对齐） -->
              <div class="q-card__body">
                <p v-if="effectiveSummary(entry).exposed === 0" class="q-card__empty">
                  {{ t("surveys.report.takeaway.unreached") }}
                </p>
                <CollectChoiceChart
                  v-else-if="asChoice(effectiveSummary(entry)) || asRanking(effectiveSummary(entry))"
                  :choice="asChoice(effectiveSummary(entry))"
                  :ranking="asRanking(effectiveSummary(entry))"
                  :mode="chartModeFor(effectiveSummary(entry))"
                  :active-key="activeKeyFor(entry.summary.questionId)"
                  @select="
                    toggleCrossFilter({
                      questionId: entry.summary.questionId,
                      questionTitle: entry.summary.title,
                      valueKey: $event.key,
                      valueLabel: $event.label,
                      kind: 'choice',
                    })
                  "
                />
                <CollectOrdinalChart
                  v-else-if="asOrdinal(effectiveSummary(entry)) || asNps(effectiveSummary(entry)) || asNumber(effectiveSummary(entry))"
                  :ordinal="asOrdinal(effectiveSummary(entry))"
                  :nps="asNps(effectiveSummary(entry))"
                  :number="asNumber(effectiveSummary(entry))"
                  :active-key="activeKeyFor(entry.summary.questionId)"
                  @select="
                    toggleCrossFilter({
                      questionId: entry.summary.questionId,
                      questionTitle: entry.summary.title,
                      valueKey: $event.key,
                      valueLabel: $event.label,
                      kind: $event.kind,
                    })
                  "
                />
                <CollectMatrixChart
                  v-else-if="asMatrix(effectiveSummary(entry))"
                  :summary="asMatrix(effectiveSummary(entry))!"
                />
                <div v-else-if="asTextList(effectiveSummary(entry))" class="text-card-body">
                  <SurveyTextWordCloud
                    v-if="effectiveSummary(entry).view === 'text'"
                    :entries="asTextList(effectiveSummary(entry))!.entries"
                    :locale="locale"
                  />
                  <ul class="text-entries">
                    <li
                      v-for="item in asTextList(effectiveSummary(entry))!.entries.slice(0, visibleTextCount(effectiveSummary(entry)))"
                      :key="item.text"
                    >
                      <span class="text-entry-body" :title="item.text">{{ truncate(item.text) }}</span>
                      <span v-if="item.count > 1" class="text-entry-count">×{{ item.count }}</span>
                    </li>
                    <li v-if="!asTextList(effectiveSummary(entry))!.entries.length" class="tw:text-muted">
                      {{ t("surveys.summary.noAnswers") }}
                    </li>
                  </ul>
                  <div v-if="asTextList(effectiveSummary(entry))!.entries.length > TEXT_DEFAULT_VISIBLE" class="text-more">
                    <p
                      v-if="expanded.has(entry.summary.questionId) && asTextList(effectiveSummary(entry))!.entries.length > TEXT_MAX_VISIBLE"
                      class="tw:text-muted tw:text-sm"
                    >
                      {{ t("surveys.summary.textCapped", { n: TEXT_MAX_VISIBLE }) }}
                    </p>
                    <Button
                      variant="text"
                      severity="secondary"
                      :label="
                        expanded.has(entry.summary.questionId)
                          ? t('surveys.summary.textCollapse')
                          : t('surveys.summary.textExpand', {
                              n: asTextList(effectiveSummary(entry))!.entries.length - visibleTextCount(effectiveSummary(entry)),
                            })
                      "
                      @click="toggleExpanded(entry.summary.questionId)"
                    />
                  </div>
                </div>
              </div>

              <!-- 统一 1 行极简底栏：题型/样本口径 | 质量微提示（缺失可直达） -->
              <footer class="q-card__foot">
                <div class="q-card__meta">
                  <span class="summary-kind">{{ kindLabel(effectiveSummary(entry)) }}</span>
                  <span v-if="effectiveSummary(entry).inferred" class="summary-kind summary-kind--inferred">
                    {{ t("surveys.summary.inferredShape") }}
                  </span>
                  <span v-if="effectiveSummary(entry).exposed > 0">
                    {{ t("surveys.summary.answered", { n: effectiveSummary(entry).answered, total: effectiveSummary(entry).exposed }) }}
                  </span>
                  <span v-if="effectiveSummary(entry).exposed < filteredDataset.responseCount">
                    {{ t("surveys.report.notDisplayedCount", { n: filteredDataset.responseCount - effectiveSummary(entry).exposed }) }}
                  </span>
                </div>
                <div v-if="entry.highMissing || entry.concentratedPct !== null" class="q-card__flags">
                  <button
                    v-if="entry.highMissing"
                    type="button"
                    class="finding-flag-action"
                    v-tooltip.bottom="t('surveys.quality.highMissingHint')"
                    @click="emit('inspect-missing', { questionId: entry.summary.questionId, title: entry.summary.title })"
                  >
                    {{ t("surveys.quality.highMissing", { pct: entry.missingPct }) }} · {{ t("surveys.report.viewUnanswered") }}
                  </button>
                  <span
                    v-else-if="entry.concentratedPct !== null && !activeKeyFor(entry.summary.questionId)"
                    class="q-card__flag-muted"
                    v-tooltip.bottom="t('surveys.report.concentratedHint')"
                  >
                    {{ t("surveys.report.concentratedFact", { pct: entry.concentratedPct }) }}
                  </span>
                </div>
              </footer>
            </article>
          </template>
        </div>

        <!-- 底部紧凑衔接条：直通深度研究分析 -->
        <div v-if="canAnalyze && activeDataset.responseCount >= 2" class="collect-next-strip mw-size-sm">
          <span class="collect-next-strip__text">
            {{ t("surveys.report.nextAnalysisHint", { n: activeDataset.responseCount }) }}
          </span>
          <Button
            type="button"
            severity="secondary"
            variant="outlined"
            :icon="ArrowRight"
            icon-pos="right"
            :label="t('surveys.report.nextAnalysisCta')"
            @click="emit('open-analysis')"
          />
        </div>
      </template>
    </div>

    <!-- 原地「去分析」轻量浮层：先展示已有结论直达，再给 2 个按题型匹配的 1 秒白话一键动作 -->
    <Popover
      ref="analyzePopover"
      :aria-label="t('surveys.quality.analyzeVariable')"
      @hide="activeAnalyzeTarget = null"
    >
      <div v-if="activeAnalyzeTarget" class="analyze-menu">
        <div v-if="activeAnalyzeRuns.length" class="analyze-menu__section">
          <span class="analyze-menu__label">{{ t("surveys.report.analyzeMenuExisting") }}</span>
          <button
            v-for="item in activeAnalyzeRuns.slice(0, 5)"
            :key="item.runId"
            type="button"
            class="analyze-menu__item analyze-menu__item--existing"
            @click="triggerOpenRun(item.runId)"
          >
            <span class="analyze-menu__kind">{{ shortRunKindLabel(item.kind) }}</span>
            <span class="analyze-menu__title" :title="item.title">{{ item.title }}</span>
            <ArrowRight :size="13" class="analyze-menu__arrow" aria-hidden="true" />
          </button>
        </div>

        <div v-if="canWrite !== false && activeQuickOptions.length" class="analyze-menu__section">
          <span class="analyze-menu__label">{{ t("surveys.report.analyzeMenuQuick") }}</span>
          <button
            v-for="opt in activeQuickOptions"
            :key="opt.id"
            type="button"
            class="analyze-menu__item"
            v-tooltip.right="opt.hint"
            @click="triggerQuickOption(opt)"
          >
            <span class="analyze-menu__title">{{ opt.label }}</span>
            <ArrowUpRight :size="13" class="analyze-menu__arrow" aria-hidden="true" />
          </button>
        </div>

        <div v-if="canAskAi || canWrite !== false" class="analyze-menu__footer">
          <button
            v-if="canAskAi"
            type="button"
            class="analyze-menu__item analyze-menu__item--ai"
            @click="triggerAskAi"
          >
            <Sparkles :size="13" aria-hidden="true" />
            <span class="analyze-menu__title">{{ t("surveys.report.askAiAnalyze") }}</span>
          </button>
          <button
            v-if="canWrite !== false"
            type="button"
            class="analyze-menu__item analyze-menu__item--muted"
            @click="triggerCustomAnalyze"
          >
            <SlidersHorizontal :size="13" aria-hidden="true" />
            <span class="analyze-menu__title">{{ t("surveys.report.customAnalyze") }}</span>
          </button>
        </div>
      </div>
    </Popover>
  </section>
</template>

<style scoped>
.response-summary {
  width: 100%;
  min-width: 0;
}
.summary-empty {
  display: grid;
  justify-items: center;
  gap: 8px;
  padding: 40px 20px;
  border: 1px dashed var(--color-border-strong);
  border-radius: var(--radius-lg);
  background: var(--color-surface-base);
  text-align: center;
}
.summary-empty p {
  margin: 0;
}
.summary-empty__title {
  font-size: var(--font-size-title-sm);
  font-weight: 600;
  color: var(--color-text-primary);
}
.summary-empty__actions {
  margin-top: 6px;
}

.bento-board {
  display: grid;
  gap: 12px;
  width: 100%;
  min-width: 0;
}

.cross-filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 6px 12px;
  border: 1px solid var(--color-brand-500);
  border-radius: var(--radius-md);
  background: rgb(var(--color-brand-500-rgb, 234 88 12) / 0.06);
  font-size: var(--font-size-caption);
}
.cross-filter-bar__chips,
.cross-filter-bar__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.cross-filter-bar__label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--color-brand-700);
  font-weight: 600;
}
.cross-filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  background: var(--color-surface-base);
  border: 1px solid var(--color-border-subtle);
  color: var(--color-text-primary);
}
.cross-filter-chip__remove {
  display: inline-flex;
  align-items: center;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--color-text-tertiary);
  cursor: pointer;
}
.cross-filter-chip__remove:hover {
  color: var(--color-text-primary);
}
.cross-filter-bar__count {
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

/* Row 1：4 张等宽 KPI 指标卡 */
.kpi-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}
.kpi-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  padding: 13px 16px;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
  background: var(--color-surface-base);
}
.kpi-card--quality.is-warn {
  border-color: var(--color-warning-500);
  background: var(--color-warning-surface);
}
.kpi-card__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 20px;
}
.kpi-card__label {
  font-size: 12px;
  font-weight: 500;
  color: var(--color-text-tertiary);
}
.kpi-card__tag {
  font-size: 11px;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}
.kpi-card__value {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-variant-numeric: tabular-nums;
}
.kpi-card__value strong {
  font-size: 1.5rem;
  font-weight: 700;
  line-height: 1.15;
  letter-spacing: -0.02em;
  color: var(--color-text-primary);
}
.kpi-card__value--ok {
  align-items: center;
  color: var(--color-success-600, var(--color-success-500));
}
.kpi-card__value--ok strong {
  font-size: 1.05rem;
  color: var(--color-success-600, var(--color-success-500));
}
.kpi-card__denom {
  font-size: var(--font-size-caption);
  color: var(--color-text-tertiary);
}
.kpi-card__sub {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}
.kpi-link {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--color-brand-600);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.kpi-mini-bar {
  width: 56px;
  height: 5px;
  border-radius: var(--radius-pill);
  background: var(--color-surface-muted);
  overflow: hidden;
  flex: none;
}
.kpi-mini-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--color-brand-500);
}
.data-quality-strip {
  display: grid;
  gap: 4px;
}
.kpi-quality__headline {
  display: flex;
  align-items: baseline;
  gap: 6px;
  flex-wrap: wrap;
  color: var(--warning-text);
  font-size: var(--font-size-body-sm);
  font-variant-numeric: tabular-nums;
}
.data-quality-strip.is-done .kpi-quality__headline {
  color: var(--color-text-secondary);
}
.kpi-quality__meta {
  font-size: 11.5px;
  color: var(--warning-text);
}
.kpi-quality__actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.all-excluded-card {
  padding: 28px 20px;
  border-radius: var(--radius-lg);
  border: 1px dashed var(--color-border-strong);
  background: var(--color-surface-base);
  display: grid;
  justify-items: center;
  gap: 10px;
  text-align: center;
  color: var(--color-text-secondary);
}
.all-excluded-card p {
  margin: 0;
}

/* 12 列统一 Bento 网格，同行卡片严格等高对齐 */
.bento-grid {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 12px;
  align-items: stretch;
  min-width: 0;
}
.col-6 {
  grid-column: span 6;
}
.col-12 {
  grid-column: span 12;
}

.chapter-divider {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 6px;
}
.chapter-divider__idx {
  font-size: 11px;
  font-weight: 700;
  color: var(--color-brand-700);
  font-variant-numeric: tabular-nums;
}
.chapter-divider__title {
  font-size: 12.5px;
  font-weight: var(--weight-semibold);
  color: var(--color-text-secondary);
  white-space: nowrap;
}
.chapter-divider__rule {
  flex: 1;
  height: 1px;
  background: var(--color-border-subtle);
}

.bento-q-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 16px 18px 13px;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
  background: var(--color-surface-base);
  scroll-margin-top: 16px;
  transition: border-color var(--duration-fast) ease;
}
.bento-q-card.is-filter-source {
  border-color: var(--color-brand-500);
}
.q-card__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.q-card__title-wrap {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}
.q-card__code {
  flex: none;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}
.summary-title {
  margin: 0;
  font-size: var(--font-size-body);
  font-weight: 600;
  line-height: 1.4;
  color: var(--color-text-primary);
  overflow-wrap: anywhere;
}
.q-card__right {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.q-card__badge {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.q-card__badge strong {
  font-size: var(--font-size-body-sm);
  font-weight: 700;
  color: var(--color-text-primary);
}
.q-card__badge span {
  font-size: 11px;
  color: var(--color-text-tertiary);
}
.q-analyze-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  height: 26px;
  min-width: 26px;
  padding: 0 7px;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard);
}
.q-analyze-trigger:hover {
  border-color: var(--color-border-strong);
  background: var(--color-surface-muted);
  color: var(--color-text-primary);
}
.q-analyze-trigger:focus-visible {
  outline: var(--focus-width) solid var(--focus-color);
  outline-offset: var(--focus-offset);
}
.q-analyze-trigger.is-has-runs {
  padding: 0 7px;
  border-color: rgb(var(--color-brand-500-rgb) / 0.24);
  background: rgb(var(--color-brand-500-rgb) / 0.08);
  color: var(--color-brand-700);
  font-weight: 600;
}
.q-analyze-trigger.is-has-runs:hover {
  background: rgb(var(--color-brand-500-rgb) / 0.14);
}
.analyze-menu {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 272px;
  max-width: calc(100vw - 48px);
  min-width: 0;
  box-sizing: border-box;
}
.analyze-menu__section {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  min-width: 0;
}
.analyze-menu__label {
  padding: 2px 8px 3px;
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-tertiary);
}
.analyze-menu__footer {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  min-width: 0;
  padding-top: 6px;
  border-top: 1px solid var(--color-border-subtle);
}
.analyze-menu__item {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  overflow: hidden;
  padding: 7px 8px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-primary);
  font: inherit;
  font-size: var(--font-size-body-sm);
  text-align: left;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard);
}
.analyze-menu__item:hover {
  background: var(--color-surface-muted);
}
.analyze-menu__item:focus-visible {
  outline: var(--focus-width) solid var(--focus-color);
  outline-offset: -2px;
}
.analyze-menu__item--ai {
  color: var(--color-brand-700);
  font-weight: 500;
}
.analyze-menu__item--ai:hover {
  background: rgb(var(--color-brand-500-rgb) / 0.08);
}
.analyze-menu__item--muted {
  color: var(--color-text-secondary);
}
.analyze-menu__kind {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--radius-xs);
  background: var(--color-surface-muted);
  color: var(--color-text-secondary);
  font-size: 11px;
  font-weight: 500;
}
.analyze-menu__title {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.analyze-menu__arrow {
  flex: none;
  color: var(--color-text-tertiary);
}

.q-card__body {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-width: 0;
}
.q-card__empty {
  margin: 0;
  padding: 16px 0;
  text-align: center;
  font-size: var(--font-size-caption);
  color: var(--color-text-tertiary);
}

.q-card__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 8px;
  border-top: 1px solid var(--color-border-subtle);
  font-size: 11.5px;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}
.q-card__meta,
.q-card__flags {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.summary-kind {
  color: var(--color-text-secondary);
}
.summary-kind--inferred {
  border-bottom: 1px dashed var(--color-border-strong);
}
.finding-flag-action {
  border: 0;
  padding: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--warning-text);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.finding-flag-action:focus-visible {
  outline: var(--focus-width) solid var(--focus-color);
  outline-offset: var(--focus-offset);
}
@media (pointer: coarse) {
  .q-analyze-trigger {
    min-width: var(--hit-min);
    min-height: var(--hit-min);
  }
  .analyze-menu__item,
  .finding-flag-action {
    min-height: var(--hit-min);
  }
  .finding-flag-action {
    display: inline-flex;
    align-items: center;
    padding-inline: var(--space-1);
  }
}
.q-card__flag-muted {
  color: var(--color-text-tertiary);
}

.text-card-body {
  display: grid;
  gap: 10px;
  min-width: 0;
}
.text-entries {
  display: grid;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.text-entries li {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  font-size: 12.5px;
  min-width: 0;
}
.text-entry-body {
  min-width: 0;
  overflow-wrap: anywhere;
  line-height: 1.45;
}
.text-entry-count {
  flex: none;
  font-size: 11px;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}
.text-more {
  display: grid;
  justify-items: start;
  gap: 2px;
}
.text-more p {
  margin: 0;
}

.collect-next-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 16px;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
  background: var(--color-surface-base);
}
.collect-next-strip__text {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-secondary);
}

@media (max-width: 1024px) {
  .kpi-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 767.98px) {
  .kpi-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .col-6 {
    grid-column: span 12;
  }
  .bento-q-card {
    padding: 14px;
  }
}
</style>
