import { describe, expect, it } from "vitest";

import type { SurveyDefinition } from "../core/index.js";
import { validateSurveyAnswers } from "../core/index.js";
import {
  allocateStratifiedOptions,
  discoverConstructs,
  generateSyntheticPersonas,
  runSyntheticFillBatch,
} from "./fill-engine.js";
import type { SurveyModelPort } from "./model.js";

function sampleDefinition(): SurveyDefinition {
  return {
    version: 1,
    title: "AI 科研工具使用调研",
    description: "了解高校学生使用 AI 工具的习惯",
    consent: "匿名参与",
    pages: [
      { id: "p1", title: "背景", questionIds: ["q_gender", "q_note", "q_scale", "q_matrix"] },
      { id: "p2", title: "细节", questionIds: ["q_multi", "q_rank", "q_text", "q_num", "q_date", "q_time"] },
    ],
    questions: [
      {
        id: "q_gender",
        type: "single",
        title: "性别",
        required: true,
        options: [
          { id: "m", label: "男" },
          { id: "f", label: "女" },
        ],
      },
      { id: "q_note", type: "statement", title: "", body: "以下请按真实体验作答", required: false },
      { id: "q_scale", type: "scale", title: "总体满意度", required: true, min: 1, max: 5, minLabel: "非常不满意", maxLabel: "非常满意" },
      {
        id: "q_matrix",
        type: "matrix_single",
        title: "AI 使用行为",
        required: true,
        columns: [
          { id: "c1", label: "从不" },
          { id: "c2", label: "很少" },
          { id: "c3", label: "有时" },
          { id: "c4", label: "经常" },
          { id: "c5", label: "总是" },
        ],
        rows: [
          { id: "r1", label: "查资料" },
          { id: "r2", label: "润色（反向题）" },
        ],
      },
      {
        id: "q_multi",
        type: "multiple",
        title: "常用功能",
        required: true,
        options: [
          { id: "a", label: "检索" },
          { id: "b", label: "翻译" },
          { id: "none", label: "都不用", exclusive: true },
        ],
      },
      {
        id: "q_rank",
        type: "ranking",
        title: "优先级排序",
        required: true,
        options: [
          { id: "x", label: "准确" },
          { id: "y", label: "速度" },
        ],
      },
      { id: "q_text", type: "text", title: "补充建议", required: false, maxLength: 100 },
      { id: "q_num", type: "number", title: "每周使用小时数", required: true, min: 0, max: 50 },
      { id: "q_date", type: "date", title: "首次使用日期", required: true, min: "2023-01-01", max: "2026-12-31" },
      { id: "q_time", type: "time", title: "常用时段", required: true },
    ],
  };
}

describe("fill-engine", () => {
  it("allocates stratified quotas exactly", () => {
    const opts = [
      { id: "m", label: "男" },
      { id: "f", label: "女" },
    ];
    let s = 1;
    const rng = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const alloc = allocateStratifiedOptions(opts, { m: 60, f: 40 }, 20, rng);
    expect(alloc.filter((v) => v === "m").length).toBe(12);
    expect(alloc.filter((v) => v === "f").length).toBe(8);
  });

  it("discovers constructs automatically even without researchDesign", () => {
    const constructs = discoverConstructs(sampleDefinition());
    expect(constructs.length).toBe(2);
    expect(constructs.some((c) => c.questionIds.includes("q_matrix"))).toBe(true);
    expect(constructs.some((c) => c.questionIds.includes("q_scale"))).toBe(true);
  });

  it("generates personas honoring quotas and decoupled construct stances", () => {
    const personas = generateSyntheticPersonas(sampleDefinition(), 10, {
      populationPrompt: "高校本科生",
      quotas: [{ questionId: "q_gender", distribution: { m: 70, f: 30 } }],
      attitudeBias: "balanced",
      seed: 42,
    });
    expect(personas).toHaveLength(10);
    expect(personas.filter((p) => p.demographics.q_gender === "m")).toHaveLength(7);
    expect(personas[0]!.constructStances).toHaveLength(2);
  });

  it("fills all question types, repairs missing fields, and strips reverse-item hints from prompt", async () => {
    const def = sampleDefinition();
    const seenPrompts: string[] = [];
    let callCount = 0;

    const model: SurveyModelPort = {
      async complete(req) {
        seenPrompts.push(req.system);
        callCount += 1;
        // 首次故意漏掉 q_time 触发一次定向纠错重试；矩阵题用扁平键和数字列号测试容错归一化。
        if (callCount === 1) {
          return {
            modelId: "mock-fast",
            text: JSON.stringify({
              thoughts: { q_matrix: "平时查资料多，润色较少。" },
              answers: {
                q_scale: 4,
                "q_matrix.r1": 4,
                "q_matrix.r2": "很少",
                q_multi: ["a", "b"],
                q_rank: ["x"],
                q_text: "希望能更准确",
                q_num: 6,
                q_date: "2025-05-01",
              },
            }),
          };
        }
        return {
          modelId: "mock-fast",
          text: JSON.stringify({ answers: { q_time: "20:30" } }),
        };
      },
    };

    const collected: unknown[] = [];
    const summary = await runSyntheticFillBatch({
      definition: def,
      count: 1,
      config: { attitudeBias: "balanced", seed: 7 },
      model,
      concurrency: 1,
      onRespondent: (res) => {
        expect(validateSurveyAnswers(def, res.answers)).toEqual([]);
        expect(res.answers.q_matrix).toEqual({ r1: "c4", r2: "c2" });
        expect(res.answers.q_rank).toEqual(["x", "y"]);
        expect(res.answers.q_time).toBe("20:30");
        expect(res.answers.q_note).toBeUndefined();
        collected.push(res);
      },
    });

    expect(summary).toEqual({ completed: 1, failed: 0 });
    expect(collected).toHaveLength(1);
    expect(callCount).toBe(2);
    expect(seenPrompts[0]).not.toContain("（反向题）");
  });

  it("respects conditional showIf and prunes hidden answers", async () => {
    const def: SurveyDefinition = {
      version: 1,
      title: "条件逻辑问卷",
      description: "",
      consent: "",
      pages: [
        { id: "p1", title: "第一页", questionIds: ["q_use", "q_reason"] },
      ],
      questions: [
        {
          id: "q_use",
          type: "single",
          title: "是否使用过？",
          required: true,
          options: [
            { id: "yes", label: "是" },
            { id: "no", label: "否" },
          ],
        },
        {
          id: "q_reason",
          type: "text",
          title: "使用原因",
          required: true,
          showIf: { questionId: "q_use", op: "eq", value: "yes" },
        },
      ],
    };

    const model: SurveyModelPort = {
      async complete() {
        // 即使模型误输出了隐藏题 q_reason，引擎也应按路径裁掉。
        return { text: JSON.stringify({ answers: { q_reason: "不该出现" } }) };
      },
    };

    const resList: Record<string, unknown>[] = [];
    const summary = await runSyntheticFillBatch({
      definition: def,
      count: 2,
      config: {
        quotas: [{ questionId: "q_use", distribution: { no: 100 } }],
        attitudeBias: "balanced",
        seed: 11,
      },
      model,
      onRespondent: (r) => {
        expect(validateSurveyAnswers(def, r.answers)).toEqual([]);
        expect(r.answers.q_use).toBe("no");
        expect(r.answers.q_reason).toBeUndefined();
        resList.push(r.answers);
      },
    });
    expect(summary.completed).toBe(2);
    expect(resList).toHaveLength(2);
  });
});
