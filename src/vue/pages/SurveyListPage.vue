<script setup lang="ts">
// 问卷列表页（issue #217）：搜索/状态筛选 + 统一建卷起点。建卷入口收敛进
// SurveyCreateStart（issue #224 M3）：空列表首访是 hero 密度，有问卷的返回态是
// 列表上方的紧凑卡——同一组件同一业务逻辑，只按状态换密度。模板/空白弹层留在
// 本页；导航一律走宿主 host.navigate（spaceLink 的 u./t. 前缀是宿主语义）；
// survey_create 交付帧经 host.copilot 桥接：载荷交接给工作区 + toast + 导航，
// 本页不感知 copilot-island 内部。
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import Button from "@mango-write/ui-vue/components/Button";
import Dialog from "@mango-write/ui-vue/components/Dialog";
import IconField from "@mango-write/ui-vue/components/IconField";
import InputIcon from "@mango-write/ui-vue/components/InputIcon";
import InputText from "@mango-write/ui-vue/components/InputText";
import Tag from "@mango-write/ui-vue/components/Tag";
import Message from "@mango-write/ui-vue/components/Message";
import { ChevronRight, ClipboardList, Search } from "lucide-vue-next";
import type { SurveyStatus, SurveySummary } from "../../contracts/index.js";

import { AsyncSlot, PageHeader as SurveyPageHeader } from "@mango-write/ui-vue";
import { useSurveysHost, type SurveysCopilotHandlers } from "../host.js";
import { useSurveysNotify } from "../notify.js";
import { useSurveysApi } from "../api.js";
import { setAiCreatedSurveyHandoff } from "../lib/ai-created-handoff.js";
import { formatSurveyDate } from "../lib/dataset.js";
import SurveyCreateStart from "../components/SurveyCreateStart.vue";
import SurveyAiFillIntroCard from "../components/SurveyAiFillIntroCard.vue";
import SurveyTemplatePicker from "../components/SurveyTemplatePicker.vue";
import type { SurveyTemplate } from "../lib/templates.js";

const { t } = useI18n();
const host = useSurveysHost();
const notify = useSurveysNotify();
const surveysApi = useSurveysApi();
const hostOwnsPageTitle = computed(() => Boolean(host.hostOwnsPageTitle));

const items = ref<SurveySummary[]>([]);
const loading = ref(true);
const busy = ref(false);
const error = ref("");
const search = ref("");
const statusFilter = ref<"all" | SurveyStatus>("all");
const createOpen = ref(false);
const createError = ref("");
const newTitle = ref("");
const templateOpen = ref(false);
const templateBusy = ref(false);

const pageActive = ref(true);
const copilotOwner = Symbol("surveys-list");
let wasDeactivated = false;
let loadGeneration = 0;

// survey_create 交付帧 → 载荷交接给工作区（落地提示卡）+ toast + 导航。
const copilotHandlers: SurveysCopilotHandlers = {
  onSurveyDeliveryFrame: (delivery) => {
    if (!pageActive.value || delivery.type !== "survey_create") return;
    setAiCreatedSurveyHandoff(delivery);
    notify.success(t("surveys.copilot.created", { title: delivery.title }));
    host.navigate({ name: "surveys.detail", surveyId: delivery.surveyId });
  },
};
let unregisterCopilotHandlers: (() => void) | undefined;
function mountCopilotHandlers() {
  if (unregisterCopilotHandlers) return;
  unregisterCopilotHandlers = host.copilot?.registerHandlers(copilotHandlers);
}
function unmountCopilotHandlers() {
  unregisterCopilotHandlers?.();
  unregisterCopilotHandlers = undefined;
}
mountCopilotHandlers();

function syncListSurfacePresentation() {
  if (!pageActive.value) return;
  host.copilot?.setSurfacePresentation?.(
    {
      title: t("surveys.copilot.listTitle"),
      description: t("surveys.copilot.listDescription"),
      composerPlaceholder: t("surveys.copilot.listPlaceholder"),
      actions: [
        { id: "survey-generate", label: t("surveys.copilot.generate"), primary: true, prompt: t("surveys.copilot.generateTemplate") },
      ],
    },
    copilotOwner,
  );
}
syncListSurfacePresentation();

onActivated(() => {
  pageActive.value = true;
  mountCopilotHandlers();
  syncListSurfacePresentation();
  if (wasDeactivated && !loading.value) {
    wasDeactivated = false;
    void reconcileOnActivated();
  }
});
onDeactivated(() => {
  pageActive.value = false;
  wasDeactivated = true;
  unmountCopilotHandlers();
  host.copilot?.releasePageState(copilotOwner);
});
onBeforeUnmount(() => {
  pageActive.value = false;
  unmountCopilotHandlers();
  host.copilot?.releasePageState(copilotOwner);
});

const statusOptions = computed(() => {
  const counts = {
    all: items.value.length,
    draft: 0,
    published: 0,
    paused: 0,
    closed: 0,
  };
  for (const item of items.value) counts[item.status] += 1;
  return (["all", "draft", "published", "paused", "closed"] as const).map((value) => {
    const base = value === "all" ? t("surveys.filterAll") : t(`surveys.status.${value}`);
    const count = counts[value];
    return { value, label: count > 0 ? `${base} (${count})` : base };
  });
});

const filtered = computed(() => {
  const term = search.value.trim().toLocaleLowerCase();
  return items.value.filter((item) => {
    const statusOk =
      statusFilter.value === "all" || item.status === statusFilter.value;
    const termOk = !term || item.title.toLocaleLowerCase().includes(term);
    return statusOk && termOk;
  });
});

function errorMessage(): string {
  return t("surveys.requestFailed");
}

async function load() {
  const own = ++loadGeneration;
  wasDeactivated = false;
  loading.value = true;
  error.value = "";
  try {
    const res = await surveysApi.list();
    if (own !== loadGeneration) return;
    items.value = res.items;
  } catch {
    if (own === loadGeneration) error.value = errorMessage();
  } finally {
    if (own === loadGeneration) {
      loading.value = false;
      if (wasDeactivated && pageActive.value) {
        wasDeactivated = false;
        void reconcileOnActivated();
      }
    }
  }
}

async function reconcileOnActivated() {
  if (loading.value || busy.value || templateBusy.value) return;
  const own = ++loadGeneration;
  try {
    const res = await surveysApi.list();
    if (!pageActive.value || own !== loadGeneration) return;
    items.value = res.items;
    error.value = "";
  } catch {
    // KeepAlive 切回静默对账失败保留既有列表与筛选态，不打断浏览。
  }
}

async function create() {
  if (busy.value) return;
  busy.value = true;
  createError.value = "";
  try {
    const next = await surveysApi.create(newTitle.value.trim());
    createOpen.value = false;
    newTitle.value = "";
    host.navigate({ name: "surveys.detail", surveyId: next.id });
  } catch {
    createError.value = errorMessage();
  } finally {
    busy.value = false;
  }
}

// 模板建卷（issue #217）：走既有 create + save 草稿通道——创建后立即把模板
// 定义存为草稿 v1（幂等：同一模板重复选择总是得到独立的新问卷），标题可改。
async function createFromTemplate(template: SurveyTemplate) {
  if (templateBusy.value) return;
  templateBusy.value = true;
  error.value = "";
  try {
    const created = await surveysApi.create(template.definition.title);
    await surveysApi.save(created.id, created.draftVersion, template.definition);
    templateOpen.value = false;
    host.navigate({ name: "surveys.detail", surveyId: created.id });
  } catch {
    error.value = errorMessage();
  } finally {
    templateBusy.value = false;
  }
}

function severity(status: string) {
  return status === "published"
    ? "success"
    : status === "paused"
      ? "warn"
      : "secondary";
}

function openSurvey(id: string) {
  host.navigate({ name: "surveys.detail", surveyId: id });
}

onMounted(load);
</script>
<template>
  <section class="tw:flex tw:h-full tw:min-h-0 tw:flex-col">
    <h1 v-if="hostOwnsPageTitle" class="survey-sr-only">{{ t("surveys.heading") }}</h1>
    <SurveyPageHeader v-else :title="t('surveys.heading')">
      <template #icon><ClipboardList :size="16" /></template>
    </SurveyPageHeader>
    <div class="tw:min-h-0 tw:flex-1 tw:overflow-y-auto">
    <div
      class="tw:mx-auto tw:flex tw:max-w-3xl tw:flex-col tw:gap-5 tw:px-4 tw:py-6 tw:md:px-6"
    >
      <SurveyCreateStart
        v-if="items.length"
        variant="compact"
        @pick-template="templateOpen = true"
        @create-blank="createError = ''; createOpen = true"
      />
      <SurveyAiFillIntroCard v-if="items.length" />
      <div v-if="items.length" class="mw-toolbar tw:flex tw:flex-wrap tw:items-center tw:justify-between tw:gap-3">
        <IconField class="tw:min-w-52 tw:flex-1 tw:max-w-64">
          <InputIcon><Search /></InputIcon>
          <InputText
            v-model="search"
            :placeholder="t('surveys.searchPlaceholder')"
            :aria-label="t('surveys.searchPlaceholder')"
            class="tw:w-full"
          />
        </IconField>
        <div
          class="tw:flex tw:flex-wrap tw:items-center tw:gap-1"
          role="group"
          :aria-label="t('surveys.statusFilter')"
        >
          <Button
            v-for="option in statusOptions"
            :key="option.value"
            class="filter-option"
            :label="option.label"
            severity="secondary"
            :variant="statusFilter === option.value ? undefined : 'text'"
            :aria-pressed="statusFilter === option.value"
            @click="statusFilter = option.value"
          />
        </div>
      </div>

      <Message v-if="error && items.length" severity="error" :closable="false">
        {{ error }}
        <Button :label="t('surveys.reload')" text @click="load" />
      </Message>

      <AsyncSlot
        :status="
          loading
            ? 'loading'
            : error && !items.length
              ? 'error'
              : !items.length
                ? 'empty'
                : 'ready'
        "
        skeleton="list"
        empty-title="surveys.empty"
        empty-hint="surveys.emptyHint"
        error-title="surveys.requestFailed"
        @retry="load"
      >
        <template #empty-action>
          <div class="tw:flex tw:w-full tw:flex-col tw:gap-4">
            <SurveyCreateStart
              variant="hero"
              @pick-template="templateOpen = true"
              @create-blank="createError = ''; createOpen = true"
            />
            <SurveyAiFillIntroCard />
          </div>
        </template>
        <p
          v-if="items.length && !filtered.length"
          class="tw:m-0 tw:p-4 tw:text-center tw:text-sm tw:text-muted"
        >
          {{ t("surveys.noMatch") }}
        </p>
        <div v-else-if="filtered.length" class="mw-group-card">
          <button
            v-for="(item, index) in filtered"
            :key="item.id"
            type="button"
            :style="{ '--mw-card-i': index }"
            class="survey-row tw:text-default"
            @click="openSurvey(item.id)"
          >
            <div class="survey-row-main">
              <strong class="tw:block tw:truncate tw:text-[15px] tw:font-semibold">
                {{ item.title }}
              </strong>
              <p class="tw:m-0 tw:mt-1.5 tw:text-[11px] tw:text-faint tw:tabular-nums">
                {{ t("surveys.responsesCount", { n: item.completedCount }) }} ·
                {{ formatSurveyDate(item.updatedAt) }}
              </p>
            </div>
            <Tag
              :value="t(`surveys.status.${item.status}`)"
              :severity="severity(item.status)"
            />
            <ChevronRight class="tw:text-faint" />
          </button>
        </div>
      </AsyncSlot>
    </div>
    </div>
  </section>
  <Dialog
    v-model:visible="createOpen"
    modal
    :header="t('surveys.create')"
    class="survey-dialog"
  >
    <label class="dialog-field">
      {{ t("surveys.title") }}
      <InputText
        v-model="newTitle"
        fluid
        autofocus
        :maxlength="200"
        @keyup.enter="newTitle.trim() && create()"
      />
    </label>
    <Message v-if="createError" severity="error" :closable="false" class="tw:mt-3">
      {{ createError }}
    </Message>
    <template #footer>
      <Button
        :label="t('surveys.cancel')"
        text
        severity="secondary"
        @click="createOpen = false"
      />
      <Button
        :label="t('surveys.create')"
        :disabled="!newTitle.trim()"
        :loading="busy"
        @click="create"
      />
    </template>
  </Dialog>
  <SurveyTemplatePicker
    :visible="templateOpen"
    :busy="templateBusy"
    @update:visible="templateOpen = $event"
    @select="createFromTemplate"
  />
</template>
<style scoped>
.survey-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.survey-row {
  display: flex;
  width: 100%;
  position: relative;
  align-items: center;
  gap: var(--layout-card-padding);
  padding: 12px 16px;
  border: 0;
  background: transparent;
  font: inherit;
  text-align: left;
  text-decoration: none;
  cursor: pointer;
  animation: mw-card-in var(--motion-duration-spatial) var(--motion-ease-emphasized) both;
  animation-delay: calc(min(var(--mw-card-i, 0), 8) * 48ms);
  transition: background-color var(--motion-duration-fast) var(--motion-ease-standard);
}
.survey-row + .survey-row::before {
  content: "";
  position: absolute;
  top: 0;
  left: 1rem;
  right: 1rem;
  height: 1px;
  background: var(--color-border-subtle);
}
.survey-row:hover {
  background: var(--color-bg-soft);
}
.survey-row:focus-visible {
  outline: none;
  box-shadow: var(--effect-focus-ring);
}
.survey-row-main {
  flex: 1;
  min-width: 0;
}
.dialog-field {
  display: grid;
  gap: 0.5rem;
  width: 100%;
  min-width: 0;
}
:global(.survey-dialog) {
  width: min(30rem, calc(100vw - 2rem));
}
@media (prefers-reduced-motion: reduce) {
  .survey-row {
    animation: none;
    transition: none;
  }
}
</style>
