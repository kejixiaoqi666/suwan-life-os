CREATE TABLE life_state (
  life_id text PRIMARY KEY,
  version integer NOT NULL,
  revision bigint NOT NULL DEFAULT 0,
  state jsonb NOT NULL,
  last_real_tick_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT life_state_id_not_blank CHECK (length(btrim(life_id)) BETWEEN 1 AND 128),
  CONSTRAINT life_state_version_positive CHECK (version >= 1),
  CONSTRAINT life_state_revision_nonnegative CHECK (revision >= 0),
  CONSTRAINT life_state_payload_is_object CHECK (jsonb_typeof(state) = 'object')
);

CREATE TABLE life_operations (
  operation_id text PRIMARY KEY,
  life_id text NOT NULL,
  kind text NOT NULL,
  request_hash char(64) NOT NULL,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  state_revision bigint NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT life_operations_life_fk
    FOREIGN KEY (life_id) REFERENCES life_state(life_id) ON DELETE RESTRICT,
  CONSTRAINT life_operations_id_not_blank CHECK (length(btrim(operation_id)) BETWEEN 1 AND 200),
  CONSTRAINT life_operations_kind_allowed CHECK (
    kind IN ('chat', 'control', 'tick', 'reflection', 'approval', 'system', 'migration')
  ),
  CONSTRAINT life_operations_request_hash_sha256 CHECK (
    request_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT life_operations_state_revision_nonnegative CHECK (state_revision >= 0),
  CONSTRAINT life_operations_result_is_object CHECK (jsonb_typeof(result) = 'object'),
  CONSTRAINT life_operations_life_operation_unique UNIQUE (life_id, operation_id)
);

CREATE TABLE life_events (
  event_id text PRIMARY KEY,
  life_id text NOT NULL,
  operation_id text NOT NULL,
  ordinal smallint NOT NULL,
  type text NOT NULL,
  summary text NOT NULL,
  at timestamptz NOT NULL,
  simulated_at timestamptz NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT life_events_operation_fk
    FOREIGN KEY (life_id, operation_id)
    REFERENCES life_operations(life_id, operation_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT life_events_ordinal_nonnegative CHECK (ordinal >= 0),
  CONSTRAINT life_events_type_allowed CHECK (
    type IN ('activity', 'conversation', 'relationship', 'reflection', 'system')
  ),
  CONSTRAINT life_events_summary_not_blank CHECK (length(btrim(summary)) BETWEEN 1 AND 2000),
  CONSTRAINT life_events_payload_is_object CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT life_events_operation_ordinal_unique UNIQUE (operation_id, ordinal)
);

CREATE TABLE life_memories (
  memory_id text PRIMARY KEY,
  life_id text NOT NULL,
  operation_id text,
  layer text NOT NULL,
  content text NOT NULL,
  importance double precision NOT NULL,
  confidence double precision NOT NULL,
  tags text[] NOT NULL DEFAULT '{}',
  source text NOT NULL,
  sensitivity text NOT NULL,
  status text NOT NULL,
  fact_key text,
  supersedes_id text,
  last_accessed_at timestamptz,
  access_count bigint NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT life_memories_life_fk
    FOREIGN KEY (life_id) REFERENCES life_state(life_id) ON DELETE RESTRICT,
  CONSTRAINT life_memories_operation_fk
    FOREIGN KEY (life_id, operation_id)
    REFERENCES life_operations(life_id, operation_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT life_memories_supersedes_fk
    FOREIGN KEY (life_id, supersedes_id)
    REFERENCES life_memories(life_id, memory_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT life_memories_layer_allowed CHECK (layer IN ('event', 'fact', 'reflection')),
  CONSTRAINT life_memories_content_not_blank CHECK (
    length(btrim(content)) >= 1 AND octet_length(content) <= 65536
  ),
  CONSTRAINT life_memories_importance_range CHECK (importance BETWEEN 0 AND 1),
  CONSTRAINT life_memories_confidence_range CHECK (confidence BETWEEN 0 AND 1),
  CONSTRAINT life_memories_source_allowed CHECK (
    source IN ('conversation', 'life', 'reflection', 'system')
  ),
  CONSTRAINT life_memories_sensitivity_allowed CHECK (
    sensitivity IN ('normal', 'private', 'secret')
  ),
  CONSTRAINT life_memories_status_allowed CHECK (
    status IN ('active', 'superseded', 'retracted')
  ),
  CONSTRAINT life_memories_access_count_nonnegative CHECK (access_count >= 0),
  CONSTRAINT life_memories_metadata_is_object CHECK (jsonb_typeof(metadata) = 'object'),
  CONSTRAINT life_memories_life_memory_unique UNIQUE (life_id, memory_id)
);

CREATE TABLE life_outbox (
  outbox_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  life_id text NOT NULL,
  operation_id text NOT NULL,
  ordinal smallint NOT NULL,
  topic text NOT NULL,
  payload jsonb NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_owner text,
  lease_until timestamptz,
  delivered_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT life_outbox_operation_fk
    FOREIGN KEY (life_id, operation_id)
    REFERENCES life_operations(life_id, operation_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT life_outbox_ordinal_nonnegative CHECK (ordinal >= 0),
  CONSTRAINT life_outbox_topic_allowed CHECK (topic IN ('state.changed', 'event.created')),
  CONSTRAINT life_outbox_payload_is_object CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT life_outbox_attempts_nonnegative CHECK (attempts >= 0),
  CONSTRAINT life_outbox_lease_pair CHECK (
    (lease_owner IS NULL AND lease_until IS NULL)
    OR (lease_owner IS NOT NULL AND lease_until IS NOT NULL)
  ),
  CONSTRAINT life_outbox_operation_ordinal_unique UNIQUE (operation_id, ordinal)
);

CREATE INDEX life_operations_revision_idx
  ON life_operations (life_id, state_revision DESC);

CREATE INDEX life_events_recent_idx
  ON life_events (life_id, simulated_at DESC, event_id);

CREATE INDEX life_events_type_recent_idx
  ON life_events (life_id, type, simulated_at DESC);

CREATE INDEX life_memories_recent_idx
  ON life_memories (life_id, created_at DESC, memory_id);

CREATE INDEX life_memories_active_layer_idx
  ON life_memories (life_id, layer, created_at DESC)
  WHERE status = 'active';

CREATE INDEX life_memories_active_fact_rank_idx
  ON life_memories (life_id, importance DESC, confidence DESC, created_at DESC)
  WHERE status = 'active' AND layer = 'fact' AND sensitivity <> 'secret';

CREATE INDEX life_memories_active_recent_idx
  ON life_memories (life_id, created_at DESC)
  WHERE status = 'active' AND sensitivity <> 'secret';

CREATE UNIQUE INDEX life_memories_one_active_fact_idx
  ON life_memories (life_id, fact_key)
  WHERE status = 'active' AND fact_key IS NOT NULL;

CREATE INDEX life_memories_tags_idx
  ON life_memories USING gin (tags);

CREATE INDEX life_outbox_pending_idx
  ON life_outbox (available_at, outbox_id)
  WHERE delivered_at IS NULL;

CREATE INDEX life_outbox_expired_lease_idx
  ON life_outbox (lease_until, outbox_id)
  WHERE delivered_at IS NULL AND lease_until IS NOT NULL;

CREATE OR REPLACE FUNCTION suwan_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = clock_timestamp();
  RETURN NEW;
END;
$$;

CREATE TRIGGER life_state_set_updated_at
BEFORE UPDATE ON life_state
FOR EACH ROW EXECUTE FUNCTION suwan_set_updated_at();

CREATE TRIGGER life_operations_set_updated_at
BEFORE UPDATE ON life_operations
FOR EACH ROW EXECUTE FUNCTION suwan_set_updated_at();

CREATE TRIGGER life_events_set_updated_at
BEFORE UPDATE ON life_events
FOR EACH ROW EXECUTE FUNCTION suwan_set_updated_at();

CREATE TRIGGER life_memories_set_updated_at
BEFORE UPDATE ON life_memories
FOR EACH ROW EXECUTE FUNCTION suwan_set_updated_at();

CREATE TRIGGER life_outbox_set_updated_at
BEFORE UPDATE ON life_outbox
FOR EACH ROW EXECUTE FUNCTION suwan_set_updated_at();
