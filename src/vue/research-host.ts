// 研究分析扩展缝（issue #223 拆分）：research-data 的 analyses/runs/chart、
// 结果表与图表预览、用于论文，都属主站服务与生态，独立站不提供。数据段组件
// 只保留答卷列表（版本化、样本排除）与逐题摘要；研究面板作为组件由宿主经
// SurveysResearchPanelKey 注入，包只提供挂载点与激活状态，不 import 任何
// research 数据 API。主站装配：provide(SurveysResearchPanelKey, ResearchPanel)。
import { inject } from "vue";
import type { Component, InjectionKey } from "vue";

import type { SurveySampleExclusion } from "./lib/dataset.js";

/** 宿主可选返回的已有分析摘要，用于收集看板卡片角标与原地直达菜单。 */
export interface SurveysRelatedRunItem {
  runId: string;
  analysisId: string;
  title: string;
  kind: string;
  variableIds: string[];
}

/** 从收集看板发起的分析意图：直达已有结论 / 一键按默认口径出结果 / 打开自定义配置。 */
export type SurveysAnalysisFocusIntent =
  | { mode: "open-run"; runId: string }
  | {
      mode: "quick-run";
      variableId: string;
      intent: "difference" | "correlation" | "crosstab" | "reliability";
      asGroupBy?: boolean;
    }
  | { mode: "custom"; variableId: string };

/** 数据段传给研究面板的激活状态。 */
export interface SurveysResearchContext {
  surveyId: string;
  /** 数据段当前选中的采集版本（空串 = 尚未发布）。 */
  revisionId: string;
  /** 当前采集版本序号（如 1 对应 v1）。 */
  revisionNumber?: number;
  /** 问卷采集状态（用于研报头部标注「采集中」等动态语境）。 */
  surveyStatus?: string;
  /** 发布快照内冻结的研究设计背景（供研报首页呈现研究目标与人群）。 */
  researchGoal?: string;
  targetPopulation?: string;
  researchType?: string;
  canWrite: boolean;
  /** 答卷列表里标记的样本排除，研究配方原样承接。 */
  exclusions: SurveySampleExclusion[];
  /** 从数据页「去分析」跳转时预选的变量 id（可选，兼容旧入口）。 */
  focusVariableId?: string;
  /** 从收集看板原地浮层触发的结构化分析意图（优先于 focusVariableId）。 */
  focusIntent?: SurveysAnalysisFocusIntent | null;
  /** 当前选中的 AI 模拟填写批次 id（空/null = 真实回收答卷）。 */
  syntheticBatchId?: string | null;
  syntheticBatchName?: string | null;
}

/** 宿主可选注入的样本清洗持久化端口（主站走 /api/research-data/exclusions，独立站可省略）。 */
export interface SurveysExclusionsPort {
  list(surveyId: string, revisionId: string): Promise<SurveySampleExclusion[]>;
  replace(
    surveyId: string,
    revisionId: string,
    exclusions: SurveySampleExclusion[],
  ): Promise<SurveySampleExclusion[]>;
}

/** 宿主可选注入的已有分析索引端口（仅读取当前版本与数据源下的最新运行列表）。 */
export interface SurveysAnalysesIndexPort {
  listRuns(
    surveyId: string,
    revisionId: string,
    syntheticBatchId?: string | null,
  ): Promise<SurveysRelatedRunItem[]>;
}

/** 宿主研究面板接收 context；select-revision 回传版本定位，
 *  update-exclusions 同步加载配方或恢复样本后的答卷排除状态。 */
export interface SurveysResearchPanelProps {
  context: SurveysResearchContext;
}

export type { SurveySampleExclusion } from "./lib/dataset.js";

export const SurveysResearchPanelKey: InjectionKey<Component> = Symbol(
  "surveys-research-panel",
);

export const SurveysExclusionsPortKey: InjectionKey<SurveysExclusionsPort> = Symbol(
  "surveys-exclusions-port",
);

export const SurveysAnalysesIndexPortKey: InjectionKey<SurveysAnalysesIndexPort> = Symbol(
  "surveys-analyses-index-port",
);

/** 取宿主注入的研究面板；缺省返回 null（独立站没有研究分析，数据段不出挂载点）。 */
export function useSurveysResearchPanel(): Component | null {
  return inject(SurveysResearchPanelKey, null);
}

export function useSurveysExclusionsPort(): SurveysExclusionsPort | null {
  return inject(SurveysExclusionsPortKey, null);
}

export function useSurveysAnalysesIndexPort(): SurveysAnalysesIndexPort | null {
  return inject(SurveysAnalysesIndexPortKey, null);
}
