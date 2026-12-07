<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { ChoiceSummary, MatrixSummary, OrdinalSummary, TextSummary } from "../../lib/summary.js";

const props = defineProps<{
  summary: MatrixSummary;
}>();

const { t } = useI18n();
const showRawTable = ref(false);
const TEXT_CLIP = 120;
const MATRIX_TEXT_VISIBLE = 4;

function truncate(text: string): string {
  return text.length > TEXT_CLIP ? `${text.slice(0, TEXT_CLIP)}…` : text;
}

function fmtMean(value: number | null): string {
  return value === null ? "—" : value.toFixed(2);
}

// 统一顺序色阶（从左到右由浅暖灰过渡到沉稳主色），与整页水平条体系同源、扫读成本极低。
function scaleStepColor(index: number, total: number, isBipolar: boolean): { bg: string; lightText: boolean } {
  if (isBipolar && total >= 5) {
    const mid = (total - 1) / 2;
    if (Math.abs(index - mid) < 0.01) {
      return { bg: "var(--color-border-strong)", lightText: false };
    }
    if (index < mid) {
      const strong = (mid - index) / mid > 0.65;
      return strong
        ? { bg: "color-mix(in srgb, var(--color-danger-500) 78%, var(--color-surface-base))", lightText: true }
        : { bg: "color-mix(in srgb, var(--color-danger-500) 36%, var(--color-surface-base))", lightText: false };
    }
    const strong = (index - mid) / mid > 0.65;
    return strong
      ? { bg: "var(--color-brand-500)", lightText: true }
      : { bg: "color-mix(in srgb, var(--color-brand-500) 52%, var(--color-surface-base))", lightText: false };
  }
  const ratio = total <= 1 ? 1 : index / (total - 1);
  if (ratio < 0.25) return { bg: "color-mix(in srgb, var(--color-brand-500) 16%, var(--color-surface-muted))", lightText: false };
  if (ratio < 0.5) return { bg: "color-mix(in srgb, var(--color-brand-500) 38%, var(--color-surface-muted))", lightText: false };
  if (ratio < 0.75) return { bg: "color-mix(in srgb, var(--color-brand-500) 68%, var(--color-surface-muted))", lightText: true };
  return { bg: "var(--color-brand-600)", lightText: true };
}

const legendItems = computed(() =>
  props.summary.scaleLabels.map((label, idx) => ({
    label,
    color: scaleStepColor(idx, props.summary.scaleLabels.length, props.summary.isBipolarLikert).bg,
  })),
);

const ordinalRows = computed(() => {
  if (props.summary.rowView !== "ordinal") return [];
  return props.summary.rows.map((row) => {
    const s = row.summary as OrdinalSummary;
    const total = s.buckets.length;
    const segs = s.buckets.map((b, idx) => {
      const pct = s.answered > 0 ? (b.count / s.answered) * 100 : 0;
      const tone = scaleStepColor(idx, total, props.summary.isBipolarLikert);
      return {
        label: b.label,
        count: b.count,
        pct,
        color: tone.bg,
        lightText: tone.lightText,
      };
    });
    return { id: row.id, label: row.label, summary: s, segs };
  });
});

const multiMatrix = computed(() => {
  if (props.summary.rowView !== "multi") return null;
  return {
    columns: props.summary.scaleLabels,
    rows: props.summary.rows.map((row) => {
      const s = row.summary as ChoiceSummary;
      return {
        id: row.id,
        label: row.label,
        answered: s.answered,
        cells: s.options.map((opt) => {
          const pct = s.answered > 0 ? (opt.count / s.answered) * 100 : 0;
          return {
            id: opt.id,
            label: opt.label,
            count: opt.count,
            pct,
            alpha: s.answered > 0 ? Math.min(0.82, (pct / 100) * 0.82) : 0,
          };
        }),
      };
    }),
  };
});

const textRows = computed(() =>
  props.summary.rowView === "text"
    ? props.summary.rows.map((row) => ({
        id: row.id,
        label: row.label,
        summary: row.summary as TextSummary,
      }))
    : [],
);
</script>

<template>
  <div class="collect-matrix">
    <!-- 1. Likert / 有序矩阵：每题项一行 100% 顺序堆叠横条 + 均值 -->
    <template v-if="summary.rowView === 'ordinal'">
      <div class="matrix-topbar">
        <div class="matrix-legend" role="list" :aria-label="t('surveys.report.scaleLegend')">
          <span v-for="item in legendItems" :key="item.label" class="matrix-legend__item" role="listitem">
            <span class="matrix-legend__swatch" :style="{ background: item.color }" aria-hidden="true" />
            <span>{{ item.label }}</span>
          </span>
        </div>
        <button type="button" class="matrix-toggle-btn" @click="showRawTable = !showRawTable">
          {{ showRawTable ? t("surveys.report.hideMatrixTable") : t("surveys.report.showMatrixTable") }}
        </button>
      </div>

      <div class="likert-rows">
        <div v-for="row in ordinalRows" :key="row.id" class="likert-row">
          <div class="likert-row__label">
            <span class="matrix-row-label" :title="row.label">{{ row.label }}</span>
            <span class="likert-row__n">n={{ row.summary.answered }}</span>
          </div>

          <div
            class="likert-seq-track"
            role="img"
            :aria-label="`${row.label}: ${t('surveys.stat.mean')} ${fmtMean(row.summary.mean)}`"
          >
            <span
              v-for="(seg, idx) in row.segs"
              :key="idx"
              class="likert-seg"
              :class="{ 'is-light-text': seg.lightText }"
              :style="{ width: `${seg.pct}%`, background: seg.color }"
              :title="`${seg.label}: ${seg.count} (${Math.round(seg.pct)}%)`"
            >
              <template v-if="seg.pct >= 12">{{ Math.round(seg.pct) }}%</template>
            </span>
          </div>

          <div class="likert-row__stats">
            <strong class="likert-row__mean">{{ fmtMean(row.summary.mean) }}</strong>
            <span v-if="row.summary.top2Percent !== null" class="likert-row__top2">
              {{ t("surveys.report.top2Short", { pct: `${Math.round(row.summary.top2Percent)}%` }) }}
            </span>
          </div>
        </div>
      </div>

      <div v-if="showRawTable" class="matrix-table-wrap">
        <table class="matrix-raw-table">
          <thead>
            <tr>
              <th>{{ t("surveys.report.matrixItemCol") }}</th>
              <th class="num">n</th>
              <th v-for="col in summary.scaleLabels" :key="col" class="num">{{ col }}</th>
              <th class="num">{{ t("surveys.stat.mean") }}</th>
              <th class="num">SD</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in ordinalRows" :key="row.id">
              <td>{{ row.label }}</td>
              <td class="num">{{ row.summary.answered }}</td>
              <td v-for="b in row.summary.buckets" :key="b.id" class="num">
                {{ b.count }}
                <span class="cell-pct">
                  ({{ row.summary.answered ? Math.round((b.count / row.summary.answered) * 100) : 0 }}%)
                </span>
              </td>
              <td class="num"><strong>{{ fmtMean(row.summary.mean) }}</strong></td>
              <td class="num">{{ fmtMean(row.summary.sd) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- 2. 矩阵多选：紧凑比例热力矩阵表 -->
    <template v-else-if="multiMatrix">
      <div class="matrix-table-wrap">
        <table class="heatmap-table">
          <thead>
            <tr>
              <th>{{ t("surveys.report.matrixItemCol") }}</th>
              <th class="num">n</th>
              <th v-for="col in multiMatrix.columns" :key="col" class="num">{{ col }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in multiMatrix.rows" :key="row.id">
              <td class="matrix-row-label">{{ row.label }}</td>
              <td class="num heatmap-n">{{ row.answered }}</td>
              <td
                v-for="cell in row.cells"
                :key="cell.id"
                class="num heatmap-cell"
                :class="{ 'is-dark-cell': cell.pct >= 58 }"
                :style="{
                  backgroundColor:
                    cell.count > 0
                      ? `rgb(var(--color-brand-500-rgb, 234 88 12) / ${cell.alpha.toFixed(2)})`
                      : 'transparent',
                }"
              >
                <template v-if="cell.count > 0">
                  <strong>{{ Math.round(cell.pct) }}%</strong>
                  <span class="heatmap-count">{{ cell.count }}</span>
                </template>
                <span v-else class="heatmap-zero">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- 3. 矩阵填空 / 多项填空：双列紧凑展示 -->
    <template v-else>
      <div class="matrix-text-grid">
        <div v-for="row in textRows" :key="row.id" class="matrix-text-row">
          <div class="matrix-text-row__head">
            <h4 class="matrix-row-label">{{ row.label }}</h4>
            <span class="likert-row__n">{{ t("surveys.summary.rowTotal", { n: row.summary.answered }) }}</span>
          </div>
          <ul class="matrix-text-entries">
            <li v-for="entry in row.summary.entries.slice(0, MATRIX_TEXT_VISIBLE)" :key="entry.text">
              <span class="matrix-text-body" :title="entry.text">{{ truncate(entry.text) }}</span>
              <span v-if="entry.count > 1" class="matrix-text-count">×{{ entry.count }}</span>
            </li>
            <li v-if="!row.summary.entries.length" class="tw:text-muted">
              {{ t("surveys.summary.noAnswers") }}
            </li>
          </ul>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.collect-matrix {
  display: grid;
  gap: 10px;
  min-width: 0;
}
.matrix-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.matrix-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  font-size: 11.5px;
  color: var(--color-text-secondary);
}
.matrix-legend__item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.matrix-legend__swatch {
  width: 9px;
  height: 9px;
  border-radius: var(--radius-xs);
  flex: none;
}
.matrix-toggle-btn {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--color-text-tertiary);
  font-size: 11.5px;
  cursor: pointer;
}
.matrix-toggle-btn:hover {
  color: var(--color-brand-600);
}
.likert-rows {
  display: grid;
  gap: 7px;
}
.likert-row {
  display: grid;
  grid-template-columns: minmax(110px, 210px) minmax(0, 1fr) minmax(88px, 118px);
  align-items: center;
  gap: 12px;
}
.likert-row__label {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.matrix-row-label {
  margin: 0;
  font-size: var(--font-size-body-sm);
  font-weight: 500;
  color: var(--color-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.likert-row__n {
  flex: none;
  font-size: 11px;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}
.likert-seq-track {
  display: flex;
  height: 20px;
  border-radius: var(--radius-xs);
  overflow: hidden;
  background: var(--color-surface-muted);
}
.likert-seg {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-primary);
  overflow: hidden;
  white-space: nowrap;
}
.likert-seg.is-light-text {
  color: var(--color-text-inverse, var(--color-surface-base));
}
.likert-row__stats {
  display: flex;
  align-items: baseline;
  justify-content: flex-end;
  gap: 8px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.likert-row__mean {
  font-size: var(--font-size-body-sm);
  font-weight: 650;
  color: var(--color-text-primary);
}
.likert-row__top2 {
  font-size: 11px;
  color: var(--color-text-tertiary);
}
.matrix-table-wrap {
  width: 100%;
  overflow-x: auto;
}
.matrix-raw-table,
.heatmap-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  border-top: 1px solid var(--color-border-strong);
  border-bottom: 1px solid var(--color-border-strong);
}
.matrix-raw-table th,
.heatmap-table th {
  text-align: left;
  padding: 6px 8px;
  font-weight: 600;
  color: var(--color-text-secondary);
  border-bottom: 1px solid var(--color-border-subtle);
  white-space: nowrap;
}
.matrix-raw-table td,
.heatmap-table td {
  padding: 6px 8px;
  border-bottom: 1px solid var(--color-border-subtle);
}
.matrix-raw-table tbody tr:last-child td,
.heatmap-table tbody tr:last-child td {
  border-bottom: 0;
}
.matrix-raw-table th.num,
.matrix-raw-table td.num,
.heatmap-table th.num,
.heatmap-table td.num {
  text-align: right;
}
.cell-pct {
  color: var(--color-text-tertiary);
  font-size: 11px;
}
.heatmap-n {
  color: var(--color-text-tertiary);
}
.heatmap-cell {
  border-radius: var(--radius-xs);
  color: var(--color-text-primary);
}
.heatmap-cell.is-dark-cell {
  color: var(--color-text-inverse, var(--color-surface-base));
}
.heatmap-cell.is-dark-cell .heatmap-count {
  color: var(--color-text-inverse, var(--color-surface-base));
  opacity: 0.82;
}
.heatmap-count {
  margin-left: 4px;
  font-size: 10.5px;
  color: var(--color-text-tertiary);
}
.heatmap-zero {
  color: var(--color-text-tertiary);
  opacity: 0.45;
}
.matrix-text-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.matrix-text-row {
  display: grid;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--color-surface-muted);
}
.matrix-text-row__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.matrix-text-entries {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 4px;
  font-size: 12.5px;
}
.matrix-text-entries li {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.matrix-text-body {
  overflow-wrap: anywhere;
}
.matrix-text-count {
  flex: none;
  font-size: 11px;
  color: var(--color-text-tertiary);
}
@media (max-width: 640px) {
  .likert-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
  }
  .likert-row__stats {
    justify-content: flex-start;
  }
  .matrix-text-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
