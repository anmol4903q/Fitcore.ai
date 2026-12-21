BEGIN;

CREATE TABLE IF NOT EXISTS public.users (
  id          UUID PRIMARY KEY,
  name        TEXT,
  picture     TEXT,
  provider    TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.messages (
  id         BIGSERIAL PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL,
  content    TEXT NOT NULL,
  page       TEXT DEFAULT 'chat',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.workout_plans (
  user_id    UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  plan_json  JSONB NOT NULL,
  raw_text   TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.tasks (
  id          BIGSERIAL PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  task_text   TEXT NOT NULL,
  completed   BOOLEAN DEFAULT FALSE,
  date        DATE NOT NULL,
  week_number INT,
  day_type    TEXT DEFAULT 'general',
  badge       TEXT DEFAULT 'workout',
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, date, task_text)
);

CREATE TABLE IF NOT EXISTS public.progress (
  id           BIGSERIAL PRIMARY KEY,
  user_id      UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  weight       DECIMAL(5,1),
  workout_done BOOLEAN DEFAULT FALSE,
  date         DATE NOT NULL,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, date)
);

CREATE TABLE IF NOT EXISTS public.mood_log (
  id         BIGSERIAL PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  date       DATE NOT NULL,
  score      INT NOT NULL CHECK (score BETWEEN 1 AND 5),
  emoji      TEXT,
  label      TEXT,
  note       TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, date)
);

CREATE TABLE IF NOT EXISTS public.journal (
  id         BIGSERIAL PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  date       DATE NOT NULL,
  text       TEXT NOT NULL,
  mood       TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.food_log (
  id         BIGSERIAL PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  date       DATE NOT NULL,
  name       TEXT NOT NULL,
  cals       DECIMAL(7,1) DEFAULT 0,
  protein    DECIMAL(6,1) DEFAULT 0,
  carbs      DECIMAL(6,1) DEFAULT 0,
  fat        DECIMAL(6,1) DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.macro_targets (
  user_id    UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  calories   INT,
  protein    INT,
  carbs      INT,
  fat        INT,
  goal       TEXT DEFAULT 'maintain',
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.water_log (
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  date    DATE NOT NULL,
  cups    INT DEFAULT 0,
  PRIMARY KEY(user_id, date)
);

CREATE TABLE IF NOT EXISTS public.user_profile (
  user_id      UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  profile_data JSONB DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS public.account_page_state (
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  key     TEXT NOT NULL,
  value   TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

-- Earlier hosted tables predate these columns. Leave historical records intact.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS page TEXT DEFAULT 'chat';
ALTER TABLE public.progress ADD COLUMN IF NOT EXISTS workout_done BOOLEAN DEFAULT FALSE;
ALTER TABLE public.progress ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
CREATE UNIQUE INDEX IF NOT EXISTS progress_user_id_date_key ON public.progress (user_id, date);

-- Older rows have no source marker. Preserve them when a new plan is generated.
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS is_custom BOOLEAN;

CREATE INDEX IF NOT EXISTS food_log_user_date_idx ON public.food_log (user_id, date);
CREATE INDEX IF NOT EXISTS journal_user_date_idx ON public.journal (user_id, date);
CREATE INDEX IF NOT EXISTS messages_user_page_time_idx ON public.messages (user_id, page, created_at DESC);

CREATE OR REPLACE FUNCTION public.fitcore_save_tasks(p_day date, p_items jsonb, p_mode text)
RETURNS SETOF public.tasks
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  member_id uuid := auth.uid();
BEGIN
  IF member_id IS NULL OR p_day IS NULL OR p_mode IS NULL OR
     p_mode NOT IN ('custom', 'plan', 'seed') OR
     jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR (p_mode <> 'plan' AND jsonb_array_length(p_items) = 0) THEN
    RAISE EXCEPTION 'Invalid checklist' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) item
             WHERE nullif(btrim(item->>'task_text'), '') IS NULL) THEN
    RAISE EXCEPTION 'Missing task description' USING ERRCODE = '22023';
  END IF;

  -- Serialize plan refreshes and manual additions for just this member and date.
  PERFORM pg_advisory_xact_lock(hashtext(member_id::text), p_day - date '2000-01-01');
  IF p_mode = 'plan' THEN
    DELETE FROM public.tasks t
    WHERE t.user_id = member_id AND t.date = p_day AND t.is_custom IS FALSE
      AND NOT t.completed AND NOT EXISTS (
        SELECT FROM jsonb_array_elements(p_items) item
        WHERE btrim(item->>'task_text') = t.task_text
      );
  END IF;

  IF p_mode <> 'seed' OR NOT EXISTS (
    SELECT FROM public.tasks WHERE user_id = member_id AND date = p_day
  ) THEN
    INSERT INTO public.tasks (user_id, date, task_text, day_type, badge, week_number, is_custom)
    SELECT member_id, p_day, btrim(item->>'task_text'), coalesce(item->>'day_type', 'general'),
           coalesce(item->>'badge', 'workout'), extract(week FROM p_day), p_mode = 'custom'
    FROM jsonb_array_elements(p_items) item
    ON CONFLICT (user_id, date, task_text) DO NOTHING;
  END IF;
  RETURN QUERY SELECT t.* FROM public.tasks t
    WHERE t.user_id = member_id AND t.date = p_day ORDER BY t.created_at, t.id;
END;
$$;
REVOKE ALL ON FUNCTION public.fitcore_save_tasks(date, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fitcore_save_tasks(date, jsonb, text) TO authenticated;

-- Apply a single edit against the latest cloud copy, even from a stale tab.
-- A short list of request IDs makes retries after a lost response idempotent.
CREATE OR REPLACE FUNCTION public.fitcore_change_log(
  p_day date, p_action text, p_item jsonb, p_request uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  member_id uuid := auth.uid();
  log_key text;
  day_key text := to_char(p_day, 'YYYY-MM-DD');
  snapshot jsonb;
  receipts jsonb;
  meals jsonb;
  cups int;
  position_in_list int;
BEGIN
  IF member_id IS NULL OR p_day IS NULL OR p_request IS NULL OR p_action IS NULL OR
     p_action NOT IN ('drink','undo_drink','add_meal','remove_meal') THEN
    RAISE EXCEPTION 'Invalid log edit' USING ERRCODE = '22023';
  END IF;
  log_key := CASE WHEN p_action IN ('drink','undo_drink') THEN 'fitcore_water_v1'
                  ELSE 'fitcore_food_log_v1' END;
  PERFORM pg_advisory_xact_lock(hashtext(member_id::text), hashtext(log_key));
  SELECT value::jsonb INTO snapshot FROM public.account_page_state
    WHERE user_id=member_id AND key=log_key FOR UPDATE;
  SELECT value::jsonb INTO receipts FROM public.account_page_state
    WHERE user_id=member_id AND key=log_key || '_requests' FOR UPDATE;
  snapshot := coalesce(snapshot, '{}'::jsonb);
  receipts := coalesce(receipts, '[]'::jsonb);
  IF receipts ? p_request::text THEN RETURN snapshot; END IF;

  IF log_key='fitcore_water_v1' THEN
    cups := coalesce((snapshot->>day_key)::int, 0);
    cups := CASE WHEN p_action='drink' THEN greatest(cups,least(cups+1,8))
                 ELSE greatest(cups-1,0) END;
    snapshot := jsonb_set(snapshot, ARRAY[day_key], to_jsonb(cups));
  ELSE
    IF jsonb_typeof(p_item) IS DISTINCT FROM 'object' OR nullif(btrim(p_item->>'name'),'') IS NULL THEN
      RAISE EXCEPTION 'Missing meal' USING ERRCODE = '22023';
    END IF;
    meals := coalesce(snapshot->day_key,'[]'::jsonb);
    IF p_action='add_meal' THEN
      IF NOT meals @> jsonb_build_array(p_item) THEN
        meals := meals || jsonb_build_array(p_item);
      END IF;
    ELSE
      -- Remove the requested meal only, never a neighbouring row whose index changed.
      SELECT n-1 INTO position_in_list FROM jsonb_array_elements(meals)
        WITH ORDINALITY AS items(item,n) WHERE item=p_item LIMIT 1;
      IF position_in_list IS NOT NULL THEN meals := meals - position_in_list; END IF;
    END IF;
    snapshot := jsonb_set(snapshot, ARRAY[day_key], meals);
  END IF;
  IF jsonb_array_length(receipts)>=64 THEN receipts := receipts - 0; END IF;
  INSERT INTO public.account_page_state(user_id,key,value) VALUES
    (member_id,log_key,snapshot::text),
    (member_id,log_key || '_requests',(receipts || jsonb_build_array(p_request))::text)
  ON CONFLICT (user_id,key) DO UPDATE SET value=excluded.value;
  RETURN snapshot;
END;
$$;
REVOKE ALL ON FUNCTION public.fitcore_change_log(date,text,jsonb,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fitcore_change_log(date,text,jsonb,uuid) TO authenticated;

-- Make edits and resets in the diet screen part of the same cloud write as
-- the daily records. A failed write rolls back both and uses the app's Retry.
CREATE OR REPLACE FUNCTION public.fitcore_sync_diet_log()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  previous_values jsonb := '{}'::jsonb;
  entry record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    previous_values := OLD.value::jsonb;
  END IF;
  FOR entry IN SELECT key, value FROM jsonb_each(NEW.value::jsonb)
               WHERE value IS DISTINCT FROM previous_values->key
  LOOP
    IF NEW.key = 'fitcore_water_v1' THEN
      INSERT INTO public.water_log (user_id, date, cups)
        VALUES (NEW.user_id, entry.key::date, entry.value::int)
        ON CONFLICT (user_id, date) DO UPDATE SET cups = excluded.cups;
    ELSE
      DELETE FROM public.food_log WHERE user_id = NEW.user_id AND date = entry.key::date;
      INSERT INTO public.food_log (user_id, date, name, cals, protein, carbs, fat)
        SELECT NEW.user_id, entry.key::date, f.name, f.cals, f.protein, f.carbs, f.fat
        FROM jsonb_to_recordset(entry.value) AS f(name text, cals numeric, protein numeric, carbs numeric, fat numeric);
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fitcore_sync_diet_log() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS fitcore_sync_diet_log ON public.account_page_state;
CREATE TRIGGER fitcore_sync_diet_log AFTER INSERT OR UPDATE OF value ON public.account_page_state
  FOR EACH ROW WHEN (NEW.key IN ('fitcore_food_log_v1', 'fitcore_water_v1'))
  EXECUTE FUNCTION public.fitcore_sync_diet_log();

-- The oldest deployment had neither foreign key. Preserve any historical orphans,
-- and enforce ownership and account-deletion cascades on new records.
DO $$
DECLARE
  table_name TEXT;
  has_orphans BOOLEAN;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['messages', 'progress'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = format('public.%I', table_name)::regclass AND conname = table_name || '_user_id_fkey'
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (user_id)
                      REFERENCES public.users(id) ON DELETE CASCADE NOT VALID', table_name, table_name || '_user_id_fkey');
    END IF;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I t WHERE t.user_id IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = t.user_id))', table_name) INTO has_orphans;
    IF NOT has_orphans THEN
      EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', table_name, table_name || '_user_id_fkey');
    END IF;
  END LOOP;
END;
$$;

-- Provider is set by the verified sync endpoint. Existing installations
-- may retain a legacy contact column until its contents are reviewed.
ALTER TABLE public.users ALTER COLUMN provider DROP DEFAULT;

-- Enforce ownership on new rows while preserving legacy rows without an Auth identity.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.users'::regclass AND conname = 'fitcore_users_auth_id_fkey'
  ) THEN
    ALTER TABLE public.users ADD CONSTRAINT fitcore_users_auth_id_fkey
      FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.users p LEFT JOIN auth.users a ON a.id = p.id WHERE a.id IS NULL
  ) THEN
    ALTER TABLE public.users VALIDATE CONSTRAINT fitcore_users_auth_id_fkey;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.fitcore_create_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  -- Keep password and email-link signups out even if the Email provider is
  -- accidentally enabled in the dashboard. Auth itself stores the Google email.
  IF NEW.raw_app_meta_data ->> 'provider' IS DISTINCT FROM 'google' THEN
    RAISE EXCEPTION 'Use Google to sign in.';
  END IF;
  INSERT INTO public.users (id) VALUES (NEW.id) ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fitcore_create_user() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS fitcore_create_user ON auth.users;
CREATE TRIGGER fitcore_create_user AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.fitcore_create_user();

-- The verified user sync endpoint populates display metadata after sign-in.
INSERT INTO public.users (id)
  SELECT id FROM auth.users
  ON CONFLICT (id) DO NOTHING;

CREATE SCHEMA IF NOT EXISTS fitcore_private;
REVOKE ALL ON SCHEMA fitcore_private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA fitcore_private TO authenticated;

-- A Google identity can be linked to an earlier email-only account. Never
-- decide from an email address or user-editable metadata. Require OAuth too.
CREATE OR REPLACE FUNCTION fitcore_private.is_google_oauth(claims jsonb)
RETURNS boolean
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH fields AS (
    SELECT claims->'app_metadata'->>'provider' AS provider,
           claims->'app_metadata'->'providers' AS providers,
           claims->'amr' AS methods
  )
  SELECT coalesce(
    provider IN ('google','email')
    AND ((providers IS NULL AND provider = 'google')
      OR (providers @> '["google"]'::jsonb AND providers <@ '["google","email"]'::jsonb))
    AND methods @> '[{"method":"oauth"}]'::jsonb
    AND NOT jsonb_path_exists(methods,
      '$[*].method ? (@ == "password" || @ == "otp" || @ == "recovery" || @ == "magiclink")'),
    false)
  FROM fields;
$$;
REVOKE ALL ON FUNCTION fitcore_private.is_google_oauth(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fitcore_private.is_google_oauth(jsonb) TO authenticated;

-- Restrict SQL privileges as well as the row-level filters. Reinstall only
-- Fitcore's policies; preserve independently configured policies on existing tables.
DO $$
DECLARE
  table_name TEXT;
  owner_column TEXT;
  seq_name REGCLASS;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'users', 'messages', 'workout_plans', 'tasks', 'progress', 'mood_log',
    'journal', 'food_log', 'macro_targets', 'water_log', 'user_profile', 'account_page_state'
  ] LOOP
    owner_column := CASE WHEN table_name = 'users' THEN 'id' ELSE 'user_id' END;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', table_name);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO authenticated', table_name);
    IF table_name <> 'users' THEN
      EXECUTE format('GRANT DELETE ON TABLE public.%I TO authenticated', table_name);
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS fitcore_own_rows ON public.%I', table_name);
    EXECUTE format(
      'CREATE POLICY fitcore_own_rows ON public.%I FOR ALL TO authenticated
         USING ((SELECT auth.uid()) = %I) WITH CHECK ((SELECT auth.uid()) = %I)',
      table_name, owner_column, owner_column
    );
    EXECUTE format('DROP POLICY IF EXISTS fitcore_google_required ON public.%I', table_name);
    EXECUTE format(
      $policy$CREATE POLICY fitcore_google_required ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
        USING ((SELECT fitcore_private.is_google_oauth(auth.jwt())))
        WITH CHECK ((SELECT fitcore_private.is_google_oauth(auth.jwt())))$policy$,
      table_name
    );
    -- A restrictive policy keeps any additional permissive policy from widening ownership.
    EXECUTE format('DROP POLICY IF EXISTS fitcore_owner_required ON public.%I', table_name);
    EXECUTE format(
      'CREATE POLICY fitcore_owner_required ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
         USING ((SELECT auth.uid()) = %I) WITH CHECK ((SELECT auth.uid()) = %I)',
      table_name, owner_column, owner_column
    );
  END LOOP;

  FOREACH table_name IN ARRAY ARRAY['messages', 'tasks', 'progress', 'mood_log', 'journal', 'food_log']
  LOOP
    seq_name := pg_get_serial_sequence(format('public.%I', table_name), 'id')::regclass;
    IF seq_name IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM PUBLIC, anon, authenticated', seq_name);
      EXECUTE format('GRANT USAGE ON SEQUENCE %s TO authenticated', seq_name);
    END IF;
  END LOOP;
END;
$$;

-- Account removal is a single transaction. Each FitCore record cascades
-- from auth.users through public.users. Never grant clients direct Auth access.
CREATE OR REPLACE FUNCTION fitcore_private.delete_own_account(p_confirmation text, p_expected_user uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  caller uuid := auth.uid();
  claims jsonb := auth.jwt();
BEGIN
  -- The supplied ID guards against a tab switching accounts during confirmation.
  -- Only the verified identity is ever used as the deletion target.
  IF caller IS NULL OR caller IS DISTINCT FROM p_expected_user
     OR p_confirmation IS DISTINCT FROM 'DELETE'
     OR NOT fitcore_private.is_google_oauth(claims) THEN
    RAISE EXCEPTION 'Account confirmation required' USING ERRCODE = '42501';
  END IF;
  DELETE FROM auth.users AS u
  WHERE u.id = caller
    AND fitcore_private.is_google_oauth(jsonb_set(claims, '{app_metadata}', u.raw_app_meta_data))
    AND EXISTS (
      SELECT 1 FROM auth.sessions AS s
      WHERE s.id = (claims ->> 'session_id')::uuid AND s.user_id = caller
        AND (s.not_after IS NULL OR s.not_after > now())
    );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active Google session required' USING ERRCODE = '42501';
  END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION fitcore_private.delete_own_account(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fitcore_private.delete_own_account(text, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.fitcore_delete_account(p_confirmation text, p_expected_user uuid)
RETURNS boolean
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT fitcore_private.delete_own_account(p_confirmation, p_expected_user);
$$;
REVOKE ALL ON FUNCTION public.fitcore_delete_account(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fitcore_delete_account(text, uuid) TO authenticated;

-- Clear the selected conversation and the copy saved by older screens together.
-- The caller may choose a topic, never an owner, table or storage key.
CREATE OR REPLACE FUNCTION public.fitcore_clear_chat(p_page text)
RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  member_id uuid := auth.uid();
  legacy_key text := CASE p_page
    WHEN 'chat' THEN 'fitcore_chat_v5'
    WHEN 'workout' THEN 'fitcore_workout_chat_v2'
    WHEN 'diet' THEN 'fitcore_diet_chat_v2'
    WHEN 'mental' THEN 'fitcore_mental_chat_v2'
  END;
BEGIN
  IF member_id IS NULL OR NOT fitcore_private.is_google_oauth(auth.jwt()) THEN
    RAISE EXCEPTION 'Sign in to clear a conversation' USING ERRCODE = '42501';
  END IF;
  IF legacy_key IS NULL THEN
    RAISE EXCEPTION 'Unknown chat topic' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.messages WHERE user_id = member_id AND page = p_page;
  DELETE FROM public.account_page_state WHERE user_id = member_id AND key = legacy_key;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.fitcore_clear_chat(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fitcore_clear_chat(text) TO authenticated;

COMMIT;
