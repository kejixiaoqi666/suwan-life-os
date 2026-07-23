CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE life_operations
  DROP CONSTRAINT life_operations_kind_allowed;

ALTER TABLE life_operations
  ADD CONSTRAINT life_operations_kind_allowed CHECK (
    kind IN (
      'chat',
      'control',
      'tick',
      'reflection',
      'approval',
      'memory',
      'capability',
      'world',
      'system',
      'migration'
    )
  );

ALTER TABLE life_memories
  ADD COLUMN search_document tsvector;

CREATE OR REPLACE FUNCTION suwan_refresh_memory_search()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.search_document :=
    setweight(to_tsvector('simple', coalesce(NEW.content, '')), 'A')
    ||
    setweight(
      to_tsvector('simple', array_to_string(coalesce(NEW.tags, '{}'), ' ')),
      'B'
    );
  RETURN NEW;
END;
$$;

UPDATE life_memories
SET search_document =
  setweight(to_tsvector('simple', coalesce(content, '')), 'A')
  ||
  setweight(
    to_tsvector('simple', array_to_string(coalesce(tags, '{}'), ' ')),
    'B'
  );

ALTER TABLE life_memories
  ALTER COLUMN search_document SET NOT NULL;

CREATE TRIGGER life_memories_refresh_search
BEFORE INSERT OR UPDATE OF content, tags
ON life_memories
FOR EACH ROW EXECUTE FUNCTION suwan_refresh_memory_search();

CREATE INDEX life_memories_search_document_idx
  ON life_memories USING gin (search_document)
  WHERE status = 'active' AND sensitivity <> 'secret';

CREATE INDEX life_memories_content_trgm_idx
  ON life_memories USING gin (content gin_trgm_ops)
  WHERE status = 'active' AND sensitivity <> 'secret';
