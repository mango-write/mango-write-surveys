<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { CollectionTimeline } from "../../lib/collect-report.js";

const props = defineProps<{
  timeline: CollectionTimeline;
}>();

const { t } = useI18n();

const chart = computed(() => {
  const tl = props.timeline;
  const maxCount = Math.max(1, ...tl.buckets.map((b) => b.count));
  const width = 560;
  const height = 122;
  const padTop = 22;
  const padBottom = 20;
  const padX = 8;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;
  const step = plotW / tl.buckets.length;
  const barW = Math.max(5, Math.min(22, step * 0.62));
  let peakIdx = 0;
  tl.buckets.forEach((b, i) => {
    if (b.count > tl.buckets[peakIdx]!.count) peakIdx = i;
  });
  const bars = tl.buckets.map((bucket, idx) => {
    const h = bucket.count > 0 ? Math.max(3, Math.round((bucket.count / maxCount) * plotH)) : 1.5;
    const x = padX + idx * step + (step - barW) / 2;
    const y = padTop + plotH - h;
    return {
      ...bucket,
      x,
      y,
      w: barW,
      h,
      cx: x + barW / 2,
      isPeak: idx === peakIdx && bucket.count > 0,
    };
  });
  return {
    width,
    height,
    baselineY: padTop + plotH,
    midY: padTop + plotH / 2,
    bars,
    first: bars[0]!,
    mid: bars.length >= 5 ? bars[Math.floor(bars.length / 2)]! : null,
    last: bars[bars.length - 1]!,
  };
});
</script>

<template>
  <article class="bento-card timeline-card">
    <header class="bento-card__head">
      <h4 class="bento-card__title">
        {{
          timeline.granularity === "week"
            ? t("surveys.report.timelineWeekly")
            : t("surveys.report.timelineDaily")
        }}
      </h4>
      <span class="bento-card__stat">
        {{ t("surveys.report.timelineMeta", { n: timeline.totalSubmitted, tz: timeline.timezone }) }}
      </span>
    </header>
    <svg
      class="timeline-svg"
      :viewBox="`0 0 ${chart.width} ${chart.height}`"
      role="img"
      :aria-label="t('surveys.report.timelineAria', { n: timeline.totalSubmitted })"
    >
      <line :x1="6" :x2="chart.width - 6" :y1="chart.midY" :y2="chart.midY" class="tl-grid" />
      <line :x1="6" :x2="chart.width - 6" :y1="chart.baselineY" :y2="chart.baselineY" class="tl-axis" />
      <g v-for="bar in chart.bars" :key="bar.key">
        <rect
          :x="bar.x"
          :y="bar.y"
          :width="bar.w"
          :height="bar.h"
          rx="2"
          :class="[
            'tl-bar',
            bar.count === 0 && 'is-zero',
            bar.isOngoing && 'is-ongoing',
            bar.isPeak && 'is-peak',
          ]"
        >
          <title>{{ bar.label }}: {{ bar.count }}</title>
        </rect>
        <text v-if="bar.isPeak" :x="bar.cx" :y="bar.y - 4" text-anchor="middle" class="tl-val">
          {{ bar.count }}
        </text>
      </g>
      <text :x="chart.first.cx" :y="chart.height - 4" text-anchor="start" class="tl-tick">
        {{ chart.first.label }}
      </text>
      <text v-if="chart.mid" :x="chart.mid.cx" :y="chart.height - 4" text-anchor="middle" class="tl-tick">
        {{ chart.mid.label }}
      </text>
      <text :x="chart.last.cx" :y="chart.height - 4" text-anchor="end" class="tl-tick">
        {{ chart.last.label }}{{ chart.last.isOngoing ? ` · ${t("surveys.report.ongoing")}` : "" }}
      </text>
    </svg>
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
.timeline-svg {
  width: 100%;
  height: auto;
  display: block;
}
.tl-grid {
  stroke: var(--color-border-subtle);
  stroke-dasharray: 3 3;
}
.tl-axis {
  stroke: var(--color-border-subtle);
}
.tl-bar {
  fill: color-mix(in srgb, var(--color-info-500) 62%, var(--color-surface-base));
}
.tl-bar.is-peak {
  fill: var(--color-brand-500);
}
.tl-bar.is-ongoing {
  fill: var(--color-brand-500);
  fill-opacity: 0.45;
  stroke: var(--color-brand-500);
  stroke-dasharray: 2 2;
}
.tl-bar.is-zero {
  fill: var(--color-border-subtle);
}
.tl-val {
  fill: var(--color-text-secondary);
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.tl-tick {
  fill: var(--color-text-tertiary);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
</style>
