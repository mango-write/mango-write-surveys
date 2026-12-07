import { canonicalSurveyJson } from "../../core/index.js";
import type { SurveyDefinition, SurveyOp, SurveyReviewFinding } from "../../contracts/index.js";
import type { ReviewChangeRow } from "./review-change-rows.js";

export interface AppliedAiEditSummary {
  operationId: string;
  summary: string;
  count: number;
  questionIds: string[];
  coverChanged: boolean;
  readOnly: boolean;
  copyText?: string;
}

export function summarizeAppliedEdit(
  before: SurveyDefinition,
  after: SurveyDefinition,
  ops: readonly SurveyOp[],
  meta: { operationId: string; summary: string },
): AppliedAiEditSummary {
  const beforeMap = new Map(before.questions.map((q) => [q.id, q]));
  const afterMap = new Map(after.questions.map((q) => [q.id, q]));
  const touched = new Set<string>();

  for (const op of ops) {
    if ("questionId" in op && typeof op.questionId === "string" && afterMap.has(op.questionId)) {
      touched.add(op.questionId);
    }
    if (op.op === "add_question" && typeof op.question.id === "string" && afterMap.has(op.question.id)) {
      touched.add(op.question.id);
    }
  }

  for (const question of after.questions) {
    const prev = beforeMap.get(question.id);
    if (!prev || JSON.stringify(prev) !== JSON.stringify(question)) {
      touched.add(question.id);
    }
  }

  const orderedIds: string[] = [];
  for (const page of after.pages) {
    for (const qId of page.questionIds) {
      if (touched.has(qId) && !orderedIds.includes(qId)) orderedIds.push(qId);
    }
  }
  for (const qId of touched) {
    if (!orderedIds.includes(qId)) orderedIds.push(qId);
  }

  const coverChanged =
    before.title !== after.title ||
    before.description !== after.description ||
    before.consent !== after.consent ||
    JSON.stringify(before.researchDesign ?? null) !== JSON.stringify(after.researchDesign ?? null) ||
    ops.some((op) => op.op === "set_meta");

  const changedCount = Math.max(ops.length, orderedIds.length + (coverChanged ? 1 : 0));
  return {
    operationId: meta.operationId,
    summary: meta.summary,
    count: canonicalSurveyJson(before) === canonicalSurveyJson(after) ? ops.length : changedCount,
    questionIds: orderedIds,
    coverChanged,
    readOnly: false,
  };
}

export function formatFindingCopyText(
  finding: SurveyReviewFinding,
  rows: readonly ReviewChangeRow[],
  labels: { heading: string; impact: string; before: string; after: string },
): string {
  const lines: string[] = [`${labels.heading} — ${finding.title}`];
  if (finding.impact) lines.push(`${labels.impact}${finding.impact}`);
  if (rows.length) {
    for (const row of rows) {
      const prefix = row.location ?? row.field;
      lines.push(`- ${prefix}: ${labels.before}: ${row.before} -> ${labels.after}: ${row.after}`);
    }
  } else if (finding.recommendation) {
    lines.push(finding.recommendation);
  }
  return lines.join("\n");
}

export function formatReadOnlyEditCopyText(
  summary: string,
  ops: readonly SurveyOp[],
): string {
  const lines: string[] = [];
  if (summary) lines.push(summary);
  for (const op of ops) {
    if (op.op === "update_question") {
      lines.push(`- update_question (${op.questionId}): ${JSON.stringify(op.patch)}`);
    } else if (op.op === "add_question") {
      lines.push(`- add_question (${op.question.title})`);
    } else if (op.op === "remove_question") {
      lines.push(`- remove_question (${op.questionId})`);
    } else if (op.op === "set_meta") {
      const { op: _ignored, ...rest } = op;
      lines.push(`- set_meta: ${JSON.stringify(rest)}`);
    } else {
      lines.push(`- ${op.op}`);
    }
  }
  return lines.join("\n");
}
