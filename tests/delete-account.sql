-- Ephemeral fixtures. Deliberately rolled back even on success.
BEGIN;
DO $test$
DECLARE
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  s uuid := gen_random_uuid();
  claims jsonb;
BEGIN
  INSERT INTO auth.users (id, raw_app_meta_data) VALUES
    (a, '{"provider":"google"}'), (b, '{"provider":"google"}');
  INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES (s,a,now(),now());
  INSERT INTO public.account_page_state(user_id,key,value) VALUES
    (a,'fitcore_meal_plan_v1','{}'),(b,'fitcore_meal_plan_v1','{}');
  INSERT INTO public.user_profile(user_id) VALUES (a);
  INSERT INTO public.journal(user_id,date,text) VALUES (a,current_date,'test');
  INSERT INTO public.mood_log(user_id,date,score) VALUES (a,current_date,4);
  INSERT INTO public.progress(user_id,date) VALUES (a,current_date);
  INSERT INTO public.food_log(user_id,date,name) VALUES (a,current_date,'test');
  INSERT INTO public.water_log(user_id,date) VALUES (a,current_date);
  INSERT INTO public.macro_targets(user_id) VALUES (a);
  INSERT INTO public.tasks(user_id,date,task_text) VALUES (a,current_date,'test');
  INSERT INTO public.messages(user_id,role,content) VALUES (a,'user','test');
  INSERT INTO public.workout_plans(user_id,plan_json) VALUES (a,'{}');
  IF has_function_privilege('anon','public.fitcore_delete_account(text,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'anonymous permission';
  END IF;
  claims := jsonb_build_object('sub',a,'role','authenticated','session_id',s,'app_metadata',
    jsonb_build_object('provider','google'),'amr',jsonb_build_array(jsonb_build_object('method','oauth')));
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims',claims::text,true);
  BEGIN
    PERFORM public.fitcore_delete_account('DELETE',b);
    RAISE EXCEPTION 'wrong account allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.fitcore_delete_account('delete',a);
    RAISE EXCEPTION 'incorrect text allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claims',(claims - 'session_id')::text,true);
  BEGIN
    PERFORM public.fitcore_delete_account('DELETE',a);
    RAISE EXCEPTION 'inactive session allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claims',(claims - 'amr')::text,true);
  BEGIN
    PERFORM public.fitcore_delete_account('DELETE',a);
    RAISE EXCEPTION 'non-Google sign-in allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claims',claims::text,true);
  IF public.fitcore_delete_account('DELETE',a) IS NOT TRUE THEN RAISE EXCEPTION 'delete failed'; END IF;
  RESET ROLE;
  IF EXISTS (SELECT FROM auth.users WHERE id=a) OR EXISTS (SELECT FROM auth.sessions WHERE user_id=a)
     OR EXISTS (SELECT FROM public.users WHERE id=a) OR EXISTS (SELECT FROM public.account_page_state WHERE user_id=a)
     OR EXISTS (SELECT FROM public.messages WHERE user_id=a) OR EXISTS (SELECT FROM public.mood_log WHERE user_id=a)
     OR EXISTS (SELECT FROM public.journal WHERE user_id=a) OR EXISTS (SELECT FROM public.progress WHERE user_id=a)
     OR EXISTS (SELECT FROM public.macro_targets WHERE user_id=a) OR EXISTS (SELECT FROM public.food_log WHERE user_id=a)
     OR EXISTS (SELECT FROM public.water_log WHERE user_id=a) OR EXISTS (SELECT FROM public.tasks WHERE user_id=a)
     OR EXISTS (SELECT FROM public.workout_plans WHERE user_id=a) OR EXISTS (SELECT FROM public.user_profile WHERE user_id=a)
     OR NOT EXISTS (SELECT FROM auth.users WHERE id=b) OR NOT EXISTS (SELECT FROM public.account_page_state WHERE user_id=b)
  THEN RAISE EXCEPTION 'account isolation or incomplete deletion'; END IF;
END;
$test$;
SELECT '12 tables, session and Auth removed. Second account intact.' AS result;
ROLLBACK;
