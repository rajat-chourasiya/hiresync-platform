-- Phase 5: AI Assessment Architecture & RoundQuestion Bank

CREATE TABLE "assessments" (
  "id"                       TEXT NOT NULL PRIMARY KEY,
  "orgId"                    TEXT NOT NULL,
  "jobId"                    TEXT NOT NULL,
  "roundTemplateId"          TEXT NOT NULL,
  "title"                    TEXT NOT NULL,
  "overallPassPercent"       INTEGER NOT NULL DEFAULT 60,
  "randomizeQuestions"       BOOLEAN NOT NULL DEFAULT false,
  "randomizeOptions"         BOOLEAN NOT NULL DEFAULT false,
  "showResultToCandidate"    BOOLEAN NOT NULL DEFAULT false,
  "sectionStartGraceSeconds" INTEGER NOT NULL DEFAULT 600,
  "createdAt"                TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"                TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "assessments_roundTemplateId_key" ON "assessments"("roundTemplateId");
CREATE INDEX "assessments_orgId_idx" ON "assessments"("orgId");
CREATE INDEX "assessments_jobId_idx" ON "assessments"("jobId");
ALTER TABLE "assessments"
  ADD CONSTRAINT "assessments_roundTemplateId_fkey"
  FOREIGN KEY ("roundTemplateId") REFERENCES "round_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "assessment_sections" (
  "id"                 TEXT NOT NULL PRIMARY KEY,
  "orgId"              TEXT NOT NULL,
  "assessmentId"       TEXT NOT NULL,
  "sequence"           INTEGER NOT NULL,
  "name"               TEXT NOT NULL,
  "sectionType"        TEXT NOT NULL,
  "category"           TEXT,
  "difficulty"         TEXT,
  "durationSeconds"    INTEGER NOT NULL,
  "questionCount"      INTEGER NOT NULL,
  "marksPerQuestion"   DECIMAL(6, 2) NOT NULL,
  "negativeMarks"      DECIMAL(6, 2) NOT NULL DEFAULT 0,
  "unansweredMarks"    DECIMAL(6, 2) NOT NULL DEFAULT 0,
  "allowNegativeScore" BOOLEAN NOT NULL DEFAULT false,
  "passPercent"        INTEGER,
  "allowedLanguages"   TEXT[] NOT NULL DEFAULT '{}',
  "codingScoring"      TEXT NOT NULL DEFAULT 'partial'
);

CREATE UNIQUE INDEX "assessment_sections_assessmentId_sequence_key" ON "assessment_sections"("assessmentId", "sequence");
CREATE INDEX "assessment_sections_orgId_idx" ON "assessment_sections"("orgId");
ALTER TABLE "assessment_sections"
  ADD CONSTRAINT "assessment_sections_assessmentId_fkey"
  FOREIGN KEY ("assessmentId") REFERENCES "assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "round_questions" (
  "id"                  TEXT NOT NULL PRIMARY KEY,
  "orgId"               TEXT NOT NULL,
  "jobId"               TEXT NOT NULL,
  "roundTemplateId"     TEXT NOT NULL,
  "roundType"           TEXT NOT NULL,
  "section"             TEXT,
  "assessmentSectionId" TEXT,
  "difficulty"          TEXT,
  "topicTags"           TEXT[] NOT NULL DEFAULT '{}',
  "data"                JSONB NOT NULL,
  "marks"               DECIMAL(6, 2),
  "contentHash"         TEXT NOT NULL,
  "status"              TEXT NOT NULL DEFAULT 'draft',
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "round_questions_roundTemplateId_contentHash_key" ON "round_questions"("roundTemplateId", "contentHash");
CREATE INDEX "round_questions_orgId_idx" ON "round_questions"("orgId");
CREATE INDEX "round_questions_roundTemplateId_status_idx" ON "round_questions"("roundTemplateId", "status");
CREATE INDEX "round_questions_assessmentSectionId_status_idx" ON "round_questions"("assessmentSectionId", "status");
ALTER TABLE "round_questions"
  ADD CONSTRAINT "round_questions_assessmentSectionId_fkey"
  FOREIGN KEY ("assessmentSectionId") REFERENCES "assessment_sections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "assessment_attempts" (
  "id"                 TEXT NOT NULL PRIMARY KEY,
  "orgId"              TEXT NOT NULL,
  "assessmentId"       TEXT NOT NULL,
  "candidateRoundId"   TEXT NOT NULL,
  "candidateId"        TEXT NOT NULL,
  "attemptNumber"      INTEGER NOT NULL DEFAULT 1,
  "status"             TEXT NOT NULL DEFAULT 'in_progress',
  "startedAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "submittedAt"        TIMESTAMP(3),
  "retakeAuthorizedBy" TEXT,
  "retakeReason"       TEXT
);

CREATE UNIQUE INDEX "assessment_attempts_candidateRoundId_attemptNumber_key" ON "assessment_attempts"("candidateRoundId", "attemptNumber");
CREATE INDEX "assessment_attempts_orgId_idx" ON "assessment_attempts"("orgId");
CREATE INDEX "assessment_attempts_candidateId_idx" ON "assessment_attempts"("candidateId");
CREATE INDEX "assessment_attempts_assessmentId_status_idx" ON "assessment_attempts"("assessmentId", "status");
ALTER TABLE "assessment_attempts"
  ADD CONSTRAINT "assessment_attempts_assessmentId_fkey"
  FOREIGN KEY ("assessmentId") REFERENCES "assessments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "assessment_attempts"
  ADD CONSTRAINT "assessment_attempts_candidateRoundId_fkey"
  FOREIGN KEY ("candidateRoundId") REFERENCES "candidate_rounds"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "section_attempts" (
  "id"              TEXT NOT NULL PRIMARY KEY,
  "orgId"           TEXT NOT NULL,
  "attemptId"       TEXT NOT NULL,
  "sectionId"       TEXT NOT NULL,
  "sequence"        INTEGER NOT NULL,
  "status"          TEXT NOT NULL DEFAULT 'not_started',
  "durationSeconds" INTEGER NOT NULL,
  "startedAt"       TIMESTAMP(3),
  "endsAt"          TIMESTAMP(3),
  "submittedAt"     TIMESTAMP(3),
  "questions"       JSONB NOT NULL,
  "scoring"         JSONB NOT NULL
);

CREATE UNIQUE INDEX "section_attempts_attemptId_sequence_key" ON "section_attempts"("attemptId", "sequence");
CREATE INDEX "section_attempts_orgId_idx" ON "section_attempts"("orgId");
CREATE INDEX "section_attempts_status_endsAt_idx" ON "section_attempts"("status", "endsAt");
ALTER TABLE "section_attempts"
  ADD CONSTRAINT "section_attempts_attemptId_fkey"
  FOREIGN KEY ("attemptId") REFERENCES "assessment_attempts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "candidate_answers" (
  "id"               TEXT NOT NULL PRIMARY KEY,
  "orgId"            TEXT NOT NULL,
  "sectionAttemptId" TEXT NOT NULL,
  "questionId"       TEXT NOT NULL,
  "selectedOptionId" TEXT,
  "markedForReview"  BOOLEAN NOT NULL DEFAULT false,
  "clientSeq"        INTEGER NOT NULL DEFAULT 0,
  "answeredAt"       TIMESTAMP(3),
  "updatedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "candidate_answers_sectionAttemptId_questionId_key" ON "candidate_answers"("sectionAttemptId", "questionId");
CREATE INDEX "candidate_answers_orgId_idx" ON "candidate_answers"("orgId");
ALTER TABLE "candidate_answers"
  ADD CONSTRAINT "candidate_answers_sectionAttemptId_fkey"
  FOREIGN KEY ("sectionAttemptId") REFERENCES "section_attempts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "coding_submissions" (
  "id"               TEXT NOT NULL PRIMARY KEY,
  "orgId"            TEXT NOT NULL,
  "sectionAttemptId" TEXT NOT NULL,
  "questionId"       TEXT NOT NULL,
  "language"         TEXT NOT NULL,
  "code"             TEXT NOT NULL,
  "clientSeq"        INTEGER NOT NULL DEFAULT 0,
  "runCount"         INTEGER NOT NULL DEFAULT 0,
  "isFinal"          BOOLEAN NOT NULL DEFAULT false,
  "finalizedAt"      TIMESTAMP(3),
  "result"           JSONB,
  "score"            DECIMAL(6, 2),
  "updatedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "coding_submissions_sectionAttemptId_questionId_key" ON "coding_submissions"("sectionAttemptId", "questionId");
CREATE INDEX "coding_submissions_orgId_idx" ON "coding_submissions"("orgId");
ALTER TABLE "coding_submissions"
  ADD CONSTRAINT "coding_submissions_sectionAttemptId_fkey"
  FOREIGN KEY ("sectionAttemptId") REFERENCES "section_attempts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "assessment_results" (
  "id"             TEXT NOT NULL PRIMARY KEY,
  "orgId"          TEXT NOT NULL,
  "attemptId"      TEXT NOT NULL,
  "sectionScores"  JSONB NOT NULL,
  "totalScore"     DECIMAL(8, 2) NOT NULL,
  "maxScore"       DECIMAL(8, 2) NOT NULL,
  "percent"        DECIMAL(5, 2) NOT NULL,
  "passed"         BOOLEAN NOT NULL,
  "failureReasons" TEXT[] NOT NULL DEFAULT '{}',
  "evaluatedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "assessment_results_attemptId_key" ON "assessment_results"("attemptId");
CREATE INDEX "assessment_results_orgId_idx" ON "assessment_results"("orgId");
ALTER TABLE "assessment_results"
  ADD CONSTRAINT "assessment_results_attemptId_fkey"
  FOREIGN KEY ("attemptId") REFERENCES "assessment_attempts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
