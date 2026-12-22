<script setup lang="ts">
// 左岛「大纲」tab（issue #217）：页 → 题目树，只读导航。点击题目把选中态
// 同步给设计画布（编辑器就地高亮 + 滚动定位）。
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import {
  AlignLeft,
  CalendarDays,
  ChevronsUpDown,
  Circle,
  Clock,
  GitBranch,
  Hash,
  Image,
  Images,
  ListChecks,
  ListOrdered,
  Rows3,
  SlidersHorizontal,
  SquareCheck,
  Star,
  StickyNote,
  Table,
  Table2,
  ThumbsUp,
} from "lucide-vue-next";
import type { Component } from "vue";

import type { SurveyDefinition } from "../../contracts/index.js";

const props = defineProps<{
  definition: SurveyDefinition;
  selectedId: string;
}>();
const emit = defineEmits<{ select: [id: string]; cover: [] }>();
const { t } = useI18n();

const TYPE_ICONS: Record<SurveyDefinition["questions"][number]["type"], Component> = {
  single: Circle,
  multiple: SquareCheck,
  image_single: Image,
  image_multiple: Images,
  dropdown: ChevronsUpDown,
  ranking: ListOrdered,
  text: AlignLeft,
  multi_text: ListChecks,
  number: Hash,
  scale: SlidersHorizontal,
  rating: Star,
  nps: ThumbsUp,
  date: CalendarDays,
  time: Clock,
  matrix_single: Table,
  matrix_multiple: Table2,
  matrix_text: Rows3,
  statement: StickyNote,
};

const questionsById = computed(() =>
  new Map(props.definition.questions.map((question) => [question.id, question])),
);
const questionNumbers = computed(() => {
  const numbers = new Map<string, number>();
  let number = 0;
  for (const page of props.definition.pages)
    for (const id of page.questionIds) numbers.set(id, ++number);
  return numbers;
});
// 说明块没有题干，大纲里以题型名代称。
function outlineTitle(id: string): string {
  const question = questionsById.value.get(id);
  if (!question) return id;
  if (question.title) return question.title;
  return question.type === "statement" ? t("surveys.type.statement") : id;
}
</script>
<template>
  <div class="survey-outline">
    <button type="button" class="outline-question outline-cover" @click="emit('cover')">
      <StickyNote :size="14" /><span>{{ t("surveys.cover.title") }}</span>
    </button>
    <p v-if="!definition.questions.length" class="outline-empty">
      {{ t("surveys.outlineEmpty") }}
    </p>
    <section v-for="(page, index) in definition.pages" :key="page.id" class="outline-page">
      <div class="page-head">
        <span class="page-title">{{ page.title || t("surveys.pageNumber", { n: index + 1 }) }}</span>
        <span class="page-count">{{ page.questionIds.length }}</span>
      </div>
      <button
        v-for="id in page.questionIds"
        :key="id"
        type="button"
        class="outline-question"
        :class="selectedId === id && 'outline-question--active'"
        :data-outline-question="id"
        :aria-current="selectedId === id ? 'location' : undefined"
        @click="emit('select', id)"
      >
        <span class="question-number tw:text-muted">{{ questionNumbers.get(id) }}</span>
        <component :is="TYPE_ICONS[questionsById.get(id)!.type]" v-if="questionsById.get(id)" :size="14" />
        <span class="question-title">{{ outlineTitle(id) }}</span>
        <span v-if="questionsById.get(id)?.required" class="tw:text-muted" :aria-label="t('surveys.required')">*</span>
        <GitBranch v-if="questionsById.get(id)?.showIf" :size="14" v-tooltip.right="t('surveys.showCondition')" :aria-label="t('surveys.showCondition')" />
      </button>
    </section>
  </div>
</template>
<style scoped>
.survey-outline {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px;
}
.outline-cover { margin-bottom: .5rem; }
.question-number { flex: none; min-width: 1rem; font-variant-numeric: tabular-nums; }
.outline-question > svg { flex: none; }
.outline-empty {
  margin: 2px 6px;
  font-size: 12.5px;
  color: var(--color-text-tertiary);
}
.outline-page {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-bottom: 8px;
  margin-bottom: 4px;
  border-bottom: 1px solid var(--color-border-subtle);
}
.outline-page:last-child {
  border-bottom: none;
}
.page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 8px 2px;
}
.page-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--color-text-tertiary);
}
.page-count {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-tertiary);
  font-variant-numeric: tabular-nums;
}
.outline-question {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 8px;
  min-height: 36px;
  flex: none;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 12.5px;
  text-align: start;
  cursor: pointer;
}
.outline-question:hover {
  background: var(--color-bg-soft);
  color: var(--color-text-primary);
}
.outline-question:focus-visible {
  outline: var(--focus-width) solid var(--focus-color);
  outline-offset: -2px;
}
@media (pointer: coarse) {
  .outline-question {
    min-height: var(--hit-min);
  }
}
.outline-question--active {
  background: var(--color-brand-50);
  color: var(--color-brand-700);
}
.outline-question--active:hover {
  background: var(--color-brand-50);
  color: var(--color-brand-700);
}
.question-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow-wrap: anywhere;
}
</style>
