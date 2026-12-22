<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { NpsSummary, NumberSummary, OrdinalSummary } from "../../lib/summary.js";

const props = defineProps<{
  ordinal?: OrdinalSummary | null;
  nps?: NpsSummary | null;
  number?: NumberSummary | null;
  activeKey?: string | null;
}>();

const emit = defineEmits<{
  select: [payload: { key: string; label: string; kind: "ordinal" | "nps-zone" }];
}>();

const { t } = useI18n();

function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined) return "—";
  return Number(v.toFixed(digits)).toLocaleString("en-US", { useGrouping: false });
}

function fmtPct(count: number, base: number): string {
  if (!base) return "0%";
  const p = Math.round((count / base) * 1000) / 10;
  return `${Number.isInteger(p) ? p : p.toFixed(1)}%`;
}

// 档位文案较长且档数 ≥ 6 时自动切横向条，避免竖柱底部标签挤成竖排碎字。
const ordinalUseHorizontal = computed(() => {
  const o = props.ordinal;
  if (!o) return false;
  const maxLen = Math.max(0, ...o.buckets.map((b) => b.label.length));
  return o.buckets.length >= 6 && maxLen > 5;
});

const ordinalCols = computed(() => {
  const o = props.ordinal;
  if (!o) return [];
  const max = Math.max(1, ...o.buckets.map((b) => b.count));
  const len = o.buckets.length;
  const highlightTop2 = o.top2Percent !== null && len >= 4;
  return o.buckets.map((b, idx) => ({
    ...b,
    pct: o.answered > 0 ? (b.count / o.answered) * 100 : 0,
    heightPct: b.count > 0 ? Math.max(6, Math.round((b.count / max) * 100)) : 2,
    isHighlight: highlightTop2 && idx >= len - 2,
    isActive: props.activeKey === b.id,
    isDimmed: Boolean(props.activeKey && props.activeKey !== b.id),
  }));
});

const npsSegments = computed(() => {
  const n = props.nps;
  if (!n) return null;
  const detPct = n.answered > 0 ? (n.detractors / n.answered) * 100 : 0;
  const pasPct = n.answered > 0 ? (n.passives / n.answered) * 100 : 0;
  const proPct = n.answered > 0 ? (n.promoters / n.answered) * 100 : 0;
  const maxBucket = Math.max(1, ...n.buckets.map((b) => b.count));
  return {
    detPct,
    pasPct,
    proPct,
    signedNet: n.netPercent > 0 ? `+${n.netPercent}` : String(n.netPercent),
    bars: n.buckets.map((b) => {
      const score = Number(b.id);
      return {
        ...b,
        heightPct: b.count > 0 ? Math.max(6, Math.round((b.count / maxBucket) * 100)) : 2,
        zone: score >= 9 ? "promoter" : score >= 7 ? "passive" : "detractor",
      };
    }),
  };
});

const numberHist = computed(() => {
  const n = props.number;
  if (!n || !n.buckets.length) return [];
  const max = Math.max(1, ...n.buckets.map((b) => b.count));
  return n.buckets.map((b) => ({
    ...b,
    heightPct: b.count > 0 ? Math.max(6, Math.round((b.count / max) * 100)) : 2,
  }));
});
</script>

<template>
  <!-- 1. 量表 / 评分：默认纵向柱状图（长标签自动转横条），点击柱子联动筛选 -->
  <div v-if="ordinal" class="ordinal-block">
    <div v-if="ordinalUseHorizontal" class="ord-hlist">
      <button
        v-for="col in ordinalCols"
        :key="col.id"
        type="button"
        class="ord-hrow"
        :class="{
          'is-highlight': col.isHighlight && !activeKey,
          'is-active': col.isActive,
          'is-dimmed': col.isDimmed,
        }"
        @click="emit('select', { key: col.id, label: col.label, kind: 'ordinal' })"
      >
        <span class="ord-hlabel" :title="col.label">{{ col.label }}</span>
        <span class="ord-htrack" aria-hidden="true">
          <span class="ord-hfill" :style="{ width: `${Math.min(100, col.pct)}%` }" />
        </span>
        <span class="ord-hnum">{{ col.count }} · <strong>{{ fmtPct(col.count, ordinal.answered) }}</strong></span>
      </button>
    </div>

    <div
      v-else
      class="col-chart"
      :style="{ '--col-count': Math.max(1, ordinalCols.length) }"
      role="list"
    >
      <button
        v-for="col in ordinalCols"
        :key="col.id"
        type="button"
        class="col-chart__item"
        :class="{
          'is-highlight': col.isHighlight && !activeKey,
          'is-active': col.isActive,
          'is-dimmed': col.isDimmed,
        }"
        role="listitem"
        @click="emit('select', { key: col.id, label: col.label, kind: 'ordinal' })"
      >
        <span class="col-chart__val">{{ fmtPct(col.count, ordinal.answered) }}</span>
        <span class="col-chart__track" aria-hidden="true">
          <span class="col-chart__fill" :style="{ height: `${col.heightPct}%` }" />
        </span>
        <span class="col-chart__label" :title="col.label">{{ col.label }}</span>
      </button>
    </div>

    <div class="sub-metrics">
      <span v-if="ordinal.median !== null">{{ t("surveys.stat.median") }} <strong>{{ fmtNum(ordinal.median, 1) }}</strong></span>
      <span v-if="ordinal.top2Percent !== null">{{ t("surveys.report.top2Label") }} <strong>{{ Math.round(ordinal.top2Percent) }}%</strong></span>
      <span v-if="ordinal.sd !== null">SD <strong>{{ fmtNum(ordinal.sd) }}</strong></span>
    </div>
  </div>

  <!-- 2. NPS：紧凑净值 + 100% 互动三段条 + 精简三列数字 -->
  <div v-else-if="nps && npsSegments" class="nps-block">
    <div class="nps-band" role="group" :aria-label="`NPS ${npsSegments.signedNet}`">
      <button
        v-if="npsSegments.detPct > 0"
        type="button"
        class="nps-band__seg nps-band__seg--detractor"
        :class="{ 'is-dimmed': activeKey && activeKey !== 'detractor' }"
        :style="{ width: `${npsSegments.detPct}%` }"
        @click="emit('select', { key: 'detractor', label: t('surveys.summary.detractors'), kind: 'nps-zone' })"
      >
        <template v-if="npsSegments.detPct >= 14">{{ Math.round(npsSegments.detPct) }}%</template>
      </button>
      <button
        v-if="npsSegments.pasPct > 0"
        type="button"
        class="nps-band__seg nps-band__seg--passive"
        :class="{ 'is-dimmed': activeKey && activeKey !== 'passive' }"
        :style="{ width: `${npsSegments.pasPct}%` }"
        @click="emit('select', { key: 'passive', label: t('surveys.summary.passives'), kind: 'nps-zone' })"
      >
        <template v-if="npsSegments.pasPct >= 14">{{ Math.round(npsSegments.pasPct) }}%</template>
      </button>
      <button
        v-if="npsSegments.proPct > 0"
        type="button"
        class="nps-band__seg nps-band__seg--promoter"
        :class="{ 'is-dimmed': activeKey && activeKey !== 'promoter' }"
        :style="{ width: `${npsSegments.proPct}%` }"
        @click="emit('select', { key: 'promoter', label: t('surveys.summary.promoters'), kind: 'nps-zone' })"
      >
        <template v-if="npsSegments.proPct >= 14">{{ Math.round(npsSegments.proPct) }}%</template>
      </button>
    </div>

    <dl class="nps-segments">
      <div
        class="nps-segment"
        :class="{ 'is-dimmed': activeKey && activeKey !== 'detractor' }"
        @click="emit('select', { key: 'detractor', label: t('surveys.summary.detractors'), kind: 'nps-zone' })"
      >
        <dt><span class="nps-dot nps-dot--detractor" />{{ t("surveys.summary.detractors") }}</dt>
        <dd>{{ nps.detractors }} · {{ fmtPct(nps.detractors, nps.answered) }}</dd>
      </div>
      <div
        class="nps-segment"
        :class="{ 'is-dimmed': activeKey && activeKey !== 'passive' }"
        @click="emit('select', { key: 'passive', label: t('surveys.summary.passives'), kind: 'nps-zone' })"
      >
        <dt><span class="nps-dot nps-dot--passive" />{{ t("surveys.summary.passives") }}</dt>
        <dd>{{ nps.passives }} · {{ fmtPct(nps.passives, nps.answered) }}</dd>
      </div>
      <div
        class="nps-segment"
        :class="{ 'is-dimmed': activeKey && activeKey !== 'promoter' }"
        @click="emit('select', { key: 'promoter', label: t('surveys.summary.promoters'), kind: 'nps-zone' })"
      >
        <dt><span class="nps-dot nps-dot--promoter" />{{ t("surveys.summary.promoters") }}</dt>
        <dd>{{ nps.promoters }} · {{ fmtPct(nps.promoters, nps.answered) }}</dd>
      </div>
    </dl>

    <details class="nps-distribution">
      <summary>{{ t("surveys.summary.scoreDistribution") }}</summary>
      <div class="nps-hist">
        <div
          v-for="bar in npsSegments.bars"
          :key="bar.id"
          class="nps-hist__col"
          :class="`is-${bar.zone}`"
        >
          <span class="nps-hist__cnt">{{ bar.count || "" }}</span>
          <span class="nps-hist__track">
            <span class="nps-hist__fill" :style="{ height: `${bar.heightPct}%` }" />
          </span>
          <span class="nps-hist__lbl">{{ bar.label }}</span>
        </div>
      </div>
    </details>
  </div>

  <!-- 3. 数值题：简洁柱状直方图 + 底部四分位摘要 -->
  <div v-else-if="number" class="number-block">
    <div
      v-if="numberHist.length"
      class="col-chart col-chart--hist"
      :style="{ '--col-count': numberHist.length }"
    >
      <div v-for="b in numberHist" :key="b.label" class="col-chart__item is-static is-highlight">
        <span class="col-chart__val">{{ b.count || "" }}</span>
        <span class="col-chart__track" aria-hidden="true">
          <span class="col-chart__fill" :style="{ height: `${b.heightPct}%` }" />
        </span>
        <span class="col-chart__label" :title="b.label">{{ b.label }}</span>
      </div>
    </div>

    <div class="sub-metrics">
      <span>{{ t("surveys.stat.median") }} <strong>{{ fmtNum(number.median) }}</strong></span>
      <span v-if="number.q1 !== null && number.q3 !== null">Q1–Q3 <strong>{{ fmtNum(number.q1, 1) }}–{{ fmtNum(number.q3, 1) }}</strong></span>
      <span>{{ t("surveys.minimum") }}–{{ t("surveys.maximum") }} <strong>{{ fmtNum(number.min) }}–{{ fmtNum(number.max) }}</strong></span>
    </div>
  </div>
</template>

<style scoped>
.ordinal-block,
.nps-block,
.number-block {
  display: grid;
  gap: 10px;
  min-width: 0;
}
.col-chart {
  display: grid;
  grid-template-columns: repeat(var(--col-count, 5), minmax(0, 1fr));
  gap: 8px;
  align-items: end;
}
.col-chart__item {
  display: grid;
  justify-items: center;
  gap: 4px;
  min-width: 0;
  padding: 2px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  font: inherit;
  cursor: pointer;
  transition: opacity var(--duration-fast) ease, background var(--duration-fast) ease;
}
.col-chart__item.is-static {
  cursor: default;
}
.col-chart__item:not(.is-static):hover {
  background: var(--color-bg-hover);
}
.col-chart__item:focus-visible,
.ord-hrow:focus-visible,
.nps-band__seg:focus-visible {
  outline: var(--focus-width) solid var(--focus-color);
  outline-offset: var(--focus-offset);
}
.col-chart__item.is-dimmed .col-chart__fill {
  opacity: 0.3;
}
.col-chart__val {
  min-height: 15px;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-secondary);
}
.col-chart__track {
  width: 100%;
  max-width: 38px;
  height: 92px;
  display: flex;
  align-items: flex-end;
  border-bottom: 1px solid var(--color-border-subtle);
}
.col-chart__fill {
  width: 100%;
  border-radius: var(--radius-xs) var(--radius-xs) 0 0;
  background: color-mix(in srgb, var(--color-info-500) 58%, var(--color-surface-base));
}
.col-chart__item.is-highlight .col-chart__fill,
.col-chart__item.is-active .col-chart__fill {
  background: var(--color-brand-500);
}
.col-chart__label {
  width: 100%;
  text-align: center;
  font-size: 11px;
  color: var(--color-text-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ord-hlist {
  display: grid;
  gap: 4px;
}
.ord-hrow {
  display: grid;
  grid-template-columns: minmax(4rem, 7.5rem) minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 3px 6px;
  margin: 0 -6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.ord-hrow:hover {
  background: var(--color-bg-hover);
}
.ord-hrow.is-dimmed .ord-hfill {
  opacity: 0.32;
}
.ord-hlabel {
  font-size: 12px;
  color: var(--color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ord-htrack {
  height: 8px;
  border-radius: var(--radius-xs);
  background: var(--color-surface-muted);
  overflow: hidden;
}
.ord-hfill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: color-mix(in srgb, var(--color-info-500) 58%, var(--color-surface-base));
}
.ord-hrow.is-highlight .ord-hfill,
.ord-hrow.is-active .ord-hfill {
  background: var(--color-brand-500);
}
.ord-hnum {
  font-size: 11.5px;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ord-hnum strong {
  color: var(--color-text-primary);
}

.sub-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  font-size: 11.5px;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}
.sub-metrics strong {
  color: var(--color-text-secondary);
  font-weight: 600;
}

.nps-band {
  display: flex;
  height: 22px;
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: var(--color-surface-muted);
}
.nps-band__seg {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  padding: 0;
  font: inherit;
  font-size: 11px;
  font-weight: var(--weight-semibold);
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
  cursor: pointer;
  transition: opacity var(--duration-fast) ease, background var(--duration-fast) ease;
}
.nps-band__seg--detractor {
  background: var(--danger);
  color: var(--text-on-danger);
}
.nps-band__seg--passive {
  background: var(--fill-strong);
  color: var(--text-primary);
}
.nps-band__seg--promoter {
  background: var(--success-subtle);
  color: var(--success-text);
}
.nps-band__seg.is-dimmed {
  background: var(--fill-subtle);
  color: var(--text-secondary);
}
.nps-segments {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
}
.nps-segment {
  display: grid;
  gap: 2px;
  cursor: pointer;
  transition: opacity var(--duration-fast) ease;
}
.nps-segment.is-dimmed .nps-dot {
  opacity: 0.35;
}
.nps-segment dt {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--color-text-tertiary);
  font-size: 11.5px;
}
.nps-segment dd {
  margin: 0;
  font-size: var(--font-size-body-sm);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-primary);
}
.nps-dot {
  width: 7px;
  height: 7px;
  border-radius: var(--radius-pill);
  flex: none;
}
.nps-dot--detractor {
  background: var(--color-danger-500);
}
.nps-dot--passive {
  background: var(--color-border-strong);
}
.nps-dot--promoter {
  background: var(--color-success-500);
}
.nps-distribution summary {
  cursor: pointer;
  color: var(--color-text-tertiary);
  font-size: 11.5px;
}
.nps-hist {
  margin-top: 8px;
  display: grid;
  grid-template-columns: repeat(11, minmax(0, 1fr));
  gap: 4px;
  align-items: end;
}
.nps-hist__col {
  display: grid;
  justify-items: center;
  gap: 2px;
}
.nps-hist__cnt {
  min-height: 13px;
  font-size: 10px;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}
.nps-hist__track {
  width: 100%;
  height: 60px;
  display: flex;
  align-items: flex-end;
  border-bottom: 1px solid var(--color-border-subtle);
}
.nps-hist__fill {
  width: 100%;
  border-radius: var(--radius-xs) var(--radius-xs) 0 0;
  background: var(--color-border-strong);
}
.nps-hist__col.is-detractor .nps-hist__fill {
  background: var(--color-danger-500);
  opacity: 0.78;
}
.nps-hist__col.is-promoter .nps-hist__fill {
  background: var(--color-success-500);
}
.nps-hist__lbl {
  font-size: 10px;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}
</style>
