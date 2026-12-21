-- Run this file as a single transaction against an isolated test database.
-- Both users and all records below are disposable fixtures.
BEGIN;
DO $test$
DECLARE
  member_ids uuid[] := ARRAY[gen_random_uuid(),gen_random_uuid()];
  session_ids uuid[] := ARRAY[gen_random_uuid(),gen_random_uuid()];
  google_meta jsonb := '{"provider":"google","providers":["google"]}';
  linked_meta jsonb := '{"provider":"email","providers":["email","google"]}';
  claims jsonb;
  rejected jsonb;
  meal jsonb := '{"name":"Sample meal","cals":325,"protein":15,"carbs":42,"fat":9}';
  day_key text := to_char(current_date,'YYYY-MM-DD');
  meal_request uuid;
  water_request uuid;
  snapshot jsonb;
BEGIN
  INSERT INTO auth.users(id,raw_app_meta_data) VALUES
    (member_ids[1],google_meta), (member_ids[2],google_meta);
  -- Model an existing email-first user who subsequently linked Google.
  UPDATE auth.users SET raw_app_meta_data=linked_meta WHERE id=member_ids[2];
  INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES
    (session_ids[1],member_ids[1],now(),now()), (session_ids[2],member_ids[2],now(),now());
  SET LOCAL ROLE authenticated;
  FOR i IN 1..2 LOOP
    claims := jsonb_build_object('sub',member_ids[i],'role','authenticated','session_id',session_ids[i],
      'app_metadata',CASE WHEN i=1 THEN google_meta ELSE linked_meta END,
      'amr',jsonb_build_array(jsonb_build_object('method','oauth')));
    PERFORM set_config('request.jwt.claims',claims::text,true);
    IF NOT EXISTS (SELECT FROM public.users WHERE id=member_ids[i])
       OR EXISTS (SELECT FROM public.users WHERE id=member_ids[3-i])
    THEN RAISE EXCEPTION 'Google owner check failed for fixture %',i; END IF;

    BEGIN
      INSERT INTO public.account_page_state(user_id,key,value) VALUES (member_ids[3-i],'wrong_owner','test');
      RAISE EXCEPTION 'Cross-account write accepted';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;

    -- A rest day clears only unfinished plan items. Completed and manual tasks survive.
    PERFORM public.fitcore_save_tasks(current_date,
      '[{"task_text":"Walk"},{"task_text":"Run"}]'::jsonb, 'plan');
    UPDATE public.tasks SET completed=true
      WHERE user_id=member_ids[i] AND date=current_date AND task_text='Walk';
    PERFORM public.fitcore_save_tasks(current_date, '[{"task_text":"Stretch"}]'::jsonb, 'custom');
    PERFORM public.fitcore_save_tasks(current_date, '[]'::jsonb, 'plan');
    IF (SELECT count(*) FROM public.tasks WHERE user_id=member_ids[i] AND date=current_date) <> 2
       OR NOT EXISTS (SELECT FROM public.tasks WHERE user_id=member_ids[i] AND task_text='Walk' AND completed)
       OR NOT EXISTS (SELECT FROM public.tasks WHERE user_id=member_ids[i] AND task_text='Stretch' AND is_custom)
    THEN RAISE EXCEPTION 'Rest day removed a completed or custom task'; END IF;

    meal_request := gen_random_uuid();
    water_request := gen_random_uuid();
    FOR attempt IN 1..2 LOOP
      snapshot := public.fitcore_change_log(current_date,'add_meal',meal,meal_request);
      IF (snapshot -> day_key) IS DISTINCT FROM jsonb_build_array(meal)
      THEN RAISE EXCEPTION 'Unexpected food snapshot'; END IF;
      snapshot := public.fitcore_change_log(current_date,'drink',NULL,water_request);
      IF (snapshot -> day_key) IS DISTINCT FROM '1'::jsonb
      THEN RAISE EXCEPTION 'Unexpected water snapshot'; END IF;
    END LOOP;
    IF (SELECT count(*) FROM public.food_log WHERE user_id=member_ids[i] AND date=current_date) <> 1
       OR NOT EXISTS (SELECT FROM public.food_log WHERE user_id=member_ids[i] AND date=current_date
                      AND name='Sample meal' AND cals=325 AND protein=15 AND carbs=42 AND fat=9)
       OR NOT EXISTS (SELECT FROM public.water_log WHERE user_id=member_ids[i] AND date=current_date AND cups=1)
       OR EXISTS (SELECT FROM public.account_page_state WHERE user_id=member_ids[3-i])
    THEN RAISE EXCEPTION 'Saved logs or account isolation failed for fixture %',i; END IF;

    FOR rejected IN
      SELECT claims - 'amr'
      UNION ALL SELECT claims || '{"amr":[{"method":"password"}]}'::jsonb
      UNION ALL SELECT claims || '{"amr":[{"method":"oauth"},{"method":"password"}]}'::jsonb
      UNION ALL SELECT claims || '{"amr":[{"method":"otp"}]}'::jsonb
      UNION ALL SELECT claims || '{"app_metadata":{"provider":"google","providers":["google","apple"]}}'::jsonb
      UNION ALL SELECT claims || '{"app_metadata":{"provider":"github","providers":["github"]}}'::jsonb
    LOOP
      PERFORM set_config('request.jwt.claims',rejected::text,true);
      IF EXISTS (SELECT FROM public.users WHERE id=member_ids[i])
         OR EXISTS (SELECT FROM public.account_page_state WHERE user_id=member_ids[i])
      THEN RAISE EXCEPTION 'Unexpected read without Google OAuth'; END IF;
      BEGIN
        PERFORM public.fitcore_change_log(current_date,'drink',NULL,gen_random_uuid());
        RAISE EXCEPTION 'Unexpected write without Google OAuth';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END LOOP;
  END LOOP;
  RESET ROLE;
  IF (SELECT count(*) FROM public.water_log WHERE user_id=ANY(member_ids) AND cups=1) <> 2
     OR (SELECT count(*) FROM public.food_log WHERE user_id=ANY(member_ids)) <> 2
  THEN RAISE EXCEPTION 'Retry or rejected session changed the logs'; END IF;
END;
$test$;
SELECT 'Both Google identities passed. Other sessions and cross-account writes denied. Food and water retries saved once. Rest days preserved completed and custom tasks.' AS result;
ROLLBACK;
