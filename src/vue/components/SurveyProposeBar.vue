<script setup lang="ts">
// 画布顶部统一 Propose 步进审阅/回顾条（cross-cutting §5.3）：
// review 态提供 1/N 步进定位、单条应用、批量预览、全部忽略、过期一键重检与只读复制；
// edit 态为刚落地的 survey_edit 提供改动定位与一键撤销，只读态降级为可复制浮条。
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import Button from "@mango-write/ui-vue/components/Button";
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  RotateCcw,
  Sparkles,
  Undo2,
  X,
} from "lucide-vue-next";

import { buildSurveyReviewPlan, type SurveyDefinition } from "../../core/index.js";
import type { SurveyReviewDelivery, SurveyReviewFinding } from "../../contracts/index.js";
import { reviewChangeRows } from "../lib/review-change-rows.js";
import {
  formatFindingCopyText,
  type AppliedAiEditSummary,
} from "../lib/propose-summary.js";

export type ProposeLocateTarget =
  | { kind: "question"; questionId: string }
  | { kind: "page"; pageId: string }
  | { kind: "cover" };

export interface StaleAiEditNotice {
  summary: string;
  count: number;
}

const props = defineProps<{
  definition: SurveyDefinition;
  canWrite: boolean;
  reviewReport: SurveyReviewDelivery | null;
  reviewStale: boolean;
  reviewBusy?: boolean;
  reviewApplying?: boolean;
  canPreviewBatch?: boolean;
  recentAiEdit: AppliedAiEditSummary | null;
  staleAiEdit?: StaleAiEditNotice | null;
  canUndoEdit?: boolean;
}>();

const emit = defineEmits<{
  locate: [target: ProposeLocateTarget];
  previewBatch: [];
  dismissAll: [];
  recheck: [];
  undoEdit: [];
  dismissEdit: [];
  applyStaleEdit: [];
  dismissStaleEdit: [];
}>();

const { t } = useI18n();

const activeReviewIndex = ref(0);
const activeEditIndex = ref(0);
const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

const mode = computed<"stale-edit" | "review" | "edit" | null>(() => {
  if (props.staleAiEdit) return "stale-edit";
  if (props.reviewReport && props.reviewReport.findings.length > 0) return "review";
  if (props.recentAiEdit) return "edit";
  return null;
});

const findings = computed(() => props.reviewReport?.findings ?? []);

watch(
  () => [props.reviewReport?.operationId, findings.value.length],
  ([nextOp], [prevOp]) => {
    if (nextOp !== prevOp) {
      activeReviewIndex.value = 0;
      return;
    }
    if (findings.value.length > 0 && activeReviewIndex.value >= findings.value.length) {
      activeReviewIndex.value = findings.value.length - 1;
    }
  },
);

watch(
  () => props.recentAiEdit?.operationId,
  () => {
    activeEditIndex.value = 0;
  },
);

const questionOrder = computed(() => {
  const map = new Map<string, number>();
  let idx = 0;
  for (const page of props.definition.pages) {
    for (const id of page.questionIds) map.set(id, ++idx);
  }
  return map;
});

const currentFinding = computed<SurveyReviewFinding | null>(
  () => findings.value[activeReviewIndex.value] ?? findings.value[0] ?? null,
);

function targetForFinding(finding: SurveyReviewFinding): ProposeLocateTarget {
  if (finding.questionId && questionOrder.value.has(finding.questionId)) {
    return { kind: "question", questionId: finding.questionId };
  }
  const addOp = finding.suggestedOps?.find((op) => op.op === "add_question");
  if (addOp && addOp.op === "add_question") {
    const page = props.definition.pages.find((item) => item.id === addOp.pageId);
    if (page) {
      const anchorId =
        addOp.index !== undefined
          ? addOp.index === 0
            ? page.questionIds[0]
            : page.questionIds[Math.min(addOp.index - 1, page.questionIds.length - 1)]
          : page.questionIds.at(-1);
      if (anchorId) return { kind: "question", questionId: anchorId };
      return { kind: "page", pageId: page.id };
    }
  }
  return { kind: "cover" };
}

function locationLabelForFinding(finding: SurveyReviewFinding): string {
  const num = finding.questionId ? questionOrder.value.get(finding.questionId) : undefined;
  if (num) return t("surveys.assistant.questionIndex", { n: num });
  const addOp = finding.suggestedOps?.find((op) => op.op === "add_question");
  if (addOp && addOp.op === "add_question") {
    const pageIdx = props.definition.pages.findIndex((item) => item.id === addOp.pageId);
    if (pageIdx >= 0) return t("surveys.pageNumber", { n: pageIdx + 1 });
  }
  return t("surveys.cover.title");
}

function stepReview(delta: number) {
  if (findings.value.length <= 1) return;
  const total = findings.value.length;
  activeReviewIndex.value = (activeReviewIndex.value + delta + total) % total;
  const finding = findings.value[activeReviewIndex.value];
  if (finding) emit("locate", targetForFinding(finding));
}

function locateCurrentFinding() {
  if (currentFinding.value) emit("locate", targetForFinding(currentFinding.value));
}

const editTargets = computed<ProposeLocateTarget[]>(() => {
  const edit = props.recentAiEdit;
  if (!edit || edit.readOnly) return [];
  const items: ProposeLocateTarget[] = [];
  if (edit.coverChanged) items.push({ kind: "cover" });
  for (const questionId of edit.questionIds) {
    if (questionOrder.value.has(questionId)) {
      items.push({ kind: "question", questionId });
    }
  }
  return items;
});

const currentEditTarget = computed<ProposeLocateTarget | null>(
  () => editTargets.value[activeEditIndex.value] ?? editTargets.value[0] ?? null,
);

function editTargetLabel(target: ProposeLocateTarget): string {
  if (target.kind === "question") {
    const num = questionOrder.value.get(target.questionId);
    return num ? t("surveys.assistant.questionIndex", { n: num }) : t("surveys.cover.title");
  }
  return t("surveys.cover.title");
}

function stepEdit(delta: number) {
  if (editTargets.value.length <= 1) return;
  const total = editTargets.value.length;
  activeEditIndex.value = (activeEditIndex.value + delta + total) % total;
  const target = editTargets.value[activeEditIndex.value];
  if (target) emit("locate", target);
}

function locateCurrentEdit() {
  if (currentEditTarget.value) emit("locate", currentEditTarget.value);
}

function markCopied() {
  copied.value = true;
  if (copiedTimer) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copied.value = false;
  }, 1800);
}

async function copySuggestions() {
  let text = "";
  if (mode.value === "review" && findings.value.length) {
    text = findings.value
      .map((finding) => {
        const plan = !props.reviewStale ? buildSurveyReviewPlan(props.definition, [finding]) : null;
        const group = plan?.groups[0];
        const rows =
          plan?.candidateDefinition && group
            ? reviewChangeRows(group, {
                original: props.definition,
                candidate: plan.candidateDefinition,
                findings: [finding],
                t,
              })
            : [];
        return formatFindingCopyText(finding, rows, {
          heading: locationLabelForFinding(finding),
          impact: t("surveys.inlineReview.impact"),
          before: t("surveys.inlineReview.before"),
          after: t("surveys.inlineReview.after"),
        });
      })
      .join("\n\n");
  } else if (mode.value === "edit" && props.recentAiEdit?.copyText) {
    text = props.recentAiEdit.copyText;
  }
  if (!text) return;
  try {
    await navigator.clipboard?.writeText(text);
    markCopied();
  } catch {
    // clipboard unavailable in restricted contexts
  }
}

onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer);
});
</script>

<template>
  <div
    v-if="mode"
    class="propose-bar mw-frost"
    :class="{
      'propose-bar--review': mode === 'review' || mode === 'stale-edit',
      'propose-bar--stale': (mode === 'review' && reviewStale) || mode === 'stale-edit',
      'propose-bar--edit': mode === 'edit',
    }"
    role="region"
    :aria-label="t('surveys.propose.barLabel')"
  >
    <template v-if="mode === 'stale-edit' && staleAiEdit">
      <div class="propose-bar__lead">
        <span class="propose-bar__icon" aria-hidden="true">
          <AlertTriangle :size="15" />
        </span>
        <span class="propose-bar__summary" :title="t('surveys.copilot.staleDelivery')">
          {{ t("surveys.copilot.staleDelivery") }}
        </span>
      </div>
      <div class="propose-bar__actions mw-size-sm">
        <Button
          severity="warn"
          :label="t('surveys.copilot.staleApply')"
          @click="emit('applyStaleEdit')"
        />
        <Button
          severity="secondary"
          variant="text"
          :label="t('surveys.copilot.staleDiscard')"
          @click="emit('dismissStaleEdit')"
        />
      </div>
    </template>

    <template v-else-if="mode === 'review' && currentFinding">
      <div class="propose-bar__lead">
        <span class="propose-bar__icon" aria-hidden="true">
          <AlertTriangle v-if="reviewStale" :size="15" />
          <Sparkles v-else :size="15" />
        </span>
        <span class="propose-bar__count">
          {{
            reviewStale
              ? t("surveys.propose.staleCount", { n: findings.length })
              : t("surveys.propose.reviewCount", {
                  current: activeReviewIndex + 1,
                  total: findings.length,
                })
          }}
        </span>
        <button
          type="button"
          class="propose-bar__target"
          :title="currentFinding.title"
          @click="locateCurrentFinding"
        >
          <span class="propose-bar__loc">{{ locationLabelForFinding(currentFinding) }}</span>
          <span class="propose-bar__title">{{ currentFinding.title }}</span>
        </button>
      </div>

      <div class="propose-bar__actions mw-size-sm">
        <span v-if="findings.length > 1" class="propose-bar__stepper">
          <Button
            severity="secondary"
            variant="text"
            :aria-label="t('surveys.propose.prev')"
            v-tooltip.bottom="t('surveys.propose.prev')"
            @click="stepReview(-1)"
          >
            <template #icon><ChevronLeft :size="15" /></template>
          </Button>
          <Button
            severity="secondary"
            variant="text"
            :aria-label="t('surveys.propose.next')"
            v-tooltip.bottom="t('surveys.propose.next')"
            @click="stepReview(1)"
          >
            <template #icon><ChevronRight :size="15" /></template>
          </Button>
        </span>

        <template v-if="!canWrite">
          <Button
            severity="secondary"
            variant="outlined"
            :label="copied ? t('surveys.propose.copied') : t('surveys.propose.copySuggestions')"
            @click="copySuggestions"
          >
            <template #icon><Check v-if="copied" :size="14" /><Copy v-else :size="14" /></template>
          </Button>
        </template>

        <template v-else-if="reviewStale">
          <Button
            severity="warn"
            :label="t('surveys.propose.recheck')"
            :loading="reviewBusy"
            :disabled="reviewBusy || reviewApplying"
            @click="emit('recheck')"
          >
            <template #icon><RotateCcw :size="14" /></template>
          </Button>
          <Button
            severity="secondary"
            variant="text"
            :label="t('surveys.propose.dismissAll')"
            :disabled="reviewApplying"
            @click="emit('dismissAll')"
          />
        </template>

        <template v-else>
          <Button
            v-if="canPreviewBatch"
            severity="warn"
            :label="t('surveys.assistant.batchPreview')"
            :disabled="reviewApplying"
            @click="emit('previewBatch')"
          />
          <Button
            severity="secondary"
            variant="text"
            :label="t('surveys.propose.dismissAll')"
            :disabled="reviewApplying"
            @click="emit('dismissAll')"
          />
        </template>
      </div>
    </template>

    <template v-else-if="mode === 'edit' && recentAiEdit">
      <div class="propose-bar__lead">
        <span class="propose-bar__icon" aria-hidden="true">
          <Sparkles :size="15" />
        </span>
        <span class="propose-bar__count">
          {{
            recentAiEdit.readOnly
              ? t("surveys.propose.readOnlyEdit", { n: recentAiEdit.count })
              : t("surveys.propose.appliedEdit", { n: recentAiEdit.count })
          }}
        </span>
        <button
          v-if="currentEditTarget"
          type="button"
          class="propose-bar__target"
          :title="recentAiEdit.summary || editTargetLabel(currentEditTarget)"
          @click="locateCurrentEdit"
        >
          <span class="propose-bar__loc">
            {{
              editTargets.length > 1
                ? `${activeEditIndex + 1}/${editTargets.length} · ${editTargetLabel(currentEditTarget)}`
                : editTargetLabel(currentEditTarget)
            }}
          </span>
          <span v-if="recentAiEdit.summary" class="propose-bar__title">{{ recentAiEdit.summary }}</span>
        </button>
        <span
          v-else-if="recentAiEdit.summary"
          class="propose-bar__summary"
          :title="recentAiEdit.summary"
        >{{ recentAiEdit.summary }}</span>
      </div>

      <div class="propose-bar__actions mw-size-sm">
        <span v-if="editTargets.length > 1" class="propose-bar__stepper">
          <Button
            severity="secondary"
            variant="text"
            :aria-label="t('surveys.propose.prev')"
            v-tooltip.bottom="t('surveys.propose.prev')"
            @click="stepEdit(-1)"
          >
            <template #icon><ChevronLeft :size="15" /></template>
          </Button>
          <Button
            severity="secondary"
            variant="text"
            :aria-label="t('surveys.propose.next')"
            v-tooltip.bottom="t('surveys.propose.next')"
            @click="stepEdit(1)"
          >
            <template #icon><ChevronRight :size="15" /></template>
          </Button>
        </span>

        <Button
          v-if="recentAiEdit.readOnly && recentAiEdit.copyText"
          severity="secondary"
          variant="outlined"
          :label="copied ? t('surveys.propose.copied') : t('surveys.propose.copySuggestions')"
          @click="copySuggestions"
        >
          <template #icon><Check v-if="copied" :size="14" /><Copy v-else :size="14" /></template>
        </Button>

        <Button
          v-if="!recentAiEdit.readOnly && canUndoEdit"
          severity="secondary"
          variant="outlined"
          :label="t('surveys.propose.undoEdit')"
          @click="emit('undoEdit')"
        >
          <template #icon><Undo2 :size="14" /></template>
        </Button>

        <Button
          severity="secondary"
          variant="text"
          :aria-label="t('surveys.propose.done')"
          v-tooltip.bottom="t('surveys.propose.done')"
          @click="emit('dismissEdit')"
        >
          <template #icon><X :size="15" /></template>
        </Button>
      </div>
    </template>

    <div v-if="$slots.trailing" class="propose-bar__trailing mw-size-sm">
      <slot name="trailing" />
    </div>
  </div>
</template>

<style scoped>
.propose-bar {
  position: sticky;
  top: 0;
  z-index: var(--z-sticky);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  width: 100%;
  max-width: 760px;
  margin: 0 auto 14px;
  padding: 8px 12px;
}

.propose-bar__lead {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 240px;
}

.propose-bar__icon {
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  width: 26px;
  height: 26px;
  border-radius: var(--radius-sm);
  background: var(--accent-subtle);
  color: var(--text-accent);
}

.propose-bar--review .propose-bar__icon {
  background: var(--warning-subtle);
  color: var(--warning-text);
}

.propose-bar__count {
  flex-shrink: 0;
  font-size: var(--font-size-caption);
  font-weight: 600;
  color: var(--color-text-primary);
  white-space: nowrap;
}

.propose-bar__target {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  padding: 3px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-full);
  background: var(--fill-subtle);
  color: var(--color-text-secondary);
  font-size: var(--font-size-caption);
  cursor: pointer;
  transition: border-color var(--duration-fast) var(--ease-standard);
}

.propose-bar__target:hover {
  border-color: var(--border-strong);
  color: var(--color-text-primary);
}

.propose-bar__target:focus-visible {
  outline: var(--focus-width) solid var(--focus-color);
  outline-offset: var(--focus-offset);
}

@media (pointer: coarse) {
  .propose-bar__target {
    min-height: var(--hit-min);
  }
}

.propose-bar__loc {
  flex-shrink: 0;
  font-weight: 600;
  color: var(--color-text-primary);
}

.propose-bar__title,
.propose-bar__summary {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-caption);
  color: var(--color-text-secondary);
}

.propose-bar__actions,
.propose-bar__trailing {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  flex-wrap: wrap;
}
.propose-bar__trailing {
  padding-left: 8px;
  border-left: 1px solid var(--border-subtle);
}

.propose-bar__stepper {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding-right: 4px;
  margin-right: 2px;
  border-right: 1px solid var(--color-border-subtle);
}
</style>
