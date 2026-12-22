<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { ChoiceSummary, RankingSummary } from "../../lib/summary.js";

const props = defineProps<{
  choice?: ChoiceSummary | null;
  ranking?: RankingSummary | null;
  /** 单选 2–5 项默认环形图，可由卡片头部按钮切换回横向条形图。 */
  mode?: "donut" | "bar";
  /** 联动筛选命中项 id；非空时高亮命中项、淡化其余项。 */
  activeKey?: string | null;
}>();

const emit = defineEmits<{
  select: [payload: { key: string; label: string }];
}>();

const { t } = useI18n();
const sortByCount = ref(false);
const showAllOptions = ref(false);
const COLLAPSE_THRESHOLD = 8;

// 飞书看板风低饱和语义色板（100% 基于设计 token 派生，浅暗色自动适配）。
const DONUT_PALETTE = [
  "var(--color-brand-500)",
  "var(--color-info-500)",
  "var(--color-success-500)",
  "color-mix(in srgb, var(--color-warning-500) 86%, var(--color-surface-base))",
  "color-mix(in srgb, var(--color-info-500) 56%, var(--color-danger-500))",
  "var(--color-border-strong)",
];

function pct(count: number, base: number): number {
  if (!base) return 0;
  return (count / base) * 100;
}

function fmtPct(percent: number): string {
  if (!percent) return "0%";
  const rounded = Math.round(percent * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`;
}

function fmtNum(v: number | null): string {
  if (v === null) return "—";
  return Number(v.toFixed(2)).toLocaleString("en-US", { useGrouping: false });
}

const useDonut = computed(() => {
  const c = props.choice;
  if (!c || c.multi) return false;
  if (props.mode === "bar") return false;
  if (props.mode === "donut") return c.options.length >= 2 && c.options.length <= 6;
  return c.options.length >= 2 && c.options.length <= 5;
});

const RADIUS = 46;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

const donutSlices = computed(() => {
  const c = props.choice;
  if (!c || !useDonut.value) return [];
  const totalCount = c.options.reduce((acc, o) => acc + o.count, 0);
  let offset = 0;
  return c.options.map((opt, idx) => {
    const share = totalCount > 0 ? opt.count / totalCount : 0;
    const rawLen = share * CIRCUMFERENCE;
    const gap = opt.count > 0 && c.options.filter((o) => o.count > 0).length > 1 ? 1.8 : 0;
    const dashLen = Math.max(0, rawLen - gap);
    const slice = {
      ...opt,
      percent: pct(opt.count, c.answered),
      color: DONUT_PALETTE[idx % DONUT_PALETTE.length]!,
      dashArray: `${dashLen} ${CIRCUMFERENCE - dashLen}`,
      dashOffset: -offset,
      isActive: props.activeKey === opt.id,
      isDimmed: Boolean(props.activeKey && props.activeKey !== opt.id),
    };
    offset += rawLen;
    return slice;
  });
});

const canSortChoice = computed(
  () => Boolean(props.choice && !useDonut.value && props.choice.options.length >= 4 && props.choice.answered > 0),
);

const choiceRows = computed(() => {
  const c = props.choice;
  if (!c) return [];
  const maxCount = Math.max(0, ...c.options.map((o) => o.count));
  const list = c.options.map((o, idx) => ({
    ...o,
    origIdx: idx,
    percent: pct(o.count, c.answered),
    isLeader: maxCount > 0 && o.count === maxCount,
    isActive: props.activeKey === o.id,
    isDimmed: Boolean(props.activeKey && props.activeKey !== o.id),
  }));
  if (sortByCount.value) {
    list.sort((a, b) => b.count - a.count || a.origIdx - b.origIdx);
  }
  return list;
});

const visibleChoiceRows = computed(() => {
  if (showAllOptions.value || choiceRows.value.length <= COLLAPSE_THRESHOLD) {
    return choiceRows.value;
  }
  return choiceRows.value.slice(0, COLLAPSE_THRESHOLD);
});

const hiddenChoiceCount = computed(() =>
  Math.max(0, choiceRows.value.length - visibleChoiceRows.value.length),
);

const rankingRows = computed(() => {
  const r = props.ranking;
  if (!r) return [];
  const maxRank = Math.max(1, r.rankLevels);
  return [...r.items]
    .sort((a, b) => (a.averageRank ?? Infinity) - (b.averageRank ?? Infinity))
    .map((item, idx) => {
      // 平均位次越接近 1 强度越高，线性映射到 12%–100%。
      const strength =
        item.averageRank !== null && maxRank > 1
          ? Math.max(12, Math.round(((maxRank - item.averageRank) / (maxRank - 1)) * 88 + 12))
          : item.averageRank !== null
            ? 100
            : 0;
      return {
        ...item,
        order: idx + 1,
        strength,
      };
    });
});
</script>

<template>
  <!-- 1. 环形图（2–5 项单选默认）：左环+中数字，右图例直标，点击即可联动筛选 -->
  <div v-if="useDonut && choice" class="donut-layout">
    <div class="donut-stage">
      <svg class="donut-svg" viewBox="0 0 120 120" role="img" :aria-label="choice.title">
        <circle class="donut-track" cx="60" cy="60" :r="RADIUS" />
        <circle
          v-for="slice in donutSlices"
          :key="slice.id"
          class="donut-arc"
          :class="{ 'is-active': slice.isActive, 'is-dimmed': slice.isDimmed }"
          cx="60"
          cy="60"
          :r="RADIUS"
          :stroke="slice.color"
          :stroke-dasharray="slice.dashArray"
          :stroke-dashoffset="slice.dashOffset"
          @click="emit('select', { key: slice.id, label: slice.label })"
        >
          <title>{{ slice.label }}: {{ slice.count }} ({{ fmtPct(slice.percent) }})</title>
        </circle>
      </svg>
      <div class="donut-center" aria-hidden="true">
        <strong>{{ choice.answered }}</strong>
        <span>{{ t("surveys.report.donutTotalLabel") }}</span>
      </div>
    </div>

    <ul class="donut-legend">
      <li v-for="slice in donutSlices" :key="slice.id">
        <button
          type="button"
          class="donut-legend__row"
          :class="{ 'is-active': slice.isActive, 'is-dimmed': slice.isDimmed }"
          @click="emit('select', { key: slice.id, label: slice.label })"
        >
          <span class="donut-legend__swatch" :style="{ background: slice.color }" aria-hidden="true" />
          <span class="donut-legend__label" :title="slice.label">{{ slice.label }}</span>
          <span class="donut-legend__val">
            <span class="donut-legend__cnt">{{ slice.count }}</span>
            <strong>{{ fmtPct(slice.percent) }}</strong>
          </span>
        </button>
      </li>
    </ul>
  </div>

  <!-- 2. 横向条形图（多选项单选 / 多选 / 切换后的单选）：点击任意条联动筛选 -->
  <div v-else-if="choice" class="hbar-block">
    <div v-if="choice.multi || canSortChoice" class="hbar-meta">
      <span class="hbar-hint">
        <template v-if="choice.multi">
          {{ t("surveys.summary.multiHint") }}<template v-if="choice.medianSelectedCount !== null"> · {{ t("surveys.report.medianPicks", { n: fmtNum(choice.medianSelectedCount) }) }}</template>
        </template>
      </span>
      <button
        v-if="canSortChoice"
        type="button"
        class="hbar-action"
        @click="sortByCount = !sortByCount"
      >
        {{ sortByCount ? t("surveys.report.orderOriginal") : t("surveys.report.orderByShare") }}
      </button>
    </div>

    <div class="hbar-list">
      <button
        v-for="row in visibleChoiceRows"
        :key="row.id"
        type="button"
        class="bar-row"
        :class="{
          'is-leader': row.isLeader && !activeKey,
          'is-active': row.isActive,
          'is-dimmed': row.isDimmed,
        }"
        @click="emit('select', { key: row.id, label: row.label })"
      >
        <span class="bar-label" :title="row.label">{{ row.label }}</span>
        <span class="bar-value">
          <span class="bar-track" aria-hidden="true">
            <span class="bar-fill" :style="{ width: `${Math.min(100, row.percent)}%` }" />
          </span>
          <span class="bar-num">
            {{ row.count }} · <strong>{{ fmtPct(row.percent) }}</strong>
          </span>
        </span>
      </button>
    </div>

    <button
      v-if="hiddenChoiceCount > 0 || showAllOptions"
      type="button"
      class="hbar-action hbar-action--more"
      @click="showAllOptions = !showAllOptions"
    >
      {{
        showAllOptions
          ? t("surveys.summary.textCollapse")
          : t("surveys.report.expandOptions", { n: hiddenChoiceCount })
      }}
    </button>
  </div>

  <!-- 3. 排序题：统一横向条形语法（按平均位次排序 + 首推率） -->
  <div v-else-if="ranking" class="hbar-block">
    <div class="ranking-list">
      <div v-for="item in rankingRows" :key="item.id" class="ranking-row">
        <span class="rank-order" :class="{ 'is-top': item.order === 1 }">{{ item.order }}</span>
        <span class="bar-label" :title="item.label">{{ item.label }}</span>
        <span class="bar-track" aria-hidden="true">
          <span
            class="bar-fill"
            :class="{ 'is-top': item.order === 1 }"
            :style="{ width: `${item.strength}%` }"
          />
        </span>
        <span class="ranking-stat">
          <span class="rank-badge">{{ fmtNum(item.averageRank) }}</span>
          <span v-if="item.firstChoicePercent !== null" class="ranking-first">
            {{ t("surveys.report.firstChoiceShort", { pct: Math.round(item.firstChoicePercent) }) }}
          </span>
        </span>
      </div>
    </div>
    <p v-if="ranking.hasPartialRankings" class="hbar-hint">
      {{ t("surveys.report.partialRankingNote") }}
    </p>
  </div>
</template>

<style scoped>
.donut-layout {
  display: grid;
  grid-template-columns: 124px minmax(0, 1fr);
  align-items: center;
  gap: 18px;
  min-width: 0;
}
.donut-stage {
  position: relative;
  width: 124px;
  height: 124px;
  flex: none;
}
.donut-svg {
  width: 100%;
  height: 100%;
  transform: rotate(-90deg);
  display: block;
}
.donut-track {
  fill: none;
  stroke: var(--color-surface-muted);
  stroke-width: 18;
}
.donut-arc {
  fill: none;
  stroke-width: 18;
  cursor: pointer;
  transition: opacity var(--duration-fast) ease, stroke-width var(--duration-fast) ease;
}
.donut-arc:hover,
.donut-arc.is-active {
  stroke-width: 21;
}
.donut-arc.is-dimmed {
  opacity: 0.25;
}
.donut-center {
  position: absolute;
  inset: 0;
  display: grid;
  align-content: center;
  justify-items: center;
  pointer-events: none;
}
.donut-center strong {
  font-size: 1.25rem;
  font-weight: 700;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-primary);
}
.donut-center span {
  font-size: 11px;
  color: var(--color-text-tertiary);
}
.donut-legend {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 4px;
  min-width: 0;
}
.donut-legend__row {
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 4px 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background var(--duration-fast) ease, opacity var(--duration-fast) ease;
}
.donut-legend__row:hover {
  background: var(--color-bg-hover);
}
.donut-legend__row.is-active {
  background: rgb(var(--color-brand-500-rgb, 234 88 12) / 0.1);
}
.donut-legend__row.is-dimmed {
  opacity: 0.35;
}
.donut-legend__swatch {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-pill);
}
.donut-legend__label {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.donut-legend__val {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.donut-legend__cnt {
  color: var(--color-text-tertiary);
}
.donut-legend__val strong {
  color: var(--color-text-primary);
  font-weight: 600;
  min-width: 3.2em;
  text-align: right;
}

.hbar-block {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.hbar-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  min-height: 18px;
}
.hbar-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--color-text-tertiary);
}
.hbar-action {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--color-text-tertiary);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.hbar-action:hover {
  color: var(--color-brand-600);
}
.hbar-action--more {
  justify-self: start;
}
.hbar-list {
  display: grid;
  gap: 4px;
}
.bar-row {
  display: grid;
  grid-template-columns: minmax(4.5rem, 9.5rem) minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 4px 6px;
  margin: 0 -6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background var(--duration-fast) ease, opacity var(--duration-fast) ease;
}
.bar-row:hover {
  background: var(--color-bg-hover);
}
.bar-row.is-active {
  background: rgb(var(--color-brand-500-rgb, 234 88 12) / 0.1);
}
.bar-row.is-dimmed {
  opacity: 0.35;
}
.bar-label {
  min-width: 0;
  font-size: var(--font-size-body-sm);
  color: var(--color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bar-row.is-leader .bar-label,
.bar-row.is-active .bar-label {
  color: var(--color-text-primary);
  font-weight: 600;
}
.bar-value {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.bar-track {
  flex: 1;
  height: 9px;
  min-width: 3rem;
  border-radius: var(--radius-xs);
  background: var(--color-surface-muted);
  overflow: hidden;
}
.bar-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: color-mix(in srgb, var(--color-info-500) 58%, var(--color-surface-base));
}
.bar-row.is-leader .bar-fill,
.bar-row.is-active .bar-fill,
.bar-fill.is-top {
  background: var(--color-brand-500);
}
.bar-num {
  flex: none;
  min-width: 5.8em;
  color: var(--color-text-tertiary);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}
.bar-num strong {
  color: var(--color-text-primary);
  font-weight: 600;
}

.ranking-list {
  display: grid;
  gap: 8px;
}
.ranking-row {
  display: grid;
  grid-template-columns: 20px minmax(4.5rem, 8.5rem) minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
}
.rank-order {
  width: 20px;
  height: 20px;
  border-radius: var(--radius-pill);
  background: var(--color-bg-soft);
  color: var(--color-text-secondary);
  font-size: 11px;
  font-weight: var(--weight-semibold);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-variant-numeric: tabular-nums;
}
.rank-order.is-top {
  background: rgb(var(--color-brand-500-rgb, 234 88 12) / 0.14);
  color: var(--color-brand-700);
}
.ranking-stat {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.rank-badge {
  font-size: var(--font-size-body-sm);
  font-weight: var(--weight-semibold);
  color: var(--color-text-primary);
}
.ranking-first {
  font-size: 11px;
  color: var(--color-text-tertiary);
}

@media (max-width: 520px) {
  .donut-layout {
    grid-template-columns: minmax(0, 1fr);
    justify-items: center;
  }
  .donut-legend {
    width: 100%;
  }
}
</style>
