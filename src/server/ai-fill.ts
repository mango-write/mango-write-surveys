import { randomInt } from "node:crypto";

import type {
  AiFillBatchConfig,
  AiFillBatchStatus,
  AiFillBatchSummary,
  CreateAiFillBatchInput,
  SurveyDefinition,
  SurveyResponseView,
} from "../contracts/index.js";
import {
  AiFillBatchConfigSchema,
  type ResearchColumnMapping,
} from "../contracts/index.js";
import {
  surveyCellValue,
  surveyVariables,
  surveyVariablesOf,
  type SurveyAnswers,
} from "../core/index.js";
import {
  runSyntheticFillBatch,
  type SurveyModelPort,
} from "../ai/index.js";
import type { SurveysPorts } from "../ports.js";
import { numericCategoricalOptions } from "../research/dataset.js";

import { SurveyError } from "./errors.js";
import type { ResearchService } from "./research-service.js";
import { buildCsv } from "./serialize.js";
import { asAnswers, asDefinition, loadSurveyAccess } from "./service.js";

export const AI_FILL_MAX_BATCHES_PER_SURVEY = 10;
export const AI_FILL_DEFAULT_CONCURRENCY = 6;

export interface AiFillBatchRecord {
  id: string;
  userId: string;
  teamId: string | null;
  surveyId: string;
  revisionId: string;
  name: string;
  status: AiFillBatchStatus;
  targetCount: number;
  completedCount: number;
  failedCount: number;
  configJson: unknown;
  errorMessage: string | null;
  researchDatasetId: string | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

export interface AiFillResponseRecord {
  id: string;
  userId: string;
  teamId: string | null;
  batchId: string;
  surveyId: string;
  revisionId: string;
  seq: number;
  personaJson: unknown;
  answersJson: unknown;
  createdAt: Date;
}

export interface AiFillStoragePort {
  createBatch(input: {
    userId: string;
    teamId: string | null;
    surveyId: string;
    revisionId: string;
    name: string;
    targetCount: number;
    config: AiFillBatchConfig;
  }): Promise<AiFillBatchRecord>;
  findBatch(surveyId: string, batchId: string): Promise<AiFillBatchRecord | null>;
  listBatches(surveyId: string, revisionId?: string): Promise<AiFillBatchRecord[]>;
  updateBatch(
    batchId: string,
    patch: {
      status?: AiFillBatchStatus;
      completedCount?: number;
      failedCount?: number;
      config?: AiFillBatchConfig;
      errorMessage?: string | null;
      researchDatasetId?: string | null;
      completedAt?: Date | null;
    },
  ): Promise<AiFillBatchRecord | null>;
  deleteBatch(surveyId: string, batchId: string): Promise<boolean>;
  insertResponse(input: {
    userId: string;
    teamId: string | null;
    batchId: string;
    surveyId: string;
    revisionId: string;
    seq: number;
    persona: unknown;
    answers: SurveyAnswers;
  }): Promise<AiFillResponseRecord>;
  listResponses(surveyId: string, batchId: string): Promise<AiFillResponseRecord[]>;
}

export interface AiFillModelFactory {
  /** 建批次前快速校验模型可用性与用户额度，不通过抛 SurveyError（403/429/503）。 */
  precheck?: (ctx: {
    userId: string;
    teamId: string | null;
    surveyId: string;
    count: number;
  }) => Promise<void>;
  createModel: (ctx: {
    userId: string;
    teamId: string | null;
    surveyId: string;
    batchId: string;
  }) => SurveyModelPort;
}

export interface CreateAiFillServiceOptions {
  ports: SurveysPorts;
  storage: AiFillStoragePort;
  modelFactory: AiFillModelFactory;
  researchService?: ResearchService;
  concurrency?: number;
}

function parseConfig(raw: unknown): AiFillBatchConfig {
  const parsed = AiFillBatchConfigSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  return { attitudeBias: "balanced", seed: 0 };
}

function toBatchSummary(row: AiFillBatchRecord): AiFillBatchSummary {
  return {
    id: row.id,
    surveyId: row.surveyId,
    revisionId: row.revisionId,
    name: row.name,
    status: row.status,
    targetCount: row.targetCount,
    completedCount: row.completedCount,
    failedCount: row.failedCount,
    config: parseConfig(row.configJson),
    errorMessage: row.errorMessage,
    researchDatasetId: row.researchDatasetId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

function toSyntheticResponseView(row: AiFillResponseRecord): SurveyResponseView {
  const ts = row.createdAt.toISOString();
  return {
    id: row.id,
    revisionId: row.revisionId,
    answers: asAnswers(row.answersJson),
    startedAt: ts,
    completedAt: ts,
    durationMs: 0,
  };
}

function buildResponsesCsv(
  definition: SurveyDefinition,
  views: readonly SurveyResponseView[],
): string {
  const groups = definition.questions
    .filter((q) => q.type !== "statement")
    .map((question) => ({ question, variables: surveyVariablesOf(question) }));
  const columns = [
    "response_id",
    "started_at",
    "completed_at",
    "duration_ms",
    ...groups.flatMap(({ variables }) =>
      variables.map((v) =>
        v.label && v.label !== v.id ? `${v.id} (${v.label})` : v.id,
      ),
    ),
  ];
  const body = views.map((view) => [
    view.id,
    view.startedAt,
    view.completedAt,
    view.durationMs,
    ...groups.flatMap(({ question, variables }) =>
      variables.map((variable) => {
        const value = surveyCellValue(question, variable.id, view.answers[question.id]);
        return Array.isArray(value) ? JSON.stringify(value) : value;
      }),
    ),
  ]);
  return buildCsv(columns, body);
}

function buildResearchImportPayload(
  definition: SurveyDefinition,
  views: readonly SurveyResponseView[],
): { csv: string; mapping: ResearchColumnMapping[] } | null {
  const vars = surveyVariables(definition).filter(
    (v) => v.kind === "number" || v.kind === "ordinal" || numericCategoricalOptions(v) !== null,
  );
  if (vars.length === 0 || views.length === 0) return null;
  const byQid = new Map(definition.questions.map((q) => [q.id, q]));
  const columns = vars.map((v) => v.id);
  const body = views.map((view) =>
    vars.map((v) => {
      const q = byQid.get(v.questionId);
      if (!q) return "";
      const val = surveyCellValue(q, v.id, view.answers[q.id]);
      return Array.isArray(val) ? "" : val;
    }),
  );
  return {
    csv: buildCsv(columns, body),
    mapping: vars.map((v) => ({ variableId: v.id, column: v.id })),
  };
}

export function createAiFillService(options: CreateAiFillServiceOptions) {
  const { ports, storage, modelFactory, researchService } = options;
  const concurrency = options.concurrency ?? AI_FILL_DEFAULT_CONCURRENCY;
  const activeRuns = new Map<string, { controller: AbortController; manuallyCancelled: boolean }>();
  const creatingSurveys = new Set<string>();

  async function reconcileStaleBatch(batch: AiFillBatchRecord): Promise<AiFillBatchRecord> {
    if (batch.status !== "running" || activeRuns.has(batch.id)) return batch;
    const message = batch.errorMessage ?? "服务重启导致模拟填写中断，已生成的答卷已保留";
    const completedAt = new Date();
    const updated = await storage.updateBatch(batch.id, {
      status: "cancelled",
      errorMessage: message,
      completedAt,
    });
    return updated ?? { ...batch, status: "cancelled", errorMessage: message, completedAt };
  }

  async function requireBatch(
    userId: string,
    surveyId: string,
    batchId: string,
    accessMode: "read" | "write" = "read",
  ) {
    const { survey } = await loadSurveyAccess(ports, userId, surveyId, accessMode);
    const found = await storage.findBatch(surveyId, batchId);
    if (!found) throw new SurveyError("not_found", 404, "模拟填写批次不存在");
    const batch = await reconcileStaleBatch(found);
    return { survey, batch };
  }

  function startBackgroundRun(params: {
    userId: string;
    teamId: string | null;
    surveyId: string;
    revisionId: string;
    batchId: string;
    batchName: string;
    definition: SurveyDefinition;
    targetCount: number;
    config: AiFillBatchConfig;
  }): void {
    const controller = new AbortController();
    const entry = { controller, manuallyCancelled: false };
    activeRuns.set(params.batchId, entry);

    const run = async () => {
      let completed = 0;
      let failed = 0;
      let firstError: string | null = null;
      let fatalError: string | null = null;
      let detectedModelId: string | undefined;

      try {
        const model = modelFactory.createModel({
          userId: params.userId,
          teamId: params.teamId,
          surveyId: params.surveyId,
          batchId: params.batchId,
        });

        await runSyntheticFillBatch({
          definition: params.definition,
          count: params.targetCount,
          config: params.config,
          model,
          concurrency,
          signal: controller.signal,
          onRespondent: async (result) => {
            if (controller.signal.aborted) return;
            if (result.modelId && !detectedModelId) detectedModelId = result.modelId;
            await storage.insertResponse({
              userId: params.userId,
              teamId: params.teamId,
              batchId: params.batchId,
              surveyId: params.surveyId,
              revisionId: params.revisionId,
              seq: result.seq,
              persona: { ...result.persona, thoughts: result.thoughts },
              answers: result.answers,
            });
            completed += 1;
            await storage.updateBatch(params.batchId, {
              completedCount: completed,
              ...(detectedModelId && !params.config.modelId
                ? { config: { ...params.config, modelId: detectedModelId } }
                : {}),
            });
          },
          onError: async (_seq, err) => {
            failed += 1;
            const errMsg = err instanceof Error ? err.message : String(err);
            if (!firstError) firstError = errMsg;
            await storage.updateBatch(params.batchId, { failedCount: failed });
            // 遇到明确额度/鉴权拦截立刻中止整批并保留原因，避免重复撞错。
            if (err instanceof SurveyError && (err.status === 403 || err.status === 429)) {
              if (!fatalError) fatalError = errMsg;
              controller.abort();
            }
          },
        });

        let researchDatasetId: string | null = null;
        if (completed > 0 && researchService) {
          try {
            const rows = await storage.listResponses(params.surveyId, params.batchId);
            const payload = buildResearchImportPayload(
              params.definition,
              rows.map(toSyntheticResponseView),
            );
            if (payload) {
              const ds = await researchService.importDataset(params.userId, {
                surveyId: params.surveyId,
                revisionId: params.revisionId,
                name: params.batchName,
                csv: payload.csv,
                mapping: payload.mapping,
                source: {
                  kind: "synthetic",
                  title: `${params.batchName}（AI 模拟填写）`,
                  note: "由 AI 模拟填写生成，仅用于研究流程验证与统计模型预演，不可替代真实人工调查。",
                },
              });
              researchDatasetId = ds.id;
            }
          } catch {
            // 独立研究数据集投影失败不影响批次本身可用。
          }
        }

        const finalStatus: AiFillBatchStatus = entry.manuallyCancelled
          ? "cancelled"
          : fatalError
            ? "failed"
            : controller.signal.aborted
              ? firstError && completed === 0
                ? "failed"
                : "cancelled"
              : completed > 0
                ? "completed"
                : "failed";

        await storage.updateBatch(params.batchId, {
          status: finalStatus,
          completedCount: completed,
          failedCount: failed,
          errorMessage: finalStatus === "completed" ? null : (fatalError ?? firstError),
          researchDatasetId,
          completedAt: new Date(),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await storage.updateBatch(params.batchId, {
          status: completed > 0 ? "cancelled" : "failed",
          completedCount: completed,
          failedCount: failed,
          errorMessage: message.slice(0, 500),
          completedAt: new Date(),
        }).catch(() => undefined);
      } finally {
        activeRuns.delete(params.batchId);
      }
    };

    void run();
  }

  return {
    async listBatches(
      userId: string,
      surveyId: string,
      revisionId?: string | null,
    ): Promise<AiFillBatchSummary[]> {
      await loadSurveyAccess(ports, userId, surveyId, "read");
      const raw = await storage.listBatches(surveyId, revisionId ?? undefined);
      const rows = await Promise.all(raw.map(reconcileStaleBatch));
      return rows.map(toBatchSummary);
    },

    async getBatch(
      userId: string,
      surveyId: string,
      batchId: string,
    ): Promise<AiFillBatchSummary> {
      const { batch } = await requireBatch(userId, surveyId, batchId, "read");
      return toBatchSummary(batch);
    },

    async createBatch(
      userId: string,
      surveyId: string,
      input: CreateAiFillBatchInput,
    ): Promise<AiFillBatchSummary> {
      const { survey } = await loadSurveyAccess(ports, userId, surveyId, "write");
      const targetRevisionId = input.revisionId ?? survey.currentRevisionId;
      if (!targetRevisionId) {
        throw new SurveyError("survey_not_published", 409, "请先发布问卷后再使用 AI 模拟填写");
      }
      const revision = await ports.storage.findRevisionOfSurvey(surveyId, targetRevisionId);
      if (!revision) {
        throw new SurveyError("not_found", 404, "指定的发布版本不存在");
      }
      const definition = asDefinition(revision.definitionJson);
      if (!definition.questions.some((q) => q.type !== "statement")) {
        throw new SurveyError("invalid_definition", 400, "该版本没有可填写的题目");
      }

      if (creatingSurveys.has(surveyId)) {
        throw new SurveyError("ai_fill_already_running", 409, "当前问卷已有正在执行的 AI 模拟填写任务，请等待完成或先取消");
      }
      creatingSurveys.add(surveyId);
      try {
        const rawExisting = await storage.listBatches(surveyId);
        const existing = await Promise.all(rawExisting.map(reconcileStaleBatch));
        if (existing.some((b) => b.status === "running")) {
          throw new SurveyError("ai_fill_already_running", 409, "当前问卷已有正在执行的 AI 模拟填写任务，请等待完成或先取消");
        }
        if (existing.length >= AI_FILL_MAX_BATCHES_PER_SURVEY) {
          throw new SurveyError(
            "ai_fill_batch_limit",
            409,
            `单份问卷最多保留 ${AI_FILL_MAX_BATCHES_PER_SURVEY} 个模拟填写批次，请先删除旧批次`,
          );
        }

        // 校验用户配额指向的题目与选项是否合法
        if (input.quotas?.length) {
          const byId = new Map(definition.questions.map((q) => [q.id, q]));
          for (const quota of input.quotas) {
            const q = byId.get(quota.questionId);
            if (!q || (q.type !== "single" && q.type !== "dropdown" && q.type !== "image_single")) {
              throw new SurveyError("invalid_quota", 400, `配额题目 ${quota.questionId} 不是有效的单选题`);
            }
            for (const optId of Object.keys(quota.distribution)) {
              if (!q.options.some((o) => o.id === optId)) {
                throw new SurveyError("invalid_quota", 400, `配额选项 ${optId} 不存在于题目 ${quota.questionId}`);
              }
            }
          }
        }

        if (modelFactory.precheck) {
          await modelFactory.precheck({
            userId,
            teamId: survey.teamId,
            surveyId,
            count: input.count,
          });
        }

        const seed = input.seed ?? randomInt(1, 0x7fffffff);
        const batchIndex = existing.length + 1;
        const name = input.name?.trim() || `AI 模拟填写 #${batchIndex}（${input.count} 份）`;
        const config: AiFillBatchConfig = {
          ...(input.populationPrompt ? { populationPrompt: input.populationPrompt } : {}),
          ...(input.quotas?.length ? { quotas: input.quotas } : {}),
          attitudeBias: input.attitudeBias,
          seed,
        };

        const batch = await storage.createBatch({
          userId,
          teamId: survey.teamId,
          surveyId,
          revisionId: revision.id,
          name,
          targetCount: input.count,
          config,
        });

        startBackgroundRun({
          userId,
          teamId: survey.teamId,
          surveyId,
          revisionId: revision.id,
          batchId: batch.id,
          batchName: batch.name,
          definition,
          targetCount: input.count,
          config,
        });

        return toBatchSummary(batch);
      } finally {
        creatingSurveys.delete(surveyId);
      }
    },

    async cancelBatch(
      userId: string,
      surveyId: string,
      batchId: string,
    ): Promise<AiFillBatchSummary> {
      const { batch } = await requireBatch(userId, surveyId, batchId, "write");
      const active = activeRuns.get(batch.id);
      if (active) {
        active.manuallyCancelled = true;
        active.controller.abort();
      }
      if (batch.status === "running") {
        const updated = await storage.updateBatch(batch.id, {
          status: "cancelled",
          completedAt: new Date(),
        });
        if (updated) return toBatchSummary(updated);
      }
      return toBatchSummary(batch);
    },

    async deleteBatch(
      userId: string,
      surveyId: string,
      batchId: string,
    ): Promise<void> {
      const { batch } = await requireBatch(userId, surveyId, batchId, "write");
      if (batch.status === "running") {
        throw new SurveyError("ai_fill_running", 409, "批次正在生成中，请先中止后再删除");
      }
      await storage.deleteBatch(surveyId, batch.id);
    },

    async listBatchResponses(
      userId: string,
      surveyId: string,
      batchId: string,
    ): Promise<SurveyResponseView[]> {
      await requireBatch(userId, surveyId, batchId, "read");
      const rows = await storage.listResponses(surveyId, batchId);
      return rows.map(toSyntheticResponseView);
    },

    async exportBatchCsv(
      userId: string,
      surveyId: string,
      batchId: string,
    ): Promise<{ filename: string; csv: string }> {
      const { survey, batch } = await requireBatch(userId, surveyId, batchId, "read");
      const revision = await ports.storage.findRevisionOfSurvey(surveyId, batch.revisionId);
      if (!revision) throw new SurveyError("not_found", 404);
      const definition = asDefinition(revision.definitionJson);
      const rows = await storage.listResponses(surveyId, batchId);
      // 导出纯标准答卷列，不附加 AI 水印行，便于用户自由导入 SPSS/R 或与人工样本合并。
      return {
        filename: `survey-${survey.slug}-v${revision.revision}.csv`,
        csv: buildResponsesCsv(definition, rows.map(toSyntheticResponseView)),
      };
    },

    async readSyntheticDatasetSource(
      userId: string,
      surveyId: string,
      revisionId: string,
      batchId: string,
    ): Promise<{
      survey: { id: string; title: string; userId: string; teamId: string | null };
      revision: {
        id: string;
        revision: number;
        definition: SurveyDefinition;
        contentHash: string;
      };
      responses: SurveyResponseView[];
    }> {
      const { survey, batch } = await requireBatch(userId, surveyId, batchId, "read");
      if (batch.revisionId !== revisionId) {
        throw new SurveyError("not_found", 404, "模拟填写批次与当前发布版本不匹配");
      }
      const revision = await ports.storage.findRevisionOfSurvey(surveyId, revisionId);
      if (!revision) throw new SurveyError("not_found", 404);
      const rows = await storage.listResponses(surveyId, batchId);
      return {
        survey: {
          id: survey.id,
          title: survey.title,
          userId: survey.userId,
          teamId: survey.teamId,
        },
        revision: {
          id: revision.id,
          revision: revision.revision,
          definition: asDefinition(revision.definitionJson),
          contentHash: revision.contentHash,
        },
        responses: rows.map(toSyntheticResponseView),
      };
    },
  };
}

export type AiFillService = ReturnType<typeof createAiFillService>;
