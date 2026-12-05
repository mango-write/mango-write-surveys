import type {
  AiFillAttitudeBias,
  AiFillBatchConfig,
  AiFillQuotaEntry,
} from "../contracts/index.js";
import {
  evaluateSurveyPath,
  pruneSurveyAnswers,
  SURVEY_LIMITS,
  validateSurveyAnswers,
  type SurveyAnswers,
  type SurveyAnswerValue,
  type SurveyDefinition,
  type SurveyIssue,
  type SurveyOption,
  type SurveyQuestion,
} from "../core/index.js";
import type { SurveyModelPort } from "./model.js";

export interface SyntheticConstructSpec {
  id: string;
  label: string;
  questionIds: string[];
}

export interface SyntheticPersona {
  seq: number;
  demographics: Record<string, string>;
  demographicLabels: Record<string, string>;
  constructStances: Array<{
    id: string;
    label: string;
    z: number;
    stance: string;
  }>;
  styleName: string;
  styleDesc: string;
  nuance: string;
  populationHint: string;
}

export interface SyntheticFillResult {
  seq: number;
  persona: SyntheticPersona;
  thoughts: Record<string, string>;
  answers: SurveyAnswers;
  modelId?: string;
}

export interface RunSyntheticFillOptions {
  definition: SurveyDefinition;
  count: number;
  config: AiFillBatchConfig;
  model: SurveyModelPort;
  concurrency?: number;
  signal?: AbortSignal;
  onRespondent?: (result: SyntheticFillResult) => Promise<void> | void;
  onError?: (seq: number, err: unknown) => Promise<void> | void;
}

// ── 确定性伪随机（Mulberry32 + Box-Muller）───────────────────────────────────

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function nextGaussian(rng: () => number): number {
  let u = 0;
  let v = 0;
  while (u <= 1e-12) u = rng();
  while (v <= 1e-12) v = rng();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

function shuffleInPlace<T>(items: T[], rng: () => number): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = items[i]!;
    items[i] = items[j]!;
    items[j] = tmp;
  }
  return items;
}

/** 按权重做最大余数法分层抽样，保证 N 份样本精确命中配额比例。 */
export function allocateStratifiedOptions(
  options: readonly SurveyOption[],
  weights: Record<string, number> | null,
  count: number,
  rng: () => number,
): string[] {
  if (options.length === 0 || count <= 0) return [];
  const rawWeights = options.map((opt) => {
    if (!weights) return 1;
    const w = weights[opt.id];
    return typeof w === "number" && Number.isFinite(w) && w > 0 ? w : 0;
  });
  const totalWeight = rawWeights.reduce((sum, w) => sum + w, 0);
  const normalized =
    totalWeight > 0
      ? rawWeights.map((w) => (w / totalWeight) * count)
      : options.map(() => count / options.length);

  const floors = normalized.map((x) => Math.floor(x));
  let remainder = count - floors.reduce((sum, c) => sum + c, 0);
  const order = normalized
    .map((x, idx) => ({ idx, frac: x - floors[idx]! }))
    .sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < remainder; i += 1) {
    floors[order[i % order.length]!.idx]! += 1;
  }

  const out: string[] = [];
  for (let i = 0; i < options.length; i += 1) {
    const id = options[i]!.id;
    for (let k = 0; k < floors[i]!; k += 1) out.push(id);
  }
  return shuffleInPlace(out, rng);
}

// ── 构念发现与潜特质画像生成（Knob 1 鲜明行为锚定 + Knob 2 构念解耦）─────────

function isAttitudinalQuestion(q: SurveyQuestion): boolean {
  return (
    q.type === "scale" ||
    q.type === "rating" ||
    q.type === "nps" ||
    q.type === "matrix_single"
  );
}

export function discoverConstructs(definition: SurveyDefinition): SyntheticConstructSpec[] {
  const byId = new Map(definition.questions.map((q) => [q.id, q]));
  const designConstructs = definition.researchDesign?.constructs ?? [];
  const discovered: SyntheticConstructSpec[] = [];
  const covered = new Set<string>();

  for (const c of designConstructs) {
    const validIds = c.questionIds.filter((qid) => {
      const q = byId.get(qid);
      return Boolean(q && isAttitudinalQuestion(q));
    });
    if (validIds.length > 0) {
      discovered.push({ id: c.id, label: c.label, questionIds: validIds });
      for (const qid of validIds) covered.add(qid);
    }
  }

  // 未登记在 researchDesign 的量表/矩阵题按矩阵或页自动归组，兼容无研究设计的普通问卷。
  for (const page of definition.pages) {
    const scaleIds: string[] = [];
    for (const qid of page.questionIds) {
      if (covered.has(qid)) continue;
      const q = byId.get(qid);
      if (!q || !isAttitudinalQuestion(q)) continue;
      if (q.type === "matrix_single") {
        discovered.push({ id: q.id, label: q.title, questionIds: [q.id] });
        covered.add(q.id);
      } else {
        scaleIds.push(q.id);
      }
    }
    if (scaleIds.length > 0) {
      discovered.push({
        id: `page_${page.id}`,
        label: page.title || "量表评价维度",
        questionIds: scaleIds,
      });
      for (const qid of scaleIds) covered.add(qid);
    }
  }
  return discovered;
}

function stanceForLatent(z: number): string {
  if (z >= 1.15) {
    return "强烈认同/高频倾向（在多数正向条目上明确认可或经常发生，仅对门槛极高或措辞严苛的少数条目稍有保留）";
  }
  if (z >= 0.35) {
    return "偏积极/较常倾向（整体较认可或较常做到，但不同具体题项间会按难易程度自然拉开1~2分差异）";
  }
  if (z > -0.35) {
    return "居中分化/看情境倾向（整体态度中性，浅层或常见条目偏赞同、深度或高门槛条目偏保留，呈现明显起伏）";
  }
  if (z > -1.15) {
    return "偏保留/较少倾向（整体不太认同或很少发生，多数正向条目偏低分，仅少数低门槛条目偶尔符合）";
  }
  return "明确排斥/极低倾向（在多数正向条目上明确不同意或几乎从不发生，敢直接给低分，不刻意往中间值凑）";
}

const RESPONSE_STYLES: ReadonlyArray<{ name: string; desc: string; weight: number }> = [
  {
    name: "果断鲜明型",
    desc: "立场干脆，对明显符合或明显不符合的具体题项果断选最高档或最低档，但同组内也会按题项门槛拉开差异",
    weight: 0.30,
  },
  {
    name: "自然均衡型",
    desc: "据实作答，明显倾向会给偏高/偏低分，特别贴切或完全不符时也会给两端极值，不会整组刷同一个数字",
    weight: 0.50,
  },
  {
    name: "温和审慎型",
    desc: "表达偏克制，常用次高/中间/次低档，只有极其确定的条目才给两端极值，且会根据具体措辞有细微起伏",
    weight: 0.20,
  },
];

const NUANCES: readonly string[] = [
  "日常行为受当时时间与精力影响明显，浅层做法常见但深度投入有限",
  "对实用性强的做法接受度较高，对耗时或风险高的做法偏谨慎",
  "平时习惯有一定起伏，不同具体场景下的表现并不完全一致",
  "注重自身真实体验，容易对措辞极端或高门槛条目给出更保守的评价",
  "整体按部就班，但在关键环节有自己明确的偏好和底线",
  "遇到明确符合自身经历的细节会果断表态，拿不准的细节会按实际频率如实区分",
];

function sampleAttitudeZ(bias: AiFillAttitudeBias, rng: () => number): number {
  if (bias === "positive") return 0.45 + 0.95 * nextGaussian(rng);
  if (bias === "critical") return -0.45 + 0.95 * nextGaussian(rng);
  if (bias === "polarized") {
    const sign = rng() < 0.5 ? -1 : 1;
    return sign * 1.05 + 0.65 * nextGaussian(rng);
  }
  return 1.05 * nextGaussian(rng);
}

function pickStyle(rng: () => number): { name: string; desc: string } {
  const r = rng();
  let acc = 0;
  for (const style of RESPONSE_STYLES) {
    acc += style.weight;
    if (r <= acc) return { name: style.name, desc: style.desc };
  }
  return { name: RESPONSE_STYLES[1]!.name, desc: RESPONSE_STYLES[1]!.desc };
}

export function generateSyntheticPersonas(
  definition: SurveyDefinition,
  count: number,
  config: Pick<AiFillBatchConfig, "populationPrompt" | "quotas" | "attitudeBias" | "seed">,
): SyntheticPersona[] {
  const rng = createRng(config.seed);
  const constructs = discoverConstructs(definition);
  const quotaByQid = new Map<string, AiFillQuotaEntry>(
    (config.quotas ?? []).map((q) => [q.questionId, q]),
  );

  // 为用户指定配额的单选题/下拉题做精确分层分配；未指定但属于无条件可见的背景单选题也自动补均衡分布。
  const preSampledColumns = new Map<string, { values: string[]; labels: Map<string, string> }>();
  const constructQids = new Set(constructs.flatMap((c) => c.questionIds));

  for (const q of definition.questions) {
    if (q.type !== "single" && q.type !== "dropdown" && q.type !== "image_single") continue;
    if (q.options.length === 0) continue;
    const explicitQuota = quotaByQid.get(q.id);
    // 跳过注意力核验题（含「直接选择」「请选择」等核验语）或带前置显示条件的题，避免预采样覆盖条件/核验逻辑。
    const isAttnLike = /核验|质控|注意|直接选择|请选/.test(q.title);
    if (!explicitQuota && (q.showIf || constructQids.has(q.id) || isAttnLike)) continue;
    // 无显式配额时仅对前 6 道背景单选题做均衡采样，避免把业务态度单选写死。
    if (!explicitQuota && preSampledColumns.size >= 6) continue;

    const allocated = allocateStratifiedOptions(
      q.options,
      explicitQuota ? explicitQuota.distribution : null,
      count,
      rng,
    );
    preSampledColumns.set(q.id, {
      values: allocated,
      labels: new Map(q.options.map((o) => [o.id, o.label])),
    });
  }

  const populationHint =
    config.populationPrompt?.trim() ||
    definition.researchDesign?.population?.trim() ||
    `符合问卷《${definition.title}》目标场景的多样化真实受访者`;

  const personas: SyntheticPersona[] = [];
  for (let i = 0; i < count; i += 1) {
    const demographics: Record<string, string> = {};
    const demographicLabels: Record<string, string> = {};
    for (const [qid, col] of preSampledColumns.entries()) {
      const optId = col.values[i]!;
      demographics[qid] = optId;
      demographicLabels[qid] = col.labels.get(optId) ?? optId;
    }

    // 构念级潜特质解耦：20% 共性基调 + 80% 构念独立方差，控制跨构念相关在健康区间（防 Harman 飙高）。
    const commonZ = sampleAttitudeZ(config.attitudeBias, rng);
    const constructStances = constructs.map((c) => {
      const indepZ = sampleAttitudeZ(config.attitudeBias, rng);
      const z = Number((Math.sqrt(0.20) * commonZ + Math.sqrt(0.80) * indepZ).toFixed(2));
      return { id: c.id, label: c.label, z, stance: stanceForLatent(z) };
    });

    const style = pickStyle(rng);
    const nuance = NUANCES[Math.floor(rng() * NUANCES.length)]!;

    personas.push({
      seq: i + 1,
      demographics,
      demographicLabels,
      constructStances,
      styleName: style.name,
      styleDesc: style.desc,
      nuance,
      populationHint,
    });
  }
  return personas;
}

// ── 题干格式化（兼容全部 18 种题型，自动剥离反向题提示标签）──────────────────

function stripReverseHint(text: string): string {
  return text.replace(/[（(]\s*反向题?\s*[）)]/g, "").trim();
}

function formatQuestionSpec(q: SurveyQuestion): string {
  const reqTag = q.required ? "必答" : "选答";
  const title = stripReverseHint(q.title);
  switch (q.type) {
    case "statement":
      return `[说明块 ${q.id}] ${title ? `${title}：` : ""}${q.body}`;
    case "single":
    case "image_single":
    case "dropdown": {
      const opts = q.options.map((o) => `${o.id}=${o.label}`).join(" | ");
      return `- ${q.id}（单选,${reqTag}，填选项id字符串）: ${title}\n  选项: ${opts}`;
    }
    case "multiple":
    case "image_multiple": {
      const opts = q.options
        .map((o) => `${o.id}=${o.label}${o.exclusive ? "[互斥]" : ""}`)
        .join(" | ");
      const bounds = [
        q.minChoices !== undefined ? `最少${q.minChoices}项` : "",
        q.maxChoices !== undefined ? `最多${q.maxChoices}项` : "",
      ]
        .filter(Boolean)
        .join("，");
      return `- ${q.id}（多选,${reqTag}${bounds ? `,${bounds}` : ""}，填选项id数组，互斥项不可与他项同选）: ${title}\n  选项: ${opts}`;
    }
    case "scale": {
      const anchors = [
        q.minLabel ? `${q.min}=${q.minLabel}` : "",
        q.maxLabel ? `${q.max}=${q.maxLabel}` : "",
      ]
        .filter(Boolean)
        .join(" ~ ");
      return `- ${q.id}（量表,${reqTag}，填 ${q.min}~${q.max} 整数${anchors ? `，${anchors}` : ""}）: ${title}`;
    }
    case "rating":
      return `- ${q.id}（星级评分,${reqTag}，填 1~${q.max} 整数）: ${title}`;
    case "nps": {
      const anchors = [
        q.minLabel ? `0=${q.minLabel}` : "0=完全不可能",
        q.maxLabel ? `10=${q.maxLabel}` : "10=极有可能",
      ].join(" ~ ");
      return `- ${q.id}（NPS推荐度,${reqTag}，填 0~10 整数，${anchors}）: ${title}`;
    }
    case "number": {
      const bounds = [
        q.min !== undefined ? `>=${q.min}` : "",
        q.max !== undefined ? `<=${q.max}` : "",
      ]
        .filter(Boolean)
        .join(" 且 ");
      return `- ${q.id}（数字,${reqTag}，填有限数字${bounds ? `，${bounds}` : ""}）: ${title}`;
    }
    case "date": {
      const bounds = [q.min ? `>=${q.min}` : "", q.max ? `<=${q.max}` : ""]
        .filter(Boolean)
        .join(" 且 ");
      return `- ${q.id}（日期,${reqTag}，填 YYYY-MM-DD${bounds ? `，${bounds}` : ""}）: ${title}`;
    }
    case "time":
      return `- ${q.id}（时间,${reqTag}，填 24小时制 HH:mm）: ${title}`;
    case "text":
      return `- ${q.id}（文本,${reqTag}，填简洁自然的第一人称文字，不超过 ${Math.min(q.maxLength ?? SURVEY_LIMITS.maxTextLength, 120)} 字）: ${title}`;
    case "ranking": {
      const opts = q.options.map((o) => `${o.id}=${o.label}`).join(" | ");
      return `- ${q.id}（排序,${reqTag}，填全部选项id按偏好从高到低排列的完整数组）: ${title}\n  选项: ${opts}`;
    }
    case "matrix_single": {
      const cols = q.columns.map((c) => `${c.id}=${c.label}`).join(" | ");
      const rows = q.rows.map((r) => `    * ${r.id}: ${stripReverseHint(r.label)}`).join("\n");
      return `- ${q.id}（矩阵单选,${reqTag}，填 {行id: 列id} 对象）: ${title}\n  列选项: ${cols}\n  各行:\n${rows}`;
    }
    case "matrix_multiple": {
      const cols = q.columns.map((c) => `${c.id}=${c.label}`).join(" | ");
      const rows = q.rows.map((r) => `    * ${r.id}: ${stripReverseHint(r.label)}`).join("\n");
      return `- ${q.id}（矩阵多选,${reqTag}，填 {行id: [列id,...]} 对象）: ${title}\n  列选项: ${cols}\n  各行:\n${rows}`;
    }
    case "matrix_text": {
      const rows = q.rows.map((r) => `    * ${r.id}: ${stripReverseHint(r.label)}`).join("\n");
      return `- ${q.id}（矩阵填空,${reqTag}，填 {行id: "简短文字"} 对象）: ${title}\n  各行:\n${rows}`;
    }
    case "multi_text": {
      const items = q.items.map((it) => `    * ${it.id}: ${stripReverseHint(it.label)}`).join("\n");
      return `- ${q.id}（多项填空,${reqTag}，填 {项id: "简短文字"} 对象）: ${title}\n  各项:\n${items}`;
    }
  }
}

function buildSystemPrompt(
  definition: SurveyDefinition,
  questions: readonly SurveyQuestion[],
  constructs: readonly SyntheticConstructSpec[],
): string {
  const qLines = questions.map(formatQuestionSpec).join("\n");
  const thoughtKeys =
    constructs.length > 0
      ? constructs.map((c) => `"${c.id}": "20~40字第一人称内心独白"`).join(", ")
      : `"overall": "20~40字第一人称内心独白"`;

  return [
    `你正在扮演一名真实受访者填写匿名问卷《${definition.title}》。`,
    definition.description ? `问卷说明：${definition.description}` : "",
    "请严格遵守以下真实人类作答规律：",
    "1. 完全代入给定的人物背景、各维度独立倾向与作答风格，绝不机械迎合或全堆中间值。",
    "2. 不同维度的倾向彼此独立；同一维度内的不同题项存在行为门槛或情境差异，真实受访者通常不会把一组题全打完全相同的分值，请结合每道题具体措辞给出自然起伏（相邻题允许有 1~2 分合理差异）。",
    "3. 仔细阅读每道题的正向或反向语义，按字面意思如实评分；如遇注意力核验题，按题干指示作答。",
    "4. 必须严格使用题目指定的选项 id / 列 id / 行 id / 数值范围，不要编造不存在的 id。只输出合法 JSON，不要输出 markdown 代码块或额外解释。",
    "",
    "【待填题目清单】",
    qLines,
    "",
    "【输出 JSON 格式】",
    `{ "thoughts": { ${thoughtKeys} }, "answers": { "<questionId>": <合法答案值> } }`,
    "要求：先写 thoughts（简短自然的第一人称内心独白），再写 answers，覆盖清单内全部必答题（说明块不要放入 answers）。",
  ]
    .filter(Boolean)
    .join("\n");
}

function buildPersonaUserPrompt(
  persona: SyntheticPersona,
  definition: SurveyDefinition,
  lockedAnswers: SurveyAnswers,
  priorAnswers: SurveyAnswers,
): string {
  const byId = new Map(definition.questions.map((q) => [q.id, q]));
  const demoLines = Object.entries(persona.demographicLabels).map(([qid, label]) => {
    const q = byId.get(qid);
    const title = q ? stripReverseHint(q.title) : qid;
    return `- ${title}（${qid}，固定答案 id="${persona.demographics[qid]}"）：${label}`;
  });
  const stanceLines = persona.constructStances.map(
    (s) => `- ${s.label}（${s.id}）：${s.stance}`,
  );
  const lockedKeys = Object.keys(lockedAnswers);
  const priorKeys = Object.keys(priorAnswers);

  return [
    `目标受访人群：${persona.populationHint}`,
    demoLines.length > 0 ? `受访者给定背景（以下题目请严格保持所给答案 id）：\n${demoLines.join("\n")}` : "",
    stanceLines.length > 0 ? `各维度个人倾向（独立评估，勿混为一谈）：\n${stanceLines.join("\n")}` : "",
    `个人生活/行为细节：${persona.nuance}`,
    `填表作答风格：${persona.styleName}（${persona.styleDesc}）`,
    lockedKeys.length > 0 ? `已确定背景题答案 JSON：${JSON.stringify(lockedAnswers)}` : "",
    priorKeys.length > 0 ? `前页已作答记录（保持前后逻辑一致）：${JSON.stringify(priorAnswers)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

// ── 响应解析与容错归一化（防止模型填选项文案或列序号导致误判）─────────────────

export function extractJsonObject(raw: string): Record<string, unknown> | null {
  let s = raw.trim();
  if (s.startsWith("```")) {
    s = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  }
  try {
    const parsed = JSON.parse(s);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // 退回截取最外层花括号
  }
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(s.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function matchOptionId(options: readonly { id: string; label: string }[], raw: unknown): string | null {
  if (typeof raw === "number" && Number.isInteger(raw)) {
    const asStr = String(raw);
    if (options.some((o) => o.id === asStr)) return asStr;
    if (raw >= 1 && raw <= options.length) return options[raw - 1]!.id;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const byId = options.find((o) => o.id === trimmed);
  if (byId) return byId.id;
  const byLabel = options.find((o) => o.label === trimmed);
  if (byLabel) return byLabel.id;
  const numeric = Number(trimmed);
  if (trimmed !== "" && Number.isInteger(numeric) && numeric >= 1 && numeric <= options.length) {
    return options[numeric - 1]!.id;
  }
  return null;
}

function coerceQuestionValue(q: SurveyQuestion, raw: unknown): SurveyAnswerValue | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  switch (q.type) {
    case "statement":
      return undefined;
    case "single":
    case "image_single":
    case "dropdown":
      return matchOptionId(q.options, raw) ?? undefined;
    case "multiple":
    case "image_multiple": {
      const arr = Array.isArray(raw) ? raw : [raw];
      const seen = new Set<string>();
      const picked: string[] = [];
      for (const item of arr) {
        const id = matchOptionId(q.options, item);
        if (id && !seen.has(id)) {
          seen.add(id);
          picked.push(id);
        }
      }
      if (picked.length === 0) return undefined;
      const exclusive = picked.find((id) => q.options.some((o) => o.id === id && o.exclusive));
      if (exclusive) return [exclusive];
      if (q.maxChoices !== undefined && picked.length > q.maxChoices) {
        return picked.slice(0, q.maxChoices);
      }
      return picked;
    }
    case "scale": {
      const num = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(num)) return undefined;
      return Math.min(q.max, Math.max(q.min, Math.round(num)));
    }
    case "rating": {
      const num = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(num)) return undefined;
      return Math.min(q.max, Math.max(1, Math.round(num)));
    }
    case "nps": {
      const num = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(num)) return undefined;
      return Math.min(10, Math.max(0, Math.round(num)));
    }
    case "number": {
      const num = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(num)) return undefined;
      let clamped = num;
      if (q.min !== undefined) clamped = Math.max(q.min, clamped);
      if (q.max !== undefined) clamped = Math.min(q.max, clamped);
      return clamped;
    }
    case "date": {
      if (typeof raw !== "string") return undefined;
      const m = raw.trim().match(/\d{4}-\d{2}-\d{2}/);
      return m ? m[0] : undefined;
    }
    case "time": {
      if (typeof raw !== "string") return undefined;
      const m = raw.trim().match(/([01]\d|2[0-3]):[0-5]\d/);
      return m ? m[0] : undefined;
    }
    case "text": {
      const str = String(raw).trim();
      if (!str) return undefined;
      const max = q.maxLength ?? SURVEY_LIMITS.maxTextLength;
      return str.slice(0, max);
    }
    case "ranking": {
      const arr = Array.isArray(raw) ? raw : [];
      const seen = new Set<string>();
      const ordered: string[] = [];
      for (const item of arr) {
        const id = matchOptionId(q.options, item);
        if (id && !seen.has(id)) {
          seen.add(id);
          ordered.push(id);
        }
      }
      for (const opt of q.options) {
        if (!seen.has(opt.id)) ordered.push(opt.id);
      }
      return ordered.length === q.options.length ? ordered : undefined;
    }
    case "matrix_single": {
      if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
      const rec = raw as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const row of q.rows) {
        if (!Object.hasOwn(rec, row.id)) continue;
        const colId = matchOptionId(q.columns, rec[row.id]);
        if (colId) out[row.id] = colId;
      }
      return Object.keys(out).length > 0 ? out : undefined;
    }
    case "matrix_multiple": {
      if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
      const rec = raw as Record<string, unknown>;
      const out: Record<string, string[]> = {};
      for (const row of q.rows) {
        if (!Object.hasOwn(rec, row.id)) continue;
        const cell = rec[row.id];
        const arr = Array.isArray(cell) ? cell : [cell];
        const seen = new Set<string>();
        const cols: string[] = [];
        for (const item of arr) {
          const colId = matchOptionId(q.columns, item);
          if (colId && !seen.has(colId)) {
            seen.add(colId);
            cols.push(colId);
          }
        }
        if (cols.length > 0) out[row.id] = cols;
      }
      return Object.keys(out).length > 0 ? out : undefined;
    }
    case "matrix_text": {
      if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
      const rec = raw as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const row of q.rows) {
        if (!Object.hasOwn(rec, row.id)) continue;
        const text = String(rec[row.id] ?? "").trim().slice(0, SURVEY_LIMITS.maxTextLength);
        if (text) out[row.id] = text;
      }
      return Object.keys(out).length > 0 ? out : undefined;
    }
    case "multi_text": {
      if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
      const rec = raw as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const item of q.items) {
        if (!Object.hasOwn(rec, item.id)) continue;
        const text = String(rec[item.id] ?? "").trim().slice(0, SURVEY_LIMITS.maxTextLength);
        if (text) out[item.id] = text;
      }
      return Object.keys(out).length > 0 ? out : undefined;
    }
  }
}

function mergeCoercedAnswers(
  questions: readonly SurveyQuestion[],
  rawRecord: Record<string, unknown>,
  target: SurveyAnswers,
): void {
  const byId = new Map(questions.map((q) => [q.id, q]));
  for (const q of questions) {
    if (q.type === "statement") continue;
    let rawVal: unknown = Object.hasOwn(rawRecord, q.id) ? rawRecord[q.id] : undefined;
    // 兼容模型把矩阵题扁平写成 "q_id.row_id": val 的习惯。
    if (
      rawVal === undefined &&
      (q.type === "matrix_single" || q.type === "matrix_multiple" || q.type === "matrix_text")
    ) {
      const flat: Record<string, unknown> = {};
      for (const row of q.rows) {
        const flatKey = `${q.id}.${row.id}`;
        if (Object.hasOwn(rawRecord, flatKey)) flat[row.id] = rawRecord[flatKey];
      }
      if (Object.keys(flat).length > 0) rawVal = flat;
    }
    if (rawVal === undefined && q.type === "multi_text") {
      const flat: Record<string, unknown> = {};
      for (const item of q.items) {
        const flatKey = `${q.id}.${item.id}`;
        if (Object.hasOwn(rawRecord, flatKey)) flat[item.id] = rawRecord[flatKey];
      }
      if (Object.keys(flat).length > 0) rawVal = flat;
    }
    const coerced = coerceQuestionValue(byId.get(q.id)!, rawVal);
    if (coerced !== undefined) target[q.id] = coerced;
  }
}

function hasConditionalFlow(definition: SurveyDefinition): boolean {
  return (
    definition.questions.some((q) => Boolean(q.showIf)) ||
    definition.pages.some((p) => Boolean(p.jump))
  );
}

// ── 单受访者填答执行（自动分页或单次 + 1 次定向纠错重试）─────────────────────

async function fillSingleRespondent(
  definition: SurveyDefinition,
  constructs: readonly SyntheticConstructSpec[],
  persona: SyntheticPersona,
  model: SurveyModelPort,
  signal?: AbortSignal,
): Promise<SyntheticFillResult> {
  const byId = new Map(definition.questions.map((q) => [q.id, q]));
  const answers: SurveyAnswers = {};
  const thoughts: Record<string, string> = {};
  let lastModelId: string | undefined;

  // 先锁定预采样的背景配额题答案
  const lockedAnswers: SurveyAnswers = {};
  for (const [qid, optId] of Object.entries(persona.demographics)) {
    lockedAnswers[qid] = optId;
    answers[qid] = optId;
  }

  const conditional = hasConditionalFlow(definition);
  const pageGroups: SurveyQuestion[][] = [];

  if (!conditional) {
    const visibleIds = evaluateSurveyPath(definition, answers).questionIds;
    const qs = visibleIds
      .map((id) => byId.get(id))
      .filter((q): q is SurveyQuestion => Boolean(q && q.type !== "statement" && !Object.hasOwn(lockedAnswers, q.id)));
    if (qs.length > 0) pageGroups.push(qs);
  } else {
    // 动态分页：逐页按已填答案重算路径，避免对隐藏题/跳过页发请求。
    let cursor = 0;
    const visitedPages = new Set<string>();
    while (cursor < definition.pages.length) {
      const page = definition.pages[cursor]!;
      if (visitedPages.has(page.id)) break;
      visitedPages.add(page.id);

      const pathNow = evaluateSurveyPath(definition, answers);
      const visibleOnPage = page.questionIds
        .filter((id) => pathNow.questionIds.includes(id))
        .map((id) => byId.get(id))
        .filter((q): q is SurveyQuestion => Boolean(q && q.type !== "statement" && !Object.hasOwn(lockedAnswers, q.id)));

      if (visibleOnPage.length > 0) {
        const relevantConstructs = constructs.filter((c) =>
          c.questionIds.some((qid) => visibleOnPage.some((q) => q.id === qid)),
        );
        const system = buildSystemPrompt(definition, visibleOnPage, relevantConstructs);
        const user = buildPersonaUserPrompt(persona, definition, lockedAnswers, answers);
        const res = await model.complete({ system, user, temperature: 0.75, maxTokens: 1400, signal });
        if (res.modelId) lastModelId = res.modelId;
        const parsed = extractJsonObject(res.text);
        if (parsed) {
          if (parsed.thoughts && typeof parsed.thoughts === "object" && !Array.isArray(parsed.thoughts)) {
            for (const [k, v] of Object.entries(parsed.thoughts as Record<string, unknown>)) {
              if (typeof v === "string" && v.trim()) thoughts[k] = v.trim();
            }
          }
          const rawAns =
            parsed.answers && typeof parsed.answers === "object" && !Array.isArray(parsed.answers)
              ? (parsed.answers as Record<string, unknown>)
              : parsed;
          mergeCoercedAnswers(visibleOnPage, rawAns, answers);
        }
      }

      // 用更新后的答案决定下一页（处理 jump 跳转）
      const updatedPath = evaluateSurveyPath(definition, answers);
      const idxInPath = updatedPath.pageIds.indexOf(page.id);
      if (idxInPath === -1 || idxInPath + 1 >= updatedPath.pageIds.length) break;
      const nextPageId = updatedPath.pageIds[idxInPath + 1]!;
      cursor = definition.pages.findIndex((p) => p.id === nextPageId);
      if (cursor === -1) break;
    }
  }

  for (const group of pageGroups) {
    const system = buildSystemPrompt(definition, group, constructs);
    const user = buildPersonaUserPrompt(persona, definition, lockedAnswers, {});
    const res = await model.complete({ system, user, temperature: 0.75, maxTokens: 1600, signal });
    if (res.modelId) lastModelId = res.modelId;
    const parsed = extractJsonObject(res.text);
    if (!parsed) throw new Error("ai_fill_invalid_json");
    if (parsed.thoughts && typeof parsed.thoughts === "object" && !Array.isArray(parsed.thoughts)) {
      for (const [k, v] of Object.entries(parsed.thoughts as Record<string, unknown>)) {
        if (typeof v === "string" && v.trim()) thoughts[k] = v.trim();
      }
    }
    const rawAns =
      parsed.answers && typeof parsed.answers === "object" && !Array.isArray(parsed.answers)
        ? (parsed.answers as Record<string, unknown>)
        : parsed;
    mergeCoercedAnswers(group, rawAns, answers);
  }

  // 先裁掉路径外答案并做全量校验；若存在缺漏或域外值，执行 1 次定向修复重试。
  let finalAnswers = pruneSurveyAnswers(definition, answers);
  let issues = validateSurveyAnswers(definition, finalAnswers);
  if (issues.length > 0) {
    finalAnswers = await repairInvalidAnswers(
      definition,
      persona,
      finalAnswers,
      issues,
      model,
      signal,
    );
    issues = validateSurveyAnswers(definition, finalAnswers);
  }
  if (issues.length > 0) {
    throw new Error(`ai_fill_validation_failed: ${issues.slice(0, 3).map((i) => `${i.path}:${i.code}`).join(", ")}`);
  }

  return {
    seq: persona.seq,
    persona,
    thoughts,
    answers: finalAnswers,
    ...(lastModelId ? { modelId: lastModelId } : {}),
  };
}

async function repairInvalidAnswers(
  definition: SurveyDefinition,
  persona: SyntheticPersona,
  currentAnswers: SurveyAnswers,
  issues: readonly SurveyIssue[],
  model: SurveyModelPort,
  signal?: AbortSignal,
): Promise<SurveyAnswers> {
  const byId = new Map(definition.questions.map((q) => [q.id, q]));
  const brokenQids = [...new Set(issues.map((i) => i.path.split(".")[0]!).filter((id) => byId.has(id)))];
  const brokenQuestions = brokenQids
    .map((id) => byId.get(id)!)
    .filter((q) => q.type !== "statement");
  if (brokenQuestions.length === 0) return currentAnswers;

  const issueLines = issues.slice(0, 12).map((i) => `- ${i.path}: ${i.message}`).join("\n");
  const specLines = brokenQuestions.map(formatQuestionSpec).join("\n");
  const system = [
    "你是问卷作答纠错助手。以下是某受访者作答中未通过校验的题目，请仅补全或修正这些题目，严格遵循选项 id 与数值范围。",
    "只输出合法 JSON 对象：{\"answers\": { \"<questionId>\": <修正后的值> }}，不要输出任何额外文字。",
    "",
    "【待修正题目规格】",
    specLines,
  ].join("\n");
  const user = [
    `受访者倾向：${persona.constructStances.map((s) => `${s.label}=${s.stance}`).join("；") || persona.populationHint}`,
    `作答风格：${persona.styleName}`,
    `校验错误：\n${issueLines}`,
    `已有答案参考：${JSON.stringify(currentAnswers)}`,
  ].join("\n\n");

  const res = await model.complete({ system, user, temperature: 0.4, maxTokens: 1000, signal });
  const parsed = extractJsonObject(res.text);
  if (!parsed) return currentAnswers;
  const rawAns =
    parsed.answers && typeof parsed.answers === "object" && !Array.isArray(parsed.answers)
      ? (parsed.answers as Record<string, unknown>)
      : parsed;
  const merged: SurveyAnswers = { ...currentAnswers };
  mergeCoercedAnswers(brokenQuestions, rawAns, merged);
  return pruneSurveyAnswers(definition, merged);
}

// ── 批量并发执行（严格一人一请求，带取消与进度回调）────────────────────────────

export async function runSyntheticFillBatch(
  options: RunSyntheticFillOptions,
): Promise<{ completed: number; failed: number }> {
  const { definition, count, config, model, signal, onRespondent, onError } = options;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 6, 12));
  const constructs = discoverConstructs(definition);
  const personas = generateSyntheticPersonas(definition, count, config);

  let nextIdx = 0;
  let completed = 0;
  let failed = 0;

  async function worker(): Promise<void> {
    while (true) {
      if (signal?.aborted) return;
      const idx = nextIdx;
      if (idx >= personas.length) return;
      nextIdx += 1;
      const persona = personas[idx]!;
      try {
        const result = await fillSingleRespondent(definition, constructs, persona, model, signal);
        if (signal?.aborted) return;
        completed += 1;
        await onRespondent?.(result);
      } catch (err) {
        if (signal?.aborted) return;
        failed += 1;
        await onError?.(persona.seq, err);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, personas.length) }, () => worker()));
  return { completed, failed };
}
