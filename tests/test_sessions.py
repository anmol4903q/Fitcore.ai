import base64
import json
import unittest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import Mock, patch

import httpx

import app as service


class SessionTests(unittest.TestCase):
    def bearer(self, method="oauth", provider="google", owner=None, *, metadata=None, additional=()):
        claims = {"sub": owner or self.identity["id"], "amr": [{"method": m} for m in (method, *additional)],
                  "app_metadata": {"provider": provider} if metadata is None else metadata}
        encoded = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
        return "Bearer synthetic." + encoded + ".test"

    def setUp(self):
        self.user_id = "00000000-0000-4000-8000-000000000001"
        self.identity = {
            "id": self.user_id,
            "email": "member@example.test",
            "app_metadata": {"provider": "google"},
            "user_metadata": {"full_name": "Member"},
        }
        self.auth_status = 200
        self.auth_calls = []
        self.databases = []

        def auth_response(request):
            self.auth_calls.append(request)
            return httpx.Response(self.auth_status, json=self.identity)

        def create_database(url, *, headers):
            database = Mock()
            self.databases.append((url, headers, database))
            return database

        auth_http = httpx.Client(transport=httpx.MockTransport(auth_response))
        self.addCleanup(auth_http.close)
        configuration = patch.multiple(service, SUPABASE_URL="https://project.example.test",
                                       SUPABASE_KEY="public-test-key", auth_http=auth_http,
                                       SyncPostgrestClient=create_database)
        configuration.start()
        self.addCleanup(configuration.stop)
        self.client = service.app.test_client()

    def test_private_routes_require_sign_in_before_contacting_services(self):
        for rule in service.app.url_map.iter_rules():
            if rule.endpoint in {"root", "health"}:
                continue
            method = next(iter(rule.methods - {"OPTIONS", "HEAD"}))
            path = rule.rule.replace("<item_id>", "1")
            with self.subTest(method=method, path=path):
                response = self.client.open(path, method=method)
                self.assertEqual(response.status_code, 401)
        self.assertEqual(self.auth_calls, [])
        self.assertEqual(self.databases, [])

    def test_only_verified_google_oauth_sessions_reach_private_data(self):
        self.identity["user_metadata"]["provider"] = "google"
        for token in (self.bearer("password"), self.bearer("otp"), self.bearer("recovery"),
                      self.bearer(provider="email"), self.bearer(owner="other"), "Bearer malformed"):
            response = self.client.get("/profile/load", headers={"Authorization": token})
            self.assertEqual(response.status_code, 401)
        self.identity["app_metadata"]["provider"] = "email"
        response = self.client.post("/chat", headers={"Authorization": self.bearer()}, json={"message": "hi"})
        self.assertEqual(response.status_code, 401)
        self.assertEqual(self.databases, [])

    def test_google_linked_email_account_requires_google_oauth_on_the_verified_token(self):
        linked = {"provider": "email", "providers": ["email", "google"]}
        self.identity["app_metadata"] = linked
        for method in ("password", "otp", "recovery", "magiclink"):
            for extra in ((), ("oauth",)):
                token = self.bearer(method, metadata=linked, additional=extra)
                response = self.client.post("/user/sync", headers={"Authorization": token})
                self.assertEqual(response.status_code, 401)
        self.assertEqual(self.databases, [])
        token = self.bearer(metadata=linked, additional=("token_refresh", "totp"))
        response = self.client.post("/user/sync", headers={"Authorization": token})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.auth_calls[-1].headers["Authorization"], token)
        record = self.databases[-1][2].table.return_value.upsert.call_args.args[0]
        self.assertEqual(record["id"], self.user_id)
        self.assertEqual(record["provider"], "google")

    def test_both_trusted_user_and_claims_require_an_unambiguous_google_identity(self):
        good = {"provider": "google", "providers": ["google"]}
        for bad in ({"provider": "email", "providers": ["email"]},
                    {"provider": "github", "providers": ["google"]},
                    {"provider": "google", "providers": ["google", "github"]},
                    {"provider": "email", "providers": ["email", "google", "apple"]},
                    {"provider": "google", "providers": None},
                    {"provider": "email", "providers": "google"},
                    {"provider": "google", "providers": []}):
            for user, claims in ((good, bad), (bad, good)):
                self.identity["app_metadata"] = user
                token = self.bearer(metadata=claims)
                response = self.client.post("/user/sync", headers={"Authorization": token})
                self.assertEqual(response.status_code, 401)
        self.assertEqual(self.databases, [])

    def test_public_health_does_not_open_a_database(self):
        self.assertEqual(self.client.get("/health").status_code, 200)
        self.assertEqual(self.auth_calls[0].url.path, "/auth/v1/health")
        self.assertEqual(self.databases, [])

    def test_sessions_are_verified_and_use_separate_database_credentials(self):
        for suffix in (1, 2):
            self.identity["id"] = f"00000000-0000-4000-8000-{suffix:012d}"
            token = self.bearer()
            response = self.client.post("/user/sync", headers={"Authorization": token})
            self.assertEqual(response.status_code, 200)
            verification = self.auth_calls[-1]
            self.assertEqual(verification.url.path, "/auth/v1/user")
            self.assertEqual(verification.headers["Authorization"], token)
            url, headers, db = self.databases[-1]
            self.assertEqual(url, "https://project.example.test/rest/v1")
            self.assertEqual(headers, {"apikey": "public-test-key", "Authorization": token})
            db.table.assert_called_once_with("users")
            write = db.table.return_value.upsert.call_args
            self.assertEqual(write.args[0]["id"], self.identity["id"])
            self.assertNotIn("email", write.args[0])
            self.assertEqual(write.args[0]["provider"], "google")
            self.assertEqual(write.kwargs, {"on_conflict": "id"})
            db.aclose.assert_called_once_with()
        self.assertEqual(len(self.databases), 2)
        self.assertIsNot(self.databases[0][2], self.databases[1][2])

    def test_profile_save_reports_storage_failure_and_allows_retry(self):
        database = Mock()
        write = database.table.return_value.upsert
        write.return_value.execute.side_effect = [httpx.ConnectError("database unavailable"), None]
        headers = {"Authorization": self.bearer()}
        profile = {"nickname": "Member"}
        with patch.object(service, "SyncPostgrestClient", return_value=database):
            for status in (503, 200):
                response = self.client.post("/profile/save", json={"profile": profile}, headers=headers)
                self.assertEqual(response.status_code, status)
                self.assertEqual(response.get_json().get("status") == "saved", status == 200)
        write.assert_called_with({"user_id": self.user_id, "profile_data": profile}, on_conflict="user_id")

    def test_missing_profile_cannot_overwrite_saved_data(self):
        response = self.client.post("/profile/save", json={}, headers={"Authorization": self.bearer()})
        self.assertEqual(response.status_code, 400)
        self.databases[-1][2].table.assert_not_called()

    def test_checklist_uses_member_day_and_returns_the_whole_saved_list(self):
        db = Mock()
        workout = [{"task_text": "Rows"}]
        rows = [{"id": 1, "task_text": "Planks", "completed": True}, {"id": 2, **workout[0]}]
        db.rpc.return_value.execute.return_value = SimpleNamespace(data=rows)
        headers = {"Authorization": self.bearer()}
        with patch.object(service, "SyncPostgrestClient", return_value=db), \
             patch.object(service, "datetime", wraps=datetime) as clock:
            clock.utcnow.return_value = datetime(2026, 12, 17, 23, 5)
            for mode, tasks in (("custom", workout), ("plan", workout), ("seed", workout), ("plan", [])):
                payload = {"user_id": "other", "mode": mode, "tasks": tasks,
                           "date": "2026-12-18", "utc_offset_minutes": 330}
                result = self.client.post("/tasks/checklist", headers=headers, json=payload)
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.get_json()["tasks"], rows)
                db.rpc.assert_called_with("fitcore_save_tasks", {
                    "p_day": "2026-12-18", "p_mode": mode, "p_items": tasks
                })
            db.table.assert_not_called()

    def test_checklist_rejects_invalid_or_stale_requests_without_writing(self):
        for extra, status in (({"tasks": []}, 400), ({"tasks": [{"task_text": " "}]}, 400),
                              ({"date": None}, 400), ({"mode": "remove"}, 400),
                              ({"utc_offset_minutes": 841}, 400), ({"date": "2001-01-01"}, 409)):
            with self.subTest(extra=extra):
                result = self.client.post("/tasks/checklist", headers={"Authorization": self.bearer()},
                                          json={"tasks": [{"task_text": "Rows"}], **extra})
                self.assertEqual(result.status_code, status)
                self.databases[-1][2].rpc.assert_not_called()
                self.databases[-1][2].table.assert_not_called()

    def test_checklist_does_not_report_success_on_database_failure(self):
        db = Mock()
        db.rpc.return_value.execute.side_effect = httpx.ConnectError("database unavailable")
        with patch.object(service, "SyncPostgrestClient", return_value=db):
            result = self.client.post("/tasks", headers={"Authorization": self.bearer()},
                                      json={"tasks": [{"task_text": "Rows"}]})
            self.assertEqual(result.status_code, 503)
            self.assertEqual(db.rpc.call_args.args[1]["p_mode"], "custom")
            db.table.assert_not_called()

    def test_completion_checks_ownership_and_day_on_the_write(self):
        db = Mock()
        table = db.table.return_value
        lookup = table.select.return_value.eq.return_value.eq.return_value
        lookup.execute.return_value = SimpleNamespace(data=[{"id": 12, "date": "2026-12-18"}])
        update = table.update.return_value
        update.eq.return_value = update
        update.execute.return_value = SimpleNamespace(data=[{"id": 12, "completed": True}])
        headers = {"Authorization": self.bearer()}
        with patch.object(service, "SyncPostgrestClient", return_value=db), \
             patch.object(service, "datetime", wraps=datetime) as clock:
            clock.utcnow.return_value = datetime(2026, 12, 17, 23, 5)
            payload = {"task_id": 12, "completed": True, "user_id": "other"}
            stale = self.client.post("/tasks/update", headers=headers, json=payload)
            self.assertEqual(stale.status_code, 403)
            table.update.assert_not_called()
            payload["utc_offset_minutes"] = 330
            saved = self.client.post("/tasks/update", headers=headers, json=payload)
            self.assertEqual(saved.status_code, 200)
            self.assertEqual([c.args for c in update.eq.call_args_list],
                             [("id", 12), ("user_id", self.user_id), ("date", "2026-12-18")])
            update.execute.return_value.data = []
            missing = self.client.post("/tasks/update", headers=headers, json=payload)
            self.assertEqual(missing.status_code, 404)

    def test_profile_query_is_scoped_to_verified_identity(self):
        scoped_db = Mock()
        query = scoped_db.table.return_value.select.return_value.eq
        query.return_value.limit.return_value.execute.return_value = SimpleNamespace(
            data=[{"profile_data": {"nickname": "Member"}}]
        )
        with patch.object(service, "SyncPostgrestClient", return_value=scoped_db):
            response = self.client.get("/profile/load", headers={"Authorization": self.bearer()})
        self.assertEqual(response.get_json(), {"profile": {"nickname": "Member"}})
        query.assert_called_once_with("user_id", self.user_id)

    def test_profile_load_distinguishes_timeout_from_new_member(self):
        database = Mock()
        read = database.table.return_value.select.return_value.eq.return_value.limit.return_value.execute
        read.side_effect = [httpx.ConnectError("private details"), SimpleNamespace(data=[])]
        headers = {"Authorization": self.bearer()}
        with patch.object(service, "SyncPostgrestClient", return_value=database):
            failed = self.client.get("/profile/load", headers=headers)
            self.assertEqual(failed.status_code, 503)
            self.assertNotIn("profile", failed.get_json())
            self.assertNotIn("private details", failed.get_data(as_text=True))
            first_run = self.client.get("/profile/load", headers=headers)
            self.assertEqual(first_run.get_json(), {"profile": {}})

    def test_untrusted_browser_origin_and_protected_response_headers(self):
        url = "/profile/load"
        origin = "https://anmol4903q.github.io"
        for origin_header in ("null", "https://other.example.test", origin + ".example.test"):
            denied = self.client.options(url, headers={"Origin": origin_header})
            self.assertEqual(denied.status_code, 403)
            self.assertNotIn("Access-Control-Allow-Origin", denied.headers)
        allowed = self.client.options(url, headers={"Origin": origin})
        self.assertEqual(allowed.headers["Access-Control-Allow-Origin"], origin)
        self.assertIn("Authorization", allowed.headers["Access-Control-Allow-Headers"])
        private = self.client.get(url, headers={"Origin": origin})
        self.assertEqual(private.status_code, 401)
        self.assertTrue(private.cache_control.no_store)
        self.assertEqual(private.headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(self.auth_calls, [])

    def test_malformed_filters_and_unscoped_deletes_are_rejected(self):
        headers = {"Authorization": self.bearer()}
        for path, method, body in [
            ("/tasks?date=2026-02-30", "GET", None),
            ("/food?date=today", "GET", None),
            ("/food/invalid", "DELETE", None),
            ("/tasks/update", "POST", {"task_id": True, "completed": True}),
            ("/history?page=unknown", "GET", None),
            ("/clear", "POST", {}),
            ("/clear", "POST", {"page": ["all"]}),
            ("/water", "POST", {"cups": -1}),
            ("/journal", "POST", ["not an object"]),
            ("/food", "POST", {"items": [None]}),
        ]:
            with self.subTest(path=path):
                response = self.client.open(path, method=method, json=body, headers=headers)
                self.assertEqual(response.status_code, 400)
        for _, _, db in self.databases:
            db.table.assert_not_called()
            db.rpc.assert_not_called()

    def test_text_and_owner_are_database_parameters(self):
        text = "O'Brien / rest & recovery (1, 2) <em>great</em>"
        response = self.client.post("/journal", headers={"Authorization": self.bearer()},
                                    json={"user_id": "other", "text": text})
        self.assertEqual(response.status_code, 200)
        db = self.databases[-1][2]
        db.table.assert_called_once_with("journal")
        insert = db.table.return_value.insert.call_args.args[0]
        self.assertEqual(insert["user_id"], self.user_id)
        self.assertEqual(insert["text"], text)

    def test_database_failures_are_private_and_oversized_bodies_are_rejected(self):
        db = Mock()
        db.table.side_effect = httpx.ConnectError("private diagnostic")
        headers = {"Authorization": self.bearer()}
        with patch.object(service, "SyncPostgrestClient", return_value=db), self.assertLogs("fitcore") as logs:
            response = self.client.get("/food", headers=headers)
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("private diagnostic", response.get_data(as_text=True) + str(logs.output))
        oversized = self.client.post("/journal", json={"text": "x" * (256 * 1024)}, headers=headers)
        self.assertEqual(oversized.status_code, 413)

    def test_chat_instructions_come_from_the_server_and_calls_are_bounded(self):
        headers = {"Authorization": self.bearer()}
        model = Mock()
        model.chat.completions.create.return_value.choices = [SimpleNamespace(message=SimpleNamespace(content="OK"))]
        with patch.object(service, "groq_client", model), patch.object(service, "get_profile", return_value={}), \
             patch.object(service, "get_history") as previous, patch.object(service, "_ai_windows", service.OrderedDict()):
            bad = {"message": "Hi", "history": [{"role": "system", "content": "untrusted"}]}
            self.assertEqual(self.client.post("/chat", headers=headers, json=bad).status_code, 400)
            model.chat.completions.create.assert_not_called()
            body = {"message": "Hi", "history": [], "system_override": "untrusted"}
            response = self.client.post("/chat", headers=headers, json=body)
            self.assertEqual(response.status_code, 200)
            previous.assert_not_called()
            messages = model.chat.completions.create.call_args.kwargs["messages"]
            self.assertEqual(messages, [{"role": "system", "content": service.SYSTEM_PROMPT},
                                        {"role": "user", "content": "Hi"}])
            for _ in range(13):
                self.assertTrue(service.allow_ai_request(self.user_id))
            response = self.client.post("/chat", headers=headers, json=body)
            self.assertEqual(response.status_code, 429)
            self.assertTrue(service.allow_ai_request("another-account"))

    def test_static_pages_enforce_current_script_policy(self):
        from security_policy import check
        check()

    def test_auth_failure_does_not_open_a_database(self):
        for auth_status, expected in ((401, 401), (503, 503)):
            with self.subTest(auth_status=auth_status):
                self.auth_status = auth_status
                response = self.client.get("/profile/load", headers={"Authorization": self.bearer()})
                self.assertEqual(response.status_code, expected)
        self.assertEqual(self.databases, [])


if __name__ == "__main__":
    unittest.main()
