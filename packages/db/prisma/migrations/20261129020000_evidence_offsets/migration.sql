-- [start, end) of the verified quote in the version's raw parsed_text, for highlighting.
-- extracted_values is insert-only, so these are set once at insert.
ALTER TABLE "extracted_values"
  ADD COLUMN "evidence_start" INTEGER,
  ADD COLUMN "evidence_end" INTEGER;

-- Timestamps are TIMESTAMP without time zone; SQL now() and Prisma's JS dates
-- must agree on UTC regardless of the server's local zone (embedded Postgres in
-- tests inherits the machine's). Applies to new connections.
DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I SET timezone TO ''UTC''', current_database());
END
$$;
