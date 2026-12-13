BEGIN;

CREATE TABLE IF NOT EXISTS public.users (
  id          UUID PRIMARY KEY,
  name        TEXT,
  email       TEXT,
  picture     TEXT,
  provider    TEXT DEFAULT 'email',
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

-- Authentication owns email uniqueness. Historical/public profile emails are metadata.
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_email_key;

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

COMMIT;
