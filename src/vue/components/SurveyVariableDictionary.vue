<script setup lang="ts">
import { computed, nextTick } from "vue";
import { useI18n } from "vue-i18n";
import Column from "@mango-write/ui-vue/components/Column";
import DataTable from "@mango-write/ui-vue/components/DataTable";
import type { SurveyDataset } from "../lib/dataset.js";

const props = defineProps<{ dataset: SurveyDataset }>();
const { t } = useI18n();
function optionsText(variable: SurveyDataset["variables"][number]) {
  return variable.options?.map((option) => `${option.id} = ${option.label}`).join(" · ") || "—";
}
function rowClass(variable: SurveyDataset["variables"][number]) {
  return `variable-record-${props.dataset.variables.indexOf(variable) + 1}`;
}
const constructRows = computed(() => {
  const labelById = new Map(props.dataset.variables.map((v) => [v.id, v.label]));
  return (props.dataset.constructs ?? []).map((construct) => {
    const varLabels = construct.questionIds.flatMap((qid) => {
      const matched = props.dataset.variables.filter(
        (v) => v.id === qid || v.id.startsWith(`${qid}.`),
      );
      return matched.length ? matched.map((v) => v.label) : [qid];
    });
    const scoring = construct.scoring
      ? construct.scoring.method === "mean"
        ? t("surveys.designSummary.scoringMean", { min: construct.scoring.minValid })
        : t("surveys.designSummary.scoringSum", { min: construct.scoring.minValid })
      : t("surveys.designSummary.scoringNone");
    const reverse = construct.scoring?.reverseVariableIds?.length
      ? construct.scoring.reverseVariableIds.map((id) => labelById.get(id) ?? id).join("、")
      : t("surveys.quality.constructNone");
    return {
      id: `construct:${construct.id}`,
      label: construct.label,
      items: varLabels.join("；"),
      scoring,
      reverse,
    };
  });
});
async function locateVariable(variableId: string) {
  const index = props.dataset.variables.findIndex((item) => item.id === variableId);
  if (index < 0) return;
  await nextTick();
  document
    .querySelector(`.variable-record-${index + 1}`)
    ?.scrollIntoView({ block: "center", behavior: "smooth" });
}
defineExpose({ locateVariable });
</script>

<template>
  <section class="variable-dictionary">
    <DataTable :value="dataset.variables" data-key="id" scrollable :row-class="rowClass">
      <Column field="label" :header="t('surveys.variable')" />
      <Column field="id" :header="t('surveys.variableId')">
        <template #body="{ data }"><code class="var-id">{{ data.id }}</code></template>
      </Column>
      <Column :header="t('surveys.variableType')">
        <template #body="{ data }"><span class="var-type">{{ t(`surveys.variableKind.${data.kind}`) }}</span></template>
      </Column>
      <Column :header="t('surveys.variableValues')">
        <template #body="{ data }"><span class="variable-values">{{ optionsText(data) }}</span></template>
      </Column>
    </DataTable>

    <section v-if="constructRows.length" class="construct-dictionary">
      <h3>{{ t("surveys.quality.constructsSection") }}</h3>
      <DataTable :value="constructRows" data-key="id" scrollable>
        <Column field="label" :header="t('surveys.designEditor.constructName')" />
        <Column field="items" :header="t('surveys.quality.constructItems')" />
        <Column field="scoring" :header="t('surveys.quality.constructScoring')" />
        <Column field="reverse" :header="t('surveys.quality.constructReverse')" />
      </DataTable>
    </section>
  </section>
</template>

<style scoped>
.variable-dictionary {
  display: grid;
  gap: 20px;
  min-width: 0;
}
.variable-dictionary :deep(.mw-datatable__table-container) {
  overflow-x: auto;
}
.var-id {
  color: var(--color-text-secondary);
  white-space: nowrap;
}
.var-type {
  white-space: nowrap;
}
.variable-values {
  display: block;
  min-width: 12rem;
  max-width: 32rem;
  overflow-wrap: anywhere;
}
.construct-dictionary {
  display: grid;
  gap: 10px;
}
.construct-dictionary h3 {
  margin: 0;
  font-size: var(--font-size-title-sm);
}
</style>
