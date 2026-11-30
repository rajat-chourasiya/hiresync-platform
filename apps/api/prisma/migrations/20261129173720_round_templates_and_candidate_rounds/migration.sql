-- Feature 2: Multi-round Part 1 — RoundTemplate and CandidateRound

CREATE TABLE "round_templates" (
  "id"                     TEXT NOT NULL PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "orgId"                  TEXT NOT NULL,
  "jobId"                  TEXT NOT NULL,
  "roundNumber"            INTEGER NOT NULL,
  "roundName"              TEXT NOT NULL,
  "roundType"              TEXT NOT NULL,
  "isAiOnly"               BOOLEAN NOT NULL DEFAULT false,
  "interviewMode"          TEXT NOT NULL DEFAULT 'single',
  "approvalRule"           TEXT NOT NULL DEFAULT 'ALL_MUST_APPROVE',
  "isShortlistGate"        BOOLEAN NOT NULL DEFAULT false,
  "fixedDate"              TIMESTAMP(3),
  "config"                 JSONB,
  "assignedInterviewerIds" TEXT[] NOT NULL DEFAULT '{}',
  "createdAt"              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE "round_templates" ADD CONSTRAINT "round_templates_jobId_roundNumber_key" UNIQUE ("jobId", "roundNumber");
CREATE INDEX "round_templates_orgId_idx" ON "round_templates"("orgId");
CREATE INDEX "round_templates_jobId_idx" ON "round_templates"("jobId");

CREATE TABLE "candidate_rounds" (
  "id"              TEXT NOT NULL PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "orgId"           TEXT NOT NULL,
  "roundTemplateId" TEXT NOT NULL,
  "applicationId"   TEXT NOT NULL,
  "candidateId"     TEXT NOT NULL,
  "status"          TEXT NOT NULL DEFAULT 'locked',
  "interviewId"     TEXT,
  "startedAt"       TIMESTAMP(3),
  "completedAt"     TIMESTAMP(3),
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE "candidate_rounds" ADD CONSTRAINT "candidate_rounds_roundTemplateId_applicationId_key" UNIQUE ("roundTemplateId", "applicationId");
CREATE INDEX "candidate_rounds_orgId_idx" ON "candidate_rounds"("orgId");
CREATE INDEX "candidate_rounds_applicationId_idx" ON "candidate_rounds"("applicationId");

ALTER TABLE "candidate_rounds" ADD CONSTRAINT "candidate_rounds_roundTemplateId_fkey"
  FOREIGN KEY ("roundTemplateId") REFERENCES "round_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
