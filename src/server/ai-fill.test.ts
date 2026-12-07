import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import type { SurveyDefinition } from "../core/index.js";
import type { SurveysPorts, SurveyRecord, SurveyRevisionRecord } from "../ports.js";
import { SurveyError } from "./errors.js";
import {
  createAiFillService,
  type AiFillBatchRecord,
  type AiFillResponseRecord,
  type AiFillStoragePort,
} from "./ai-fill.js";
import { createSurveysManageRoutes } from "./routes.js";
import { createSurveysCollection } from "./collection.js";
import { createSurveysMedia } from "./media.js";
import { createSurveysService } from "./service.js";

function makeDefinition(): SurveyDefinition {
  return {
    version: 1,
    title: "测试量表",
    description: "",
    consent: "",
    pages: [{ id: "p1", title: "页1", questionIds: ["q1", "q2"] }],
    questions: [
      {
        id: "q1",
        type: "single",
        title: "年级",
        required: true,
        options: [
          { id: "g1", label: "大一" },
          { id: "g2", label: "大二" },
        ],
      },
      { id: "q2", type: "scale", title: "满意度", required: true, min: 1, max: 5, minLabel: "低", maxLabel: "高" },
    ],
  };
}

function createMemoryHarness() {
  const surveyId = randomUUID();
  const revisionId = randomUUID();
  const userId = "user-1";
  const def = makeDefinition();

  const survey: SurveyRecord = {
    id: surveyId,
    userId,
    teamId: null,
    title: def.title,
    slug: "abcdefghijklmnop",
    status: "published",
    currentRevisionId: revisionId,
    draftVersion: 1,
    draftJson: def,
    completedCount: 0,
    responseLimit: 500,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
  };
  const revision: SurveyRevisionRecord = {
    id: revisionId,
    surveyId,
    revision: 1,
    definitionJson: def,
    contentHash: "a".repeat(64),
    createdAt: new Date(),
  };

  const batches = new Map<string, AiFillBatchRecord>();
  const responses: AiFillResponseRecord[] = [];

  const ports: SurveysPorts = {
    auth: {
      resolveResourceAccess: async () => ({ canRead: true, canWrite: true, canDelete: true }),
      resolveSpaceAccess: async () => ({ canRead: true, canWrite: true }),
      isCollectionAllowed: async () => true,
      runInResourceSpace: async (_t, fn) => fn(),
    },
    storage: {
      findById: async (id) => (id === surveyId ? survey : null),
      findBySlug: async () => survey,
      listByOwner: async () => [survey],
      create: async () => ({ id: surveyId }),
      countStarted: async () => 0,
      countFinished: async () => 0,
      listRevisions: async () => [{ id: revisionId, revision: 1, contentHash: revision.contentHash, definition: def, createdAt: revision.createdAt }],
      findReview: async () => null,
      findRevisionOfSurvey: async (sid, rid) => (sid === surveyId && rid === revisionId ? revision : null),
      listFinishedResponses: async () => [],
      findMediaBinding: async () => null,
      createMediaBinding: async () => { throw new Error("unused"); },
      findPublishedAssetSha: async () => null,
      withSurveyLock: async () => { throw new Error("unused"); },
    },
    media: {
      put: async () => { throw new Error("unused"); },
      get: async () => null,
      collectAfterRelease: async () => {},
    },
  };

  const aiFillStorage: AiFillStoragePort = {
    async createBatch(input) {
      const now = new Date();
      const row: AiFillBatchRecord = {
        id: randomUUID(),
        userId: input.userId,
        teamId: input.teamId,
        surveyId: input.surveyId,
        revisionId: input.revisionId,
        name: input.name,
        status: "running",
        targetCount: input.targetCount,
        completedCount: 0,
        failedCount: 0,
        configJson: input.config,
        errorMessage: null,
        researchDatasetId: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      };
      batches.set(row.id, row);
      return row;
    },
    async findBatch(sid, bid) {
      const b = batches.get(bid);
      return b && b.surveyId === sid ? b : null;
    },
    async listBatches(sid, rid) {
      return [...batches.values()].filter((b) => b.surveyId === sid && (!rid || b.revisionId === rid));
    },
    async updateBatch(bid, patch) {
      const b = batches.get(bid);
      if (!b) return null;
      const next: AiFillBatchRecord = {
        ...b,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.completedCount !== undefined ? { completedCount: patch.completedCount } : {}),
        ...(patch.failedCount !== undefined ? { failedCount: patch.failedCount } : {}),
        ...(patch.config !== undefined ? { configJson: patch.config } : {}),
        ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
        ...(patch.researchDatasetId !== undefined ? { researchDatasetId: patch.researchDatasetId } : {}),
        ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt } : {}),
        updatedAt: new Date(),
      };
      batches.set(bid, next);
      return next;
    },
    async deleteBatch(sid, bid) {
      const b = batches.get(bid);
      if (!b || b.surveyId !== sid) return false;
      batches.delete(bid);
      for (let i = responses.length - 1; i >= 0; i -= 1) {
        if (responses[i]!.batchId === bid) responses.splice(i, 1);
      }
      return true;
    },
    async insertResponse(input) {
      const row: AiFillResponseRecord = {
        id: randomUUID(),
        userId: input.userId,
        teamId: input.teamId,
        batchId: input.batchId,
        surveyId: input.surveyId,
        revisionId: input.revisionId,
        seq: input.seq,
        personaJson: input.persona,
        answersJson: input.answers,
        createdAt: new Date(),
      };
      responses.push(row);
      return row;
    },
    async listResponses(sid, bid) {
      return responses.filter((r) => r.surveyId === sid && r.batchId === bid).sort((a, b) => a.seq - b.seq);
    },
  };

  const aiFill = createAiFillService({
    ports,
    storage: aiFillStorage,
    modelFactory: {
      createModel: () => ({
        async complete() {
          return {
            modelId: "mock-fast",
            text: JSON.stringify({ thoughts: { page_p1: "总体满意" }, answers: { q2: 4 } }),
          };
        },
      }),
    },
    concurrency: 3,
  });

  const routes = createSurveysManageRoutes({
    service: createSurveysService(ports),
    collection: createSurveysCollection(ports),
    media: createSurveysMedia(ports),
    aiFill,
    actorOf: () => ({ userId, space: { kind: "personal" } }),
  });

  return { surveyId, revisionId, userId, routes, aiFill, batches, aiFillStorage, ports };
}

describe("ai-fill service & routes", () => {
  it("rejects batch creation without acknowledgedDisclaimer", async () => {
    const { surveyId, routes } = createMemoryHarness();
    const res = await routes.request(`/${surveyId}/ai-fill/batches`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ count: 10 }),
    });
    expect(res.status).toBe(400);
  });

  it("runs batch to completion, serves responses & clean CSV, and isolates from real responses", async () => {
    const { surveyId, revisionId, userId, routes, aiFill } = createMemoryHarness();
    const createRes = await routes.request(`/${surveyId}/ai-fill/batches`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        revisionId,
        count: 10,
        populationPrompt: "本科生",
        acknowledgedDisclaimer: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string };

    // 等待后台异步批次完成
    let status = "running";
    for (let i = 0; i < 40 && status === "running"; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
      const poll = await routes.request(`/${surveyId}/ai-fill/batches/${created.id}`);
      const body = (await poll.json()) as { status: string; completedCount: number };
      status = body.status;
    }
    expect(status).toBe("completed");

    // 真实答卷仍为 0（严格隔离）
    const realRes = await routes.request(`/${surveyId}/responses?revisionId=${revisionId}`);
    expect(((await realRes.json()) as { items: unknown[] }).items).toHaveLength(0);

    // 合成批次答卷为 10 份
    const synthRes = await routes.request(`/${surveyId}/ai-fill/batches/${created.id}/responses`);
    const synthBody = (await synthRes.json()) as { items: Array<{ answers: Record<string, unknown> }> };
    expect(synthBody.items).toHaveLength(10);
    expect(synthBody.items[0]!.answers.q2).toBe(4);

    // 导出 CSV 为纯净列格式，不含 AI 水印行
    const csvRes = await routes.request(`/${surveyId}/ai-fill/batches/${created.id}/export`);
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    const lines = csvText.trim().split(/\r?\n/);
    expect(lines).toHaveLength(11);
    expect(csvText).not.toContain("AI 合成");

    // research-data 窄口可直接读取该批次
    const source = await aiFill.readSyntheticDatasetSource(userId, surveyId, revisionId, created.id);
    expect(source.responses).toHaveLength(10);

    // 删除批次后清理干净
    const delRes = await routes.request(`/${surveyId}/ai-fill/batches/${created.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
    const afterList = await routes.request(`/${surveyId}/ai-fill/batches`);
    expect(((await afterList.json()) as { items: unknown[] }).items).toHaveLength(0);
  });

  it("rejects non-UUID revisionId query and reconciles stale running batch after restart", async () => {
    const { surveyId, revisionId, userId, routes, batches } = createMemoryHarness();
    const badRes = await routes.request(`/${surveyId}/ai-fill/batches?revisionId=not-a-uuid`);
    expect(badRes.status).toBe(400);

    // 模拟进程重启后遗留在存储中的 running 批次（内存 activeRuns 中不存在）
    const staleId = randomUUID();
    const now = new Date();
    batches.set(staleId, {
      id: staleId,
      userId,
      teamId: null,
      surveyId,
      revisionId,
      name: "遗留批次",
      status: "running",
      targetCount: 20,
      completedCount: 5,
      failedCount: 0,
      configJson: { attitudeBias: "balanced", seed: 1 },
      errorMessage: null,
      researchDatasetId: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    });

    const listRes = await routes.request(`/${surveyId}/ai-fill/batches`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: Array<{ id: string; status: string; errorMessage: string | null }> };
    expect(listBody.items[0]).toMatchObject({ id: staleId, status: "cancelled" });
    expect(listBody.items[0]!.errorMessage).toBeTruthy();
  });

  it("blocks deleting a running batch and surfaces 429 quota failures as failed status", async () => {
    const { surveyId, revisionId, userId, aiFillStorage, ports } = createMemoryHarness();
    let calls = 0;
    const quotaAiFill = createAiFillService({
      ports,
      storage: aiFillStorage,
      modelFactory: {
        createModel: () => ({
          async complete() {
            calls += 1;
            await new Promise((r) => setTimeout(r, 15));
            if (calls > 2) {
              throw new SurveyError("ai_quota_exceeded", 429, "当前 AI 额度不足");
            }
            return {
              modelId: "mock-fast",
              text: JSON.stringify({ thoughts: { page_p1: "满意" }, answers: { q2: 4 } }),
            };
          },
        }),
      },
      concurrency: 1,
    });

    const batch = await quotaAiFill.createBatch(userId, surveyId, {
      revisionId,
      count: 10,
      attitudeBias: "balanced",
      acknowledgedDisclaimer: true,
    });
    // 运行中禁止直接删除
    await expect(quotaAiFill.deleteBatch(userId, surveyId, batch.id)).rejects.toMatchObject({
      status: 409,
    });

    let current = await quotaAiFill.getBatch(userId, surveyId, batch.id);
    for (let i = 0; i < 40 && current.status === "running"; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
      current = await quotaAiFill.getBatch(userId, surveyId, batch.id);
    }
    expect(current.status).toBe("failed");
    expect(current.errorMessage).toContain("额度不足");
    expect(current.completedCount).toBe(2);
  });
});
