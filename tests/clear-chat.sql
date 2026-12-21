-- Disposable accounts only. Run this entire file in a single transaction.
BEGIN;
DO $test$
DECLARE
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  s uuid := gen_random_uuid();
  topics text[] := ARRAY['chat','workout','diet','mental'];
  keys text[] := ARRAY['fitcore_chat_v5','fitcore_workout_chat_v2','fitcore_diet_chat_v2','fitcore_mental_chat_v2'];
BEGIN
  IF has_function_privilege('anon','public.fitcore_clear_chat(text)','EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected anonymous access';
  END IF;
  INSERT INTO auth.users(id, raw_app_meta_data) VALUES
    (a,'{"provider":"google"}'), (b,'{"provider":"google"}');
  INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES (s,a,now(),now());
  INSERT INTO public.account_page_state(user_id,key,value)
    VALUES (a,'fitcore_theme_v1','dark'),(b,'fitcore_chat_v5','[]');
  INSERT INTO public.messages(user_id,page,role,content) VALUES (b,'chat','user','untouched');
  FOR i IN 1..4 LOOP
    INSERT INTO public.account_page_state(user_id,key,value) VALUES (a,keys[i],'[{"role":"user","content":"test"}]');
    -- Wellness deliberately has a legacy copy only.
    IF i < 4 THEN
      INSERT INTO public.messages(user_id,page,role,content) VALUES (a,topics[i],'user','sample');
    END IF;
  END LOOP;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims',jsonb_build_object(
    'sub',a,'role','authenticated','session_id',s,'app_metadata',jsonb_build_object('provider','google'),
    'amr',jsonb_build_array(jsonb_build_object('method','oauth')))::text,true);
  BEGIN
    PERFORM public.fitcore_clear_chat('fitcore_theme_v1');
    RAISE EXCEPTION 'Invalid topic accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  FOR i IN 1..4 LOOP
    IF public.fitcore_clear_chat(topics[i]) IS NOT TRUE THEN RAISE EXCEPTION 'Missing confirmation'; END IF;
    PERFORM public.fitcore_clear_chat(topics[i]); -- Retry after a lost response.
    IF EXISTS (SELECT FROM public.messages WHERE user_id=a AND page=topics[i])
       OR EXISTS (SELECT FROM public.account_page_state WHERE user_id=a AND key=keys[i])
       OR (SELECT count(*) FROM public.messages WHERE user_id=a) <> greatest(3-i,0)
       OR (SELECT count(*) FROM public.account_page_state WHERE user_id=a) <> 5-i
    THEN RAISE EXCEPTION 'Unexpected state for topic %',topics[i]; END IF;
  END LOOP;
  RESET ROLE;
  IF EXISTS (SELECT FROM public.messages WHERE user_id=a)
     OR EXISTS (SELECT FROM public.account_page_state WHERE user_id=a AND key=ANY(keys))
     OR NOT EXISTS (SELECT FROM public.account_page_state WHERE user_id=a AND key='fitcore_theme_v1')
     OR NOT EXISTS (SELECT FROM public.messages WHERE user_id=b AND page='chat')
     OR NOT EXISTS (SELECT FROM public.account_page_state WHERE user_id=b AND key='fitcore_chat_v5')
  THEN RAISE EXCEPTION 'Incomplete clear or data isolation failure'; END IF;
END;
$test$;
SELECT 'All four topics cleared. Unrelated settings and second account preserved.' AS result;
ROLLBACK;
