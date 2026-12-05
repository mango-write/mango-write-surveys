<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import Button from "@mango-write/ui-vue/components/Button";
import { BarChart3, ChevronDown, ChevronUp, MessageSquareQuote, Sparkles, Users } from "lucide-vue-next";

const STORAGE_KEY = "mango:survey:ai-fill-intro:collapsed";

function readCollapsed(): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

const { t } = useI18n();
const collapsed = ref(readCollapsed());

function toggleCollapsed() {
  collapsed.value = !collapsed.value;
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, collapsed.value ? "1" : "0");
  } catch {
    // 隐私模式或测试环境忽略存储失败。
  }
}

const highlights = computed(() => [
  {
    key: "persona",
    icon: Users,
    title: t("surveys.aiFill.intro.why1Title"),
    desc: t("surveys.aiFill.intro.why1Desc"),
  },
  {
    key: "monologue",
    icon: MessageSquareQuote,
    title: t("surveys.aiFill.intro.why2Title"),
    desc: t("surveys.aiFill.intro.why2Desc"),
  },
  {
    key: "analysis",
    icon: BarChart3,
    title: t("surveys.aiFill.intro.why3Title"),
    desc: t("surveys.aiFill.intro.why3Desc"),
  },
]);
</script>

<template>
  <section class="ai-fill-intro" :aria-label="t('surveys.aiFill.intro.title')">
    <header class="ai-fill-intro__head">
      <div class="ai-fill-intro__lead">
        <span class="ai-fill-intro__badge" aria-hidden="true">
          <Sparkles :size="16" />
        </span>
        <div class="ai-fill-intro__copy">
          <h3 class="ai-fill-intro__title">{{ t("surveys.aiFill.intro.title") }}</h3>
          <p class="ai-fill-intro__subtitle">{{ t("surveys.aiFill.intro.subtitle") }}</p>
        </div>
      </div>
      <Button
        :label="collapsed ? t('surveys.aiFill.intro.expand') : t('surveys.aiFill.intro.collapse')"
        :icon="collapsed ? ChevronDown : ChevronUp"
        severity="secondary"
        variant="text"
        :aria-expanded="!collapsed"
        @click="toggleCollapsed"
      />
    </header>

    <div v-if="!collapsed" class="ai-fill-intro__body">
      <div class="ai-fill-intro__grid">
        <article v-for="item in highlights" :key="item.key" class="ai-fill-intro__pillar">
          <span class="ai-fill-intro__pillar-icon" aria-hidden="true">
            <component :is="item.icon" :size="16" />
          </span>
          <strong class="ai-fill-intro__pillar-title">{{ item.title }}</strong>
          <p class="ai-fill-intro__pillar-desc">{{ item.desc }}</p>
        </article>
      </div>

      <div class="ai-fill-intro__notes">
        <p class="ai-fill-intro__note">
          <strong class="ai-fill-intro__note-label">{{ t("surveys.aiFill.intro.pathLabel") }}</strong>
          <span>{{ t("surveys.aiFill.intro.pathDesc") }}</span>
        </p>
        <p class="ai-fill-intro__note">
          <strong class="ai-fill-intro__note-label">{{ t("surveys.aiFill.intro.usageLabel") }}</strong>
          <span>{{ t("surveys.aiFill.intro.usageDesc") }}</span>
        </p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.ai-fill-intro {
  display: flex;
  flex-direction: column;
  gap: var(--space-3-5, 0.875rem);
  width: 100%;
  border: var(--border-width, 1px) solid var(--border-subtle, var(--color-border-subtle));
  border-radius: var(--radius-card, var(--layout-card-radius, 0.75rem));
  background: var(--bg-raised, var(--color-surface-raised));
  box-shadow: var(--shadow-raised);
  padding: var(--space-4, 1rem) var(--space-5, 1.25rem);
  text-align: left;
}
.ai-fill-intro__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3, 0.75rem);
}
.ai-fill-intro__lead {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3, 0.75rem);
  min-width: 0;
}
.ai-fill-intro__badge {
  width: var(--size-sm-h, 2rem);
  height: var(--size-sm-h, 2rem);
  border-radius: var(--radius-md, 0.5rem);
  background: var(--accent-subtle);
  border: var(--border-width, 1px) solid var(--accent-border);
  color: var(--text-accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.ai-fill-intro__copy {
  display: flex;
  flex-direction: column;
  gap: var(--space-1, 0.25rem);
  min-width: 0;
}
.ai-fill-intro__title {
  margin: 0;
  font-size: var(--type-title-sm-size, 0.95rem);
  font-weight: var(--weight-semibold, 600);
  color: var(--text-accent);
}
.ai-fill-intro__subtitle {
  margin: 0;
  font-size: var(--type-caption-size, 0.8125rem);
  line-height: 1.55;
  color: var(--text-secondary, var(--color-text-secondary));
}
.ai-fill-intro__body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3-5, 0.875rem);
  padding-top: var(--space-3-5, 0.875rem);
  border-top: var(--border-width, 1px) solid var(--border-subtle, var(--color-border-subtle));
}
.ai-fill-intro__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-3, 0.75rem);
}
.ai-fill-intro__pillar {
  display: flex;
  flex-direction: column;
  gap: var(--space-2, 0.5rem);
  padding: var(--space-3-5, 0.875rem);
  border-radius: var(--radius-card, 0.75rem);
  border: var(--border-width, 1px) solid var(--border-subtle, var(--color-border-subtle));
  background: var(--bg-sunken);
  transition: border-color var(--duration-fast) var(--ease-standard);
}
.ai-fill-intro__pillar:hover {
  border-color: var(--accent-border);
}
.ai-fill-intro__pillar-icon {
  width: var(--size-sm-h, 2rem);
  height: var(--size-sm-h, 2rem);
  border-radius: var(--radius-md, 0.5rem);
  background: var(--fill-subtle);
  border: var(--border-width, 1px) solid var(--border-subtle, var(--color-border-subtle));
  color: var(--text-secondary, var(--color-text-secondary));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.ai-fill-intro__pillar:hover .ai-fill-intro__pillar-icon {
  background: var(--accent-subtle);
  border-color: var(--accent-border);
  color: var(--text-accent);
}
.ai-fill-intro__pillar-title {
  font-size: var(--type-body-size, 0.875rem);
  font-weight: var(--weight-semibold, 600);
  color: var(--text-primary, var(--color-text-primary));
}
.ai-fill-intro__pillar-desc {
  margin: 0;
  font-size: var(--type-caption-size, 0.8125rem);
  line-height: 1.6;
  color: var(--text-secondary, var(--color-text-secondary));
}
.ai-fill-intro__notes {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5, 0.375rem);
}
.ai-fill-intro__note {
  margin: 0;
  font-size: var(--type-caption-size, 0.8125rem);
  line-height: 1.6;
  color: var(--text-secondary, var(--color-text-secondary));
}
.ai-fill-intro__note-label {
  font-weight: var(--weight-semibold, 600);
  color: var(--text-primary, var(--color-text-primary));
}
@media (max-width: 640px) {
  .ai-fill-intro__grid {
    grid-template-columns: 1fr;
  }
}
</style>
