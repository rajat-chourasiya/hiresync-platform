-- Phase 1: RoundTemplate, Interview, and CandidateRound incremental enhancements

-- AlterTable: round_templates
ALTER TABLE "round_templates"
  ADD COLUMN "candidateMode" TEXT NOT NULL DEFAULT 'single',
  ADD COLUMN "minGroupSize" INTEGER,
  ADD COLUMN "maxGroupSize" INTEGER,
  ADD COLUMN "onFail" TEXT NOT NULL DEFAULT 'reject',
  ADD COLUMN "allowSkip" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable: interviews
ALTER TABLE "interviews"
  ADD COLUMN "roundTemplateId" TEXT,
  ADD COLUMN "absentCandidateIds" TEXT[] NOT NULL DEFAULT '{}';

CREATE INDEX "interviews_roundTemplateId_idx" ON "interviews"("roundTemplateId");

ALTER TABLE "interviews"
  ADD CONSTRAINT "interviews_roundTemplateId_fkey"
  FOREIGN KEY ("roundTemplateId") REFERENCES "round_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable: candidate_rounds
ALTER TABLE "candidate_rounds"
  ADD COLUMN "availableFrom" TIMESTAMP(3),
  ADD COLUMN "dueAt" TIMESTAMP(3),
  ADD COLUMN "statusReason" TEXT,
  ADD COLUMN "updatedBy" TEXT,
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX "candidate_rounds_roundTemplateId_status_idx" ON "candidate_rounds"("roundTemplateId", "status");
CREATE INDEX "candidate_rounds_candidateId_idx" ON "candidate_rounds"("candidateId");

-- Update applicationId FK from RESTRICT (20261130191451_round_progression) to CASCADE
ALTER TABLE "candidate_rounds" DROP CONSTRAINT "candidate_rounds_applicationId_fkey";

ALTER TABLE "candidate_rounds"
  ADD CONSTRAINT "candidate_rounds_applicationId_fkey"
  FOREIGN KEY ("applicationId") REFERENCES "applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
