<script setup lang="ts">
// 单行高密度发放操作栏：只负责对外发卷（链接、复制、打开、二维码、暂停/关闭）
// 与回收配额（已提交 / 上限 + 弹窗修改）；样本统计与质量体检归采集研报封面唯一持有。
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Copy, Download, ExternalLink, QrCode, SlidersHorizontal } from "lucide-vue-next";
import Button from "@mango-write/ui-vue/components/Button";
import Dialog from "@mango-write/ui-vue/components/Dialog";
import InputNumber from "@mango-write/ui-vue/components/InputNumber";
import InputText from "@mango-write/ui-vue/components/InputText";
import Popover from "@mango-write/ui-vue/components/Popover";

import type { SurveyStatus } from "../../contracts/index.js";
import type { SurveyCollectHealth } from "../lib/quality.js";
import { useSurveysNotify } from "../notify.js";
import SurveyStatusActions from "./SurveyStatusActions.vue";

const MAX_RESPONSE_LIMIT = 10000;

const props = defineProps<{
  slug: string;
  status: SurveyStatus;
  completedCount: number;
  startedCount: number;
  responseLimit: number;
  canWrite: boolean;
  busy?: boolean;
  health?: SurveyCollectHealth | null;
}>();
const emit = defineEmits<{
  "update:responseLimit": [value: number];
  change: [status: "published" | "paused"];
  close: [];
}>();
const { t } = useI18n();
const notify = useSurveysNotify();

const qrPopover = ref<{ toggle: (event: Event) => void } | null>(null);
const limitDialogOpen = ref(false);
const shareUrl = computed(() => `${location.origin}/s/${props.slug}`);
const qr = ref("");
watch(
  () => props.slug,
  async (slug) => {
    if (!slug) return;
    const QRCode = await import("qrcode");
    qr.value = await QRCode.toDataURL(`${location.origin}/s/${slug}`, {
      width: 220,
      margin: 2,
    });
  },
  { immediate: true },
);

const progressValue = computed(() => {
  if (!props.responseLimit || props.responseLimit <= 0) return 0;
  return Math.min(100, Math.round((props.completedCount / props.responseLimit) * 100));
});
const remainingCount = computed(() => Math.max(0, props.responseLimit - props.completedCount));
const isQuotaFull = computed(() => props.status === "published" && remainingCount.value === 0);

async function copyLink() {
  try {
    await navigator.clipboard.writeText(shareUrl.value);
    notify.success(t("surveys.copyLinkDone"));
  } catch {
    notify.warn(t("surveys.copyLinkFailed"));
  }
}
function downloadQr() {
  if (!qr.value) return;
  const link = document.createElement("a");
  link.href = qr.value;
  link.download = `survey-${props.slug}-qr.png`;
  link.click();
}

const minLimit = computed(() => Math.max(1, props.completedCount));
const draftLimit = ref<number | null>(props.responseLimit);
watch(
  () => props.responseLimit,
  (next) => {
    if (!limitDialogOpen.value) draftLimit.value = next;
  },
);
const normalizedDraftLimit = computed<number | null>(() => {
  const raw = draftLimit.value;
  if (raw === null || !Number.isFinite(raw)) return null;
  return Math.min(MAX_RESPONSE_LIMIT, Math.max(minLimit.value, Math.trunc(raw)));
});
const canSaveLimit = computed(
  () =>
    props.canWrite &&
    !props.busy &&
    normalizedDraftLimit.value !== null &&
    normalizedDraftLimit.value !== props.responseLimit,
);

function openLimitDialog() {
  draftLimit.value = props.responseLimit;
  limitDialogOpen.value = true;
}
function confirmLimit() {
  if (!canSaveLimit.value || normalizedDraftLimit.value === null) return;
  emit("update:responseLimit", normalizedDraftLimit.value);
  limitDialogOpen.value = false;
}
</script>

<template>
  <section class="collect-strip" :aria-label="t('surveys.share')">
    <div class="collect-strip__primary">
      <div class="collect-strip__share">
        <InputText
          class="collect-strip__url"
          :model-value="shareUrl"
          readonly
          :aria-label="t('surveys.publicLink')"
        />
        <div class="collect-strip__share-actions mw-size-sm">
          <Button :label="t('surveys.copyLink')" :icon="Copy" @click="copyLink" />
          <Button
            as="a"
            :href="shareUrl"
            target="_blank"
            rel="noopener noreferrer"
            severity="secondary"
            variant="outlined"
            :icon="ExternalLink"
            :aria-label="t('surveys.openPublicLink')"
            v-tooltip.bottom="t('surveys.openPublicLink')"
          />
          <Button
            severity="secondary"
            variant="outlined"
            :icon="QrCode"
            :aria-label="t('surveys.qr')"
            v-tooltip.bottom="t('surveys.qr')"
            @click="qrPopover?.toggle($event)"
          />
        </div>
        <Popover ref="qrPopover" class="collect-qr-popover" :aria-label="t('surveys.qr')">
          <div class="collect-qr-box mw-size-sm">
            <img v-if="qr" class="share-qr" width="168" height="168" :src="qr" :alt="t('surveys.qr')" />
            <Button
              v-if="qr"
              severity="secondary"
              variant="text"
              :icon="Download"
              :label="t('surveys.downloadQr')"
              @click="downloadQr"
            />
          </div>
        </Popover>
      </div>

      <div class="collect-strip__right">
        <div class="collect-strip__quota" :aria-label="t('surveys.collectProgress')">
          <span
            class="collect-strip__count"
            :class="{ 'is-full': isQuotaFull }"
            v-tooltip.bottom="isQuotaFull ? t('surveys.quotaFullLanding') : t('surveys.remainingCount', { count: remainingCount })"
          >
            {{ t("surveys.progressCount", { completed: completedCount, limit: responseLimit }) }}
          </span>
          <span class="collect-strip__mini-bar" aria-hidden="true">
            <span class="collect-strip__mini-fill" :class="{ 'is-full': isQuotaFull }" :style="{ width: `${progressValue}%` }" />
          </span>
          <span v-if="canWrite && status !== 'closed'" class="mw-size-sm">
            <Button
              severity="secondary"
              variant="text"
              :icon="SlidersHorizontal"
              :label="t('surveys.editResponseLimit')"
              :disabled="busy"
              @click="openLimitDialog"
            />
          </span>
        </div>

        <span class="collect-strip__sep" aria-hidden="true" />

        <div class="collect-strip__controls mw-size-sm">
          <SurveyStatusActions
            layout="inline"
            :status="status"
            :has-revision="true"
            :can-write="canWrite"
            :busy="busy"
            @change="emit('change', $event)"
            @close="emit('close')"
          />
          <span v-if="status === 'closed'" class="collect-strip__closed">
            {{ t("surveys.closedHint") }}
          </span>
        </div>
      </div>
    </div>

    <Dialog
      v-model:visible="limitDialogOpen"
      modal
      :header="t('surveys.editResponseLimitTitle')"
      class="collect-limit-dialog"
    >
      <div class="collect-limit-form">
        <label class="collect-limit-form__field" for="survey-response-limit">
          <span>{{ t("surveys.responseLimit") }}</span>
          <InputNumber
            input-id="survey-response-limit"
            v-model="draftLimit"
            :min="minLimit"
            :max="MAX_RESPONSE_LIMIT"
            :step="1"
            :disabled="!canWrite || busy"
            :aria-label="t('surveys.responseLimit')"
            @keyup.enter="confirmLimit"
          />
        </label>
        <p class="collect-limit-form__hint">
          {{ t("surveys.responseLimitRangeHint", { min: minLimit, max: MAX_RESPONSE_LIMIT }) }}
        </p>
      </div>
      <template #footer>
        <Button
          severity="secondary"
          variant="text"
          :label="t('surveys.cancel')"
          :disabled="busy"
          @click="limitDialogOpen = false"
        />
        <Button
          :label="t('surveys.confirmResponseLimit')"
          :disabled="!canSaveLimit"
          :loading="busy"
          @click="confirmLimit"
        />
      </template>
    </Dialog>
  </section>
</template>

<style scoped>
.collect-strip {
  padding: 8px 14px;
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
  background: var(--elevation-2-surface);
}
.collect-strip__primary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  flex-wrap: wrap;
}
.collect-strip__share {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 280px;
  min-width: 0;
}
.collect-strip__url {
  flex: 1 1 150px;
  min-width: 110px;
  max-width: 22rem;
}
.collect-strip__url :deep(input) {
  text-overflow: ellipsis;
  font-size: var(--font-size-caption);
}
.collect-strip__share-actions,
.collect-strip__controls,
.collect-strip__right,
.collect-strip__quota {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.collect-strip__right {
  gap: 10px;
}
.collect-strip__count {
  color: var(--color-text-primary);
  font-size: var(--font-size-caption);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.collect-strip__count.is-full {
  color: var(--color-warning-700);
}
.collect-strip__mini-bar {
  width: 54px;
  height: 5px;
  border-radius: var(--radius-pill);
  background: var(--color-bg-soft);
  overflow: hidden;
  flex: none;
}
.collect-strip__mini-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--color-brand-500);
}
.collect-strip__mini-fill.is-full {
  background: var(--color-warning-500);
}
.collect-strip__sep {
  width: 1px;
  height: 16px;
  background: var(--color-border-subtle);
  flex: none;
}
.collect-strip__closed {
  color: var(--color-text-tertiary);
  font-size: var(--font-size-caption);
  white-space: nowrap;
}
.collect-qr-box {
  display: grid;
  justify-items: center;
  gap: 6px;
  padding: 4px;
}
.share-qr {
  width: 168px;
  height: 168px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border-subtle);
  background: var(--color-surface);
}
.collect-limit-form {
  display: grid;
  gap: 10px;
}
.collect-limit-form__field {
  display: grid;
  gap: 6px;
  font-size: var(--font-size-body-sm);
  color: var(--color-text-primary);
}
.collect-limit-form__hint {
  margin: 0;
  font-size: var(--font-size-caption);
  color: var(--color-text-tertiary);
  line-height: 1.5;
}
@media (max-width: 767.98px) {
  .collect-strip {
    padding: 10px 12px;
  }
  .collect-strip__url {
    max-width: none;
  }
  .collect-strip__sep {
    display: none;
  }
}
</style>
