"""Offline checks of the authenticated nutrition lookup and the actual Coach prompt."""
import json
import unittest
from unittest.mock import Mock, patch

import httpx
from postgrest.utils import SyncClient

import app


class CoachTargetTests(unittest.TestCase):
    uid = "00000000-0000-4000-8000-000000000016"
    custom_key = "fitcore_macro_targets_v1"
    plan_key = "fitcore_meal_plan_v1"

    def setUp(self):
        self.profile = {"goal": "cut", "diet": "vegan"}
        self.plan = dict(self.profile, calories=2130, protein=103, carbs=250, fat=80,
                         meals=[{"name": "private recipe", "portions": ["private ingredient"]}] * 4)
        self.saved = {self.plan_key: json.dumps(self.plan)}
        self.lookups = []

        def read_state(request):
            self.lookups.append(request.url)
            rows = [{"key": key, "value": value} for key, value in self.saved.items()]
            return httpx.Response(200, json=rows)

        def session(base_url, headers, timeout, verify=True):
            return SyncClient(base_url=base_url, headers=headers, transport=httpx.MockTransport(read_state))

        self.enterContext(patch.object(app.SyncPostgrestClient, "create_session", staticmethod(session)))
        self.enterContext(app.app.test_request_context("/chat", method="POST"))
        app.g.database = app.SyncPostgrestClient("https://database.example.test/rest/v1", headers={})
        app.g.user_id = self.uid
        self.enterContext(patch.object(app, "get_profile", return_value=self.profile))
        self.enterContext(patch.object(app, "save_message"))
        self.model = Mock()
        self.model.chat.completions.create.return_value.choices = [Mock(message=Mock(content="OK"))]
        self.enterContext(patch.object(app, "groq_client", self.model))

    def prompt(self, page="diet"):
        app.g.payload = {"page": page, "message": "My targets?", "history": [],
                         "user_id": "other", "targets": {"calories": 9942}}
        self.assertEqual(app.chat().status_code, 200)
        messages = self.model.chat.completions.create.call_args.kwargs["messages"]
        self.assertNotIn("Mifflin", messages[0]["content"])
        return messages[-1]["content"]

    def test_nutrition_and_general_use_only_the_verified_members_totals(self):
        for page in ("chat", "diet"):
            prompt = self.prompt(page)
            self.assertIn("(meal plan): 2130 kcal, 103 g protein, 250 g carbs, 80 g fat", prompt)
            self.assertNotIn("private", prompt)
            self.assertNotIn("9942", prompt)
            url = self.lookups[-1]
            self.assertEqual(url.path, "/rest/v1/account_page_state")
            self.assertEqual(url.params["user_id"], "eq." + self.uid)
            self.assertEqual(url.params["key"], f"in.({self.custom_key},{self.plan_key})")

    def test_custom_targets_replace_the_whole_menu_even_when_partial(self):
        self.saved[self.custom_key] = json.dumps({"calories": 2210, "protein": 110.5, "fat": 0})
        prompt = self.prompt()
        self.assertIn("(custom): 2210 kcal, 110.5 g protein", prompt)
        self.assertNotIn("g carbs", prompt)
        self.assertNotIn("g fat", prompt)
        self.assertNotIn("2130", prompt)
        del self.saved[self.custom_key]
        self.assertIn("2130 kcal", self.prompt())

    def test_invalid_or_empty_override_does_not_inject_content_or_reactivate_menu(self):
        for value in ("{}", "invalid", "null", "[]", '{"protein": -1, "calories": 0}',
                      '{"carbs": "unsafe text", "fat": true, "calories": 1e400, "protein": 100000}'):
            self.saved[self.custom_key] = value
            prompt = self.prompt()
            self.assertNotIn("daily targets", prompt)
            self.assertNotIn("unsafe text", prompt)

    def test_missing_skipped_incomplete_or_stale_plans_are_ignored(self):
        self.saved.clear()
        self.assertNotIn("daily targets", self.prompt())
        for changed in ({"goal": "bulk"}, {"diet": "mixed"}, {"meals": []}, {"meals": [{}] * 4}):
            self.saved[self.plan_key] = json.dumps(self.plan | changed)
            self.assertNotIn("daily targets", self.prompt())
        self.profile["diet"] = ""
        self.saved[self.plan_key] = json.dumps(self.plan | {"diet": ""})
        self.assertNotIn("daily targets", self.prompt())
        self.saved[self.custom_key] = json.dumps({"calories": 2200})
        self.assertIn("(custom): 2200 kcal", self.prompt())

    def test_workout_and_wellness_do_not_query_or_share_targets(self):
        for page in ("workout", "mental"):
            self.assertNotIn("daily targets", self.prompt(page))
        self.assertEqual(self.lookups, [])
