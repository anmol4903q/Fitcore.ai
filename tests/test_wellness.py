"""Offline checks of the Flask routes and the pinned PostgREST request builder."""
import base64
import json
import unittest
from unittest.mock import patch

import httpx
from postgrest.utils import SyncClient

import app


class WellnessTests(unittest.TestCase):
    owner = "00000000-0000-4000-8000-000000000098"
    date = "2026-12-21"

    def setUp(self):
        self.requests = []
        self.responses = []
        user = {"id": self.owner, "app_metadata": {"provider": "google"}}
        claims = {"sub": self.owner, "app_metadata": user["app_metadata"], "amr": [{"method": "oauth"}]}
        token = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
        self.headers = {"Authorization": "Bearer synthetic." + token + ".test"}

        def respond(request):
            self.requests.append(request)
            return self.responses.pop(0)

        def database_session(base_url, headers, timeout, verify=True):
            return SyncClient(base_url=base_url, headers=headers, transport=httpx.MockTransport(respond))

        auth = httpx.Client(transport=httpx.MockTransport(lambda req: httpx.Response(200, json=user)))
        self.addCleanup(auth.close)
        self.enterContext(patch.multiple(
            app, SUPABASE_URL="https://database.example.test", SUPABASE_KEY="test-public", auth_http=auth
        ))
        self.enterContext(patch.object(app.SyncPostgrestClient, "create_session", staticmethod(database_session)))
        self.client = app.app.test_client()

    def test_writes_use_verified_owner_and_local_date(self):
        for route, table, payload in [
            ("/mood", "mood_log", {"score": 4, "label": "Good", "emoji": "🙂", "note": "Evening walk"}),
            ("/journal", "journal", {"text": "O'Brien's <notes>\nSecond line.", "mood": "Good"}),
            ("/progress", "progress", {"weight": 72.3, "workout_done": True}),
        ]:
            with self.subTest(route=route):
                self.responses.append(httpx.Response(201, json=[{"id": 37, "date": self.date}]))
                response = self.client.post(route, headers=self.headers, json={
                    "user_id": "untrusted", "date": self.date, **payload
                })
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json, {"status": "saved", "date": self.date})
                request = self.requests[-1]
                self.assertEqual(request.method, "POST")
                self.assertEqual(request.url.path, "/rest/v1/" + table)
                self.assertEqual(request.headers["authorization"], self.headers["Authorization"])
                self.assertIn("return=representation", request.headers["prefer"])
                data = json.loads(request.content)
                if table == "journal":
                    self.assertNotIn("on_conflict", request.url.params)
                    self.assertTrue(data.pop("created_at"))
                else:
                    self.assertEqual(request.url.params["on_conflict"], "user_id,date")
                    self.assertIn("resolution=merge-duplicates", request.headers["prefer"])
                self.assertEqual(data, {"user_id": self.owner, "date": self.date, **payload})

    def test_history_scope_order_and_bounded_limits(self):
        rows = [{"date": "2026-12-21"}, {"date": "2026-12-20"}]
        for route, key, limit, order in [
            ("/mood?limit=500", "mood_log", "365", "date.desc"),
            ("/journal?limit=invalid", "entries", "20", "created_at.desc,id.desc"),
            ("/progress?limit=0", "progress", "1", "date.desc"),
            ("/progress?limit=365", "progress", "365", "date.desc"),
        ]:
            with self.subTest(route=route):
                batch = rows[:int(limit)]
                self.responses.append(httpx.Response(200, json=batch))
                response = self.client.get(route, headers=self.headers)
                self.assertEqual(response.json[key], batch[::-1] if key == "progress" else batch)
                self.assertTrue(response.cache_control.no_store)
                params = self.requests[-1].url.params
                self.assertEqual(params["user_id"], "eq." + self.owner)
                self.assertEqual(params["limit"], limit)
                self.assertEqual(params["order"], order)
                self.assertNotIn("*", params["select"])
                self.assertNotIn("user_id", params["select"])

    def test_older_wellness_entries_are_loaded_by_page(self):
        for route in ("/journal", "/mood"):
            self.responses.append(httpx.Response(200, json=[]))
            result = self.client.get(route + "?offset=30&limit=30", headers=self.headers)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(self.requests[-1].url.params["offset"], "30")
            self.assertEqual(self.requests[-1].url.params["limit"], "30")

    def test_empty_write_or_storage_error_never_reports_success(self):
        for route, body in [("/journal", {"text": "test"}), ("/mood", {"score": 3}), ("/progress", {"weight": 69})]:
            with self.subTest(route=route):
                self.responses.extend([httpx.Response(201, json=[]), httpx.Response(503, json={
                    "code": "TEST", "message": "private diagnostic", "details": "entry", "hint": ""
                })])
                result = self.client.post(route, headers=self.headers, json=body)
                self.assertEqual(result.status_code, 503)
                self.assertNotIn("status", result.json)
                with self.assertLogs("fitcore", level="ERROR") as logs:
                    failed = self.client.get(route, headers=self.headers)
                self.assertEqual(failed.status_code, 503)
                self.assertNotIn("private diagnostic", str(logs.output) + failed.get_data(as_text=True))

    def test_invalid_payloads_do_not_write(self):
        for route, body in [
            ("/journal", {"text": " \n"}), ("/journal", {"text": "a" * 24001}),
            ("/journal", {"text": "note", "mood": "x" * 101}),
            ("/mood", {"score": True}), ("/mood", {"score": 6}), ("/mood", {"score": 0}),
            ("/mood", {"score": 3, "note": "a" * 2001}), ("/mood", {"score": 3, "date": "2026-02-29"}),
            ("/progress", {"weight": 0.045}), ("/progress", {"weight": 70, "workout_done": "false"}),
        ]:
            with self.subTest(route=route):
                self.assertEqual(self.client.post(route, json=body, headers=self.headers).status_code, 400)
        self.assertEqual(self.requests, [])

    def test_history_includes_recent_workout_across_database_page_boundary(self):
        first = {"date": "2026-12-20", "day_type": "general", "week_number": 51, "completed": True}
        last = {"date": self.date, "day_type": "legs", "week_number": 52, "completed": True}
        self.responses.extend([
            httpx.Response(206, headers={"Content-Range": "0-1/3"}, json=[dict(first, id=2), dict(last, id=8)]),
            httpx.Response(200, json=[dict(last, id=15)]),
        ])
        result = self.client.get("/tasks/history", headers=self.headers)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(len(self.requests), 2)
        self.assertEqual(self.requests[-1].url.params["id"], "gt.8")
        for request in self.requests:
            self.assertEqual(request.url.params["user_id"], "eq." + self.owner)
            self.assertNotIn("task_text", request.url.params["select"])
        self.assertEqual(result.json["by_date"][-1], {"date": self.date, "done": 2, "total": 2, "pct": 100})
        self.assertEqual(result.json["weekly_days"][-1]["done"], 2)
        self.assertEqual(result.json["by_day_type"][-1]["total_tasks"], 2)


if __name__ == "__main__":
    unittest.main()
