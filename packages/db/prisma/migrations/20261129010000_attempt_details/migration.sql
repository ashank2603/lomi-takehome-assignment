-- Attempts record why a claim ended, so a reviewer can debug a failed or abandoned run.
ALTER TYPE "attempt_outcome" ADD VALUE IF NOT EXISTS 'abandoned';

ALTER TABLE "extraction_attempts"
  ADD COLUMN "attempt_number" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "model" TEXT,
  ADD COLUMN "error_message" TEXT,
  ADD COLUMN "finished_at" TIMESTAMP(3);
