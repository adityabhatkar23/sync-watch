BEGIN;

CREATE TABLE IF NOT EXISTS public.saved_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^S[A-HJ-NP-Z2-9]{5}$'),
  owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT '' CHECK (length(name) <= 64),
  retention_seconds integer NOT NULL CHECK (retention_seconds IN (3600, 86400, 604800)),
  expires_at timestamptz NOT NULL,
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  checkpoint_at timestamptz NOT NULL DEFAULT now(),
  snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  visitors uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(visitors) <= 128)
);

CREATE INDEX IF NOT EXISTS saved_rooms_owner_idx ON public.saved_rooms (owner_id);
CREATE INDEX IF NOT EXISTS saved_rooms_expiry_idx ON public.saved_rooms (expires_at);
CREATE INDEX IF NOT EXISTS saved_rooms_visitors_idx ON public.saved_rooms USING gin (visitors);

COMMIT;
