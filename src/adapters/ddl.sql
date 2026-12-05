-- 独立站 PostgreSQL 初始化 DDL（issue #223 §8）：仅问卷 5 张表，物理列与主仓
-- paper schema 对齐（packages/db/prisma/schema.prisma），便于两站数据互迁。
-- 幂等：全部 CREATE ... IF NOT EXISTS，可重复执行；要求 PG 13+（内置 gen_random_uuid）。
-- 无外键（与主仓 relationMode="prisma" 风格一致），引用完整性由应用层维护。

CREATE TABLE IF NOT EXISTS surveys (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             text NOT NULL,
  team_id             uuid,
  title               text NOT NULL,
  draft_json          jsonb NOT NULL,
  draft_version       integer NOT NULL DEFAULT 1,
  status              text NOT NULL DEFAULT 'draft',
  slug                text NOT NULL,
  current_revision_id uuid,
  response_limit      integer NOT NULL DEFAULT 5000,
  completed_count     integer NOT NULL DEFAULT 0,
  created_at          timestamptz(6) NOT NULL DEFAULT now(),
  updated_at          timestamptz(6) NOT NULL DEFAULT now(),
  deleted_at          timestamptz(6)
);

CREATE UNIQUE INDEX IF NOT EXISTS surveys_slug_key
  ON surveys (slug);
CREATE INDEX IF NOT EXISTS surveys_user_id_team_id_deleted_at_updated_at_idx
  ON surveys (user_id, team_id, deleted_at, updated_at);
CREATE INDEX IF NOT EXISTS surveys_team_id_deleted_at_updated_at_idx
  ON surveys (team_id, deleted_at, updated_at);

CREATE TABLE IF NOT EXISTS survey_reviews (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             text NOT NULL,
  team_id             uuid,
  survey_id           uuid NOT NULL,
  operation_id        text NOT NULL,
  base_draft_version  integer NOT NULL,
  summary             text NOT NULL,
  findings_json       jsonb NOT NULL,
  created_at          timestamptz(6) NOT NULL DEFAULT now(),
  updated_at          timestamptz(6) NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS survey_reviews_survey_id_key
  ON survey_reviews (survey_id);
CREATE INDEX IF NOT EXISTS survey_reviews_user_id_team_id_idx
  ON survey_reviews (user_id, team_id);

CREATE TABLE IF NOT EXISTS survey_revisions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         text NOT NULL,
  team_id         uuid,
  survey_id       uuid NOT NULL,
  revision        integer NOT NULL,
  definition_json jsonb NOT NULL,
  content_hash    text NOT NULL,
  created_at      timestamptz(6) NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS survey_revisions_survey_id_revision_key
  ON survey_revisions (survey_id, revision);
CREATE INDEX IF NOT EXISTS survey_revisions_user_id_team_id_idx
  ON survey_revisions (user_id, team_id);

CREATE TABLE IF NOT EXISTS survey_responses (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            text NOT NULL,
  team_id            uuid,
  survey_id          uuid NOT NULL,
  revision_id        uuid NOT NULL,
  token_hash         text NOT NULL,
  answers_json       jsonb NOT NULL DEFAULT '{}',
  answers_hash       text,
  finished           boolean NOT NULL DEFAULT false,
  started_at         timestamptz(6) NOT NULL DEFAULT now(),
  completed_at       timestamptz(6),
  expires_at         timestamptz(6) NOT NULL,
  consent_accepted_at timestamptz(6) NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS survey_responses_token_hash_key
  ON survey_responses (token_hash);
CREATE INDEX IF NOT EXISTS survey_responses_survey_id_revision_id_finished_started_at_idx
  ON survey_responses (survey_id, revision_id, finished, started_at);
CREATE INDEX IF NOT EXISTS survey_responses_user_id_team_id_idx
  ON survey_responses (user_id, team_id);
CREATE INDEX IF NOT EXISTS survey_responses_finished_expires_at_idx
  ON survey_responses (finished, expires_at);

CREATE TABLE IF NOT EXISTS survey_pretests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  draft_version integer NOT NULL,
  definition_json jsonb NOT NULL,
  content_fingerprint text NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  expires_at timestamptz(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS survey_pretests_survey_created_idx
  ON survey_pretests (survey_id, created_at);

CREATE TABLE IF NOT EXISTS survey_pretest_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pretest_id uuid NOT NULL,
  survey_id uuid NOT NULL,
  submission_hash text NOT NULL,
  input_hash text NOT NULL,
  answers_json jsonb,
  feedback_json jsonb NOT NULL,
  completed_at timestamptz(6) NOT NULL,
  answer_expires_at timestamptz(6) NOT NULL,
  UNIQUE (pretest_id, submission_hash)
);
CREATE INDEX IF NOT EXISTS survey_pretest_submissions_survey_completed_idx
  ON survey_pretest_submissions (survey_id, completed_at);
CREATE INDEX IF NOT EXISTS survey_pretest_submissions_answer_expires_idx
  ON survey_pretest_submissions (answer_expires_at);

CREATE TABLE IF NOT EXISTS survey_files (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id   uuid NOT NULL,
  user_id     text NOT NULL,
  file_sha256 text NOT NULL,
  name        text NOT NULL,
  created_at  timestamptz(6) NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS survey_files_survey_idx
  ON survey_files (survey_id);
CREATE INDEX IF NOT EXISTS survey_files_sha_idx
  ON survey_files (file_sha256);

CREATE TABLE IF NOT EXISTS survey_research_datasets (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id                  uuid NOT NULL,
  revision_id                uuid NOT NULL,
  name                       text NOT NULL,
  source_json                jsonb NOT NULL,
  source_sha256              text NOT NULL,
  parser_version             text NOT NULL,
  row_count                  integer NOT NULL,
  duplicate_row_count        integer NOT NULL DEFAULT 0,
  mapping_json               jsonb NOT NULL,
  columns_json               jsonb NOT NULL,
  normalized_rows_json       jsonb NOT NULL,
  normalized_row_hashes_json jsonb NOT NULL,
  rows_hash                  text NOT NULL,
  input_hash                 text NOT NULL,
  created_at                 timestamptz(6) NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS survey_research_datasets_input_key
  ON survey_research_datasets (survey_id, revision_id, input_hash);
CREATE INDEX IF NOT EXISTS survey_research_datasets_survey_created_idx
  ON survey_research_datasets (survey_id, created_at);

-- 已初始化过的库补列（CREATE TABLE IF NOT EXISTS 不会改已存在的表）。
ALTER TABLE survey_research_datasets
  ADD COLUMN IF NOT EXISTS duplicate_row_count integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS survey_research_runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id      uuid NOT NULL,
  revision_id    uuid NOT NULL,
  dataset_id     uuid NOT NULL,
  source_kind    text NOT NULL,
  source_sha256  text NOT NULL,
  recipe_json    jsonb NOT NULL,
  engine_version text NOT NULL,
  input_hash     text NOT NULL,
  result_hash    text NOT NULL,
  result_json    jsonb NOT NULL,
  created_at     timestamptz(6) NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS survey_research_runs_input_key
  ON survey_research_runs (survey_id, input_hash);
CREATE INDEX IF NOT EXISTS survey_research_runs_survey_created_idx
  ON survey_research_runs (survey_id, created_at);

CREATE TABLE IF NOT EXISTS survey_synthetic_batches (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             text NOT NULL,
  team_id             uuid,
  survey_id           uuid NOT NULL,
  revision_id         uuid NOT NULL,
  name                text NOT NULL,
  status              text NOT NULL DEFAULT 'running',
  target_count        integer NOT NULL,
  completed_count     integer NOT NULL DEFAULT 0,
  failed_count        integer NOT NULL DEFAULT 0,
  config_json         jsonb NOT NULL DEFAULT '{}',
  error_message       text,
  research_dataset_id uuid,
  created_at          timestamptz(6) NOT NULL DEFAULT now(),
  updated_at          timestamptz(6) NOT NULL DEFAULT now(),
  completed_at        timestamptz(6)
);
CREATE INDEX IF NOT EXISTS survey_synthetic_batches_survey_created_idx
  ON survey_synthetic_batches (survey_id, created_at);
CREATE INDEX IF NOT EXISTS survey_synthetic_batches_user_team_idx
  ON survey_synthetic_batches (user_id, team_id);

CREATE TABLE IF NOT EXISTS survey_synthetic_responses (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      text NOT NULL,
  team_id      uuid,
  batch_id     uuid NOT NULL,
  survey_id    uuid NOT NULL,
  revision_id  uuid NOT NULL,
  seq          integer NOT NULL,
  persona_json jsonb NOT NULL DEFAULT '{}',
  answers_json jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS survey_synthetic_responses_batch_seq_key
  ON survey_synthetic_responses (batch_id, seq);
CREATE INDEX IF NOT EXISTS survey_synthetic_responses_survey_batch_idx
  ON survey_synthetic_responses (survey_id, batch_id);
CREATE INDEX IF NOT EXISTS survey_synthetic_responses_user_team_idx
  ON survey_synthetic_responses (user_id, team_id);
