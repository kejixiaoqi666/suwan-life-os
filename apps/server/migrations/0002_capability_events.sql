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
      'capability',
      'world',
      'system',
      'migration'
    )
  );

ALTER TABLE life_events
  DROP CONSTRAINT life_events_type_allowed;

ALTER TABLE life_events
  ADD CONSTRAINT life_events_type_allowed CHECK (
    type IN (
      'activity',
      'conversation',
      'relationship',
      'reflection',
      'system',
      'proactive',
      'social',
      'world',
      'capability'
    )
  );
