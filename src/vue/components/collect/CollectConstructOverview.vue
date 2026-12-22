<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { ArrowUpRight } from "lucide-vue-next";
import type { ConstructOverview, ConstructScoreSummary } from "../../lib/collect-report.js";
import type { SurveysRelatedRunItem } from "../../research-host.js";

const props = defineProps<{
  overview: ConstructOverview;
  canAnalyze?: boolean;
  relatedRuns?: SurveysRelatedRunItem[];
}>();

const emit = defineEmits<{
  "jump-question": [questionId: string];
  "open-analyze-menu": [
    payload: {
      event: Event;
      anchorKey: string;
      variableId: string;
      matchIds: string[];
      title: string;
      targetKind: "construct";
    },
  ];
}>();

const { t } = useI18n();

function fmt(value: number | null): string {
  return value === null ? "—" : value.toFixed(2);
}

function fillPct(value: number | null, min: number | null, max: number | null): number {
  if (value === null || min === null || max === null || max <= min) return 0;
  return Math.max(4, Math.min(100, ((value - min) / (max - min)) * 100));
}

function targetVariableId(item: ConstructScoreSummary): string | null {
  if (item.scored) return `construct:${item.id}`;
  return item.variableIds[0] ?? null;
}

function matchIdsFor(item: ConstructScoreSummary): string[] {
  return [`construct:${item.id}`, ...item.variableIds];
}

function relatedRunCount(item: ConstructScoreSummary): number {
  if (!props.relatedRuns?.length) return 0;
  const set = new Set(matchIdsFor(item));
  return props.relatedRuns.filter((r) => r.variableIds.some((id) => set.has(id))).length;
}

function openMenu(event: Event, item: ConstructScoreSummary) {
  const variableId = targetVariableId(item);
  if (!variableId) return;
  emit("open-analyze-menu", {
    event,
    anchorKey: `construct:${item.id}`,
    variableId,
    matchIds: matchIdsFor(item),
    title: item.label,
    targetKind: "construct",
  });
}
</script>

<template>
  <article id="collect-constructs" class="bento-card construct-card">
    <header class="bento-card__head">
      <h4 class="bento-card__title">{{ t("surveys.report.constructTitle") }}</h4>
      <span
        v-if="overview.comparableScale && overview.sharedMin !== null && overview.sharedMax !== null"
        class="bento-card__stat"
      >
        {{ overview.sharedMin }}–{{ overview.sharedMax }}
      </span>
    </header>

    <div class="construct-list">
      <div v-for="item in overview.items" :key="item.id" class="construct-row">
        <span class="construct-name" :title="item.label">{{ item.label }}</span>
        <span
          v-if="item.scored && (overview.comparableScale || (item.scaleMin !== null && item.scaleMax !== null))"
          class="construct-track"
          aria-hidden="true"
        >
          <span
            class="construct-fill"
            :style="{
              width: `${fillPct(item.mean, overview.comparableScale ? overview.sharedMin : item.scaleMin, overview.comparableScale ? overview.sharedMax : item.scaleMax)}%`,
            }"
          />
        </span>
        <span v-else class="construct-unscored">
          {{ t("surveys.report.constructItemsCount", { n: item.questionIds.length }) }}
        </span>
        <span class="construct-val mw-size-sm">
          <template v-if="item.scored">
            <strong>{{ fmt(item.mean) }}</strong>
            <span v-if="item.sd !== null" class="construct-sd">±{{ fmt(item.sd) }}</span>
          </template>
          <button
            v-if="canAnalyze && targetVariableId(item)"
            type="button"
            class="construct-analyze-btn"
            :class="{ 'is-has-runs': relatedRunCount(item) > 0 }"
            :aria-label="t('surveys.quality.analyzeVariable')"
            v-tooltip.bottom="
              relatedRunCount(item) > 0
                ? t('surveys.report.analyzeHasRunsTooltip', { n: relatedRunCount(item) })
                : t('surveys.quality.analyzeVariable')
            "
            @click="openMenu($event, item)"
          >
            <span v-if="relatedRunCount(item) > 0" class="construct-analyze-btn__count">{{ relatedRunCount(item) }}</span>
            <span v-else>{{ t("surveys.quality.analyzeVariable") }}</span>
            <ArrowUpRight :size="13" aria-hidden="true" />
          </button>
        </span>
      </div>
    </div>
  </article>
</template>

<style scoped>
.bento-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 18px;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
  background: var(--color-surface-base);
  min-width: 0;
}
.bento-card__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}
.bento-card__title {
  margin: 0;
  font-size: var(--font-size-body);
  font-weight: 600;
  color: var(--color-text-primary);
}
.bento-card__stat {
  font-size: 11.5px;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}
.construct-list {
  display: grid;
  gap: 8px;
}
.construct-row {
  display: grid;
  grid-template-columns: minmax(70px, 130px) minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
}
.construct-name {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-primary);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.construct-track {
  height: 9px;
  border-radius: var(--radius-xs);
  background: var(--color-surface-muted);
  overflow: hidden;
}
.construct-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--color-brand-500);
}
.construct-unscored {
  font-size: 11.5px;
  color: var(--color-text-tertiary);
}
.construct-val {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--font-size-body-sm);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.construct-sd {
  font-size: 11px;
  color: var(--color-text-tertiary);
}
.construct-analyze-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  height: 24px;
  min-width: 24px;
  padding: 0 4px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard);
}
.construct-analyze-btn:hover {
  background: var(--color-surface-muted);
  color: var(--color-text-primary);
}
.construct-analyze-btn:focus-visible {
  outline: var(--focus-width) solid var(--focus-color);
  outline-offset: var(--focus-offset);
}
@media (pointer: coarse) {
  .construct-analyze-btn {
    min-width: var(--hit-min);
    min-height: var(--hit-min);
  }
}
.construct-analyze-btn.is-has-runs {
  padding: 0 6px;
  border-color: rgb(var(--color-brand-500-rgb) / 0.24);
  background: rgb(var(--color-brand-500-rgb) / 0.08);
  color: var(--color-brand-700);
}
.construct-analyze-btn.is-has-runs:hover {
  background: rgb(var(--color-brand-500-rgb) / 0.14);
}
</style>
