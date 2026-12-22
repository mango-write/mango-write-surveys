<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ChevronDown, ChevronRight, Sparkles } from "lucide-vue-next";
import Button from "@mango-write/ui-vue/components/Button";
import Checkbox from "@mango-write/ui-vue/components/Checkbox";
import Dialog from "@mango-write/ui-vue/components/Dialog";
import InputNumber from "@mango-write/ui-vue/components/InputNumber";
import InputText from "@mango-write/ui-vue/components/InputText";
import Message from "@mango-write/ui-vue/components/Message";
import Select from "@mango-write/ui-vue/components/Select";
import Textarea from "@mango-write/ui-vue/components/Textarea";
import type {
  AiFillAttitudeBias,
  AiFillBatchSummary,
  AiFillQuotaEntry,
  SurveyDefinition,
  SurveyQuestion,
} from "../../contracts/index.js";
import { useSurveysApi } from "../api.js";
import { SurveysApiError } from "../host.js";
import { useSurveysNotify } from "../notify.js";

const props = defineProps<{
  visible: boolean;
  surveyId: string;
  revisionId: string;
  definition: SurveyDefinition | null;
}>();

const emit = defineEmits<{
  "update:visible": [value: boolean];
  started: [batch: AiFillBatchSummary];
}>();

const { t } = useI18n();
const api = useSurveysApi();
const notify = useSurveysNotify();

const count = ref(50);
const name = ref("");
const populationPrompt = ref("");
const attitudeBias = ref<AiFillAttitudeBias>("balanced");
const showAdvanced = ref(false);
const acknowledged = ref(false);
const submitting = ref(false);
const errorText = ref("");
const quotaWeights = ref<Record<string, Record<string, number | null>>>({});

const presets = [30, 50, 100, 200] as const;

const estimatedDurationText = computed(() => {
  const n = Number.isFinite(count.value) ? Math.max(10, Math.min(500, Math.trunc(count.value))) : 50;
  const minSec = Math.max(10, Math.round(n * 0.25));
  const maxSec = Math.max(25, Math.round(n * 0.6));
  if (maxSec >= 90) {
    return t("surveys.aiFill.estimateMinutes", {
      count: n,
      min: Math.max(1, Math.round(minSec / 60)),
      max: Math.max(2, Math.ceil(maxSec / 60)),
    });
  }
  return t("surveys.aiFill.estimateSeconds", { count: n, min: minSec, max: maxSec });
});

const attitudeOptions = computed(() => [
  { value: "balanced" as const, label: t("surveys.aiFill.attitudeBalanced") },
  { value: "positive" as const, label: t("surveys.aiFill.attitudePositive") },
  { value: "critical" as const, label: t("surveys.aiFill.attitudeCritical") },
  { value: "polarized" as const, label: t("surveys.aiFill.attitudePolarized") },
]);

type QuotaQuestion = Extract<
  SurveyQuestion,
  { type: "single" | "dropdown" | "image_single" }
>;

const quotaQuestions = computed<QuotaQuestion[]>(() => {
  const def = props.definition;
  if (!def) return [];
  return def.questions
    .filter(
      (q): q is QuotaQuestion =>
        (q.type === "single" || q.type === "dropdown" || q.type === "image_single") &&
        q.options.length >= 2 &&
        q.options.length <= 12 &&
        !/核验|质控|注意|直接选择|请选/.test(q.title), // i18n-allow
    )
    .slice(0, 8);
});

watch(
  () => props.visible,
  (open) => {
    if (!open) return;
    errorText.value = "";
    acknowledged.value = false;
    populationPrompt.value = props.definition?.researchDesign?.population?.trim() ?? "";
    const init: Record<string, Record<string, number | null>> = {};
    for (const q of quotaQuestions.value) {
      init[q.id] = Object.fromEntries(q.options.map((o) => [o.id, null]));
    }
    quotaWeights.value = init;
  },
  { immediate: true },
);

function setQuotaWeight(qid: string, optId: string, val: number | null) {
  if (!quotaWeights.value[qid]) quotaWeights.value[qid] = {};
  quotaWeights.value[qid]![optId] = val;
}

function collectQuotas(): AiFillQuotaEntry[] {
  const out: AiFillQuotaEntry[] = [];
  for (const q of quotaQuestions.value) {
    const map = quotaWeights.value[q.id];
    if (!map) continue;
    const distribution: Record<string, number> = {};
    let hasPositive = false;
    for (const opt of q.options) {
      const raw = map[opt.id];
      if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
        distribution[opt.id] = Math.min(100, raw);
        hasPositive = true;
      }
    }
    if (hasPositive) out.push({ questionId: q.id, distribution });
  }
  return out;
}

const canSubmit = computed(
  () =>
    !submitting.value &&
    acknowledged.value &&
    Boolean(props.revisionId) &&
    Number.isInteger(count.value) &&
    count.value >= 10 &&
    count.value <= 500,
);

async function submit() {
  if (!canSubmit.value) return;
  submitting.value = true;
  errorText.value = "";
  try {
    const quotas = collectQuotas();
    const batch = await api.aiFill.createBatch(props.surveyId, {
      revisionId: props.revisionId,
      ...(name.value.trim() ? { name: name.value.trim() } : {}),
      count: count.value,
      ...(populationPrompt.value.trim()
        ? { populationPrompt: populationPrompt.value.trim() }
        : {}),
      ...(quotas.length > 0 ? { quotas } : {}),
      attitudeBias: attitudeBias.value,
      acknowledgedDisclaimer: true,
    });
    notify.success(t("surveys.aiFill.startedNotice"));
    emit("started", batch);
    emit("update:visible", false);
  } catch (err) {
    if (err instanceof SurveysApiError && typeof err.detail === "object" && err.detail && "message" in err.detail) {
      errorText.value = String((err.detail as { message?: unknown }).message ?? t("surveys.aiFill.startFailed"));
    } else {
      errorText.value = t("surveys.aiFill.startFailed");
    }
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <Dialog
    :visible="visible"
    modal
    :header="t('surveys.aiFill.dialogTitle')"
    :style="{ width: 'min(620px, 94vw)' }"
    @update:visible="emit('update:visible', $event)"
  >
    <div class="ai-fill-form">
      <Message severity="warn" :closable="false">
        <strong>{{ t("surveys.aiFill.disclaimerTitle") }}</strong>
        <p class="ai-fill-form__notice-body">{{ t("surveys.aiFill.disclaimerBanner") }}</p>
      </Message>

      <div class="ai-fill-form__field">
        <label class="ai-fill-form__label">{{ t("surveys.aiFill.countLabel") }}</label>
        <div class="ai-fill-form__count-row">
          <InputNumber v-model="count" :min="10" :max="500" :step="10" show-buttons />
          <div class="ai-fill-form__presets">
            <Button
              v-for="preset in presets"
              :key="preset"
              :label="String(preset)"
              :severity="count === preset ? 'primary' : 'secondary'"
              :outlined="count !== preset"
              @click="count = preset"
            />
          </div>
        </div>
        <p class="ai-fill-form__hint">{{ t("surveys.aiFill.countHint") }}</p>
        <p class="ai-fill-form__hint ai-fill-form__estimate">{{ estimatedDurationText }}</p>
      </div>

      <div class="ai-fill-form__field">
        <label class="ai-fill-form__label">{{ t("surveys.aiFill.nameLabel") }}</label>
        <InputText
          v-model="name"
          :placeholder="t('surveys.aiFill.namePlaceholder')"
          maxlength="120"
        />
      </div>

      <div class="ai-fill-form__field">
        <label class="ai-fill-form__label">{{ t("surveys.aiFill.populationLabel") }}</label>
        <Textarea
          v-model="populationPrompt"
          :placeholder="t('surveys.aiFill.populationPlaceholder')"
          rows="3"
          maxlength="1000"
        />
        <p class="ai-fill-form__hint">{{ t("surveys.aiFill.populationHint") }}</p>
      </div>

      <div class="ai-fill-form__advanced">
        <button
          type="button"
          class="ai-fill-form__advanced-toggle"
          @click="showAdvanced = !showAdvanced"
        >
          <ChevronDown v-if="showAdvanced" :size="16" />
          <ChevronRight v-else :size="16" />
          <span>{{ t("surveys.aiFill.advancedToggle") }}</span>
        </button>

        <div v-if="showAdvanced" class="ai-fill-form__advanced-body">
          <div class="ai-fill-form__field">
            <label class="ai-fill-form__label">{{ t("surveys.aiFill.attitudeLabel") }}</label>
            <Select
              v-model="attitudeBias"
              :options="attitudeOptions"
              option-label="label"
              option-value="value"
            />
          </div>

          <div class="ai-fill-form__field">
            <label class="ai-fill-form__label">{{ t("surveys.aiFill.quotasTitle") }}</label>
            <p class="ai-fill-form__hint">{{ t("surveys.aiFill.quotasHint") }}</p>
            <p v-if="quotaQuestions.length === 0" class="ai-fill-form__hint">
              {{ t("surveys.aiFill.quotasEmpty") }}
            </p>
            <div v-else class="ai-fill-form__quota-list">
              <div v-for="q in quotaQuestions" :key="q.id" class="ai-fill-form__quota-card">
                <div class="ai-fill-form__quota-title">{{ q.title }}</div>
                <div class="ai-fill-form__quota-opts">
                  <div v-for="opt in q.options" :key="opt.id" class="ai-fill-form__quota-opt">
                    <span class="ai-fill-form__quota-opt-label">{{ opt.label }}</span>
                    <InputNumber
                      :model-value="quotaWeights[q.id]?.[opt.id] ?? null"
                      :min="0"
                      :max="100"
                      suffix="%"
                      @update:model-value="setQuotaWeight(q.id, opt.id, $event)"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <label class="ai-fill-form__ack">
        <Checkbox v-model="acknowledged" binary />
        <span>{{ t("surveys.aiFill.disclaimerCheckbox") }}</span>
      </label>

      <Message v-if="errorText" severity="error" :closable="false">
        {{ errorText }}
      </Message>
    </div>

    <template #footer>
      <Button
        :label="t('surveys.aiFill.cancel')"
        severity="secondary"
        text
        :disabled="submitting"
        @click="emit('update:visible', false)"
      />
      <Button
        :label="submitting ? t('surveys.aiFill.starting') : t('surveys.aiFill.start')"
        :icon="Sparkles"
        :loading="submitting"
        :disabled="!canSubmit"
        @click="submit"
      />
    </template>
  </Dialog>
</template>

<style scoped>
.ai-fill-form {
  display: grid;
  gap: 14px;
}
.ai-fill-form__notice-body {
  margin: 4px 0 0;
  font-size: var(--font-size-body-sm);
}
.ai-fill-form__field {
  display: grid;
  gap: 6px;
}
.ai-fill-form__label {
  font-weight: 600;
  font-size: var(--font-size-body-sm);
  color: var(--color-text-primary);
}
.ai-fill-form__hint {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-secondary);
}
.ai-fill-form__count-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.ai-fill-form__presets {
  display: flex;
  gap: 6px;
}
.ai-fill-form__advanced {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 10px 12px;
}
.ai-fill-form__advanced-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  padding: 0;
  color: var(--color-text-primary);
  font-size: var(--font-size-body-sm);
  font-weight: 500;
  cursor: pointer;
}
.ai-fill-form__advanced-toggle:focus-visible {
  outline: var(--focus-width) solid var(--focus-color);
  outline-offset: var(--focus-offset);
}
@media (pointer: coarse) {
  .ai-fill-form__advanced-toggle {
    min-height: var(--hit-min);
  }
}
.ai-fill-form__advanced-body {
  display: grid;
  gap: 12px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}
.ai-fill-form__quota-list {
  display: grid;
  gap: 10px;
  max-height: 220px;
  overflow-y: auto;
}
.ai-fill-form__quota-card {
  padding: 10px;
  border-radius: var(--radius-sm);
  background: var(--fill-subtle);
  display: grid;
  gap: 8px;
}
.ai-fill-form__quota-title {
  font-size: 13px;
  font-weight: 500;
}
.ai-fill-form__quota-opts {
  display: grid;
  gap: 6px;
}
.ai-fill-form__quota-opt {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 110px;
  align-items: center;
  gap: 8px;
}
.ai-fill-form__quota-opt-label {
  font-size: 12px;
  color: var(--color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-fill-form__ack {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: var(--font-size-body-sm);
  color: var(--color-text-primary);
  cursor: pointer;
}
.ai-fill-form__ack input {
  margin-top: 3px;
}
</style>
