import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import httpx

import app as service


class SessionTests(unittest.TestCase):
    def setUp(self):
        self.user_id = "00000000-0000-4000-8000-000000000001"
        self.identity = {
            "id": self.user_id,
            "email": "member@example.test",
            "app_metadata": {"provider": "email"},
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

    def test_public_health_does_not_open_a_database(self):
        self.assertEqual(self.client.get("/health").status_code, 200)
        self.assertEqual(self.auth_calls[0].url.path, "/auth/v1/health")
        self.assertEqual(self.databases, [])

    def test_sessions_are_verified_and_use_separate_database_credentials(self):
        for suffix in (1, 2):
            self.identity["id"] = f"00000000-0000-4000-8000-{suffix:012d}"
            token = f"Bearer synthetic-session-{suffix}"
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
            self.assertEqual(write.args[0]["email"], self.identity["email"])
            self.assertEqual(write.kwargs, {"on_conflict": "id"})
            db.aclose.assert_called_once_with()
        self.assertEqual(len(self.databases), 2)
        self.assertIsNot(self.databases[0][2], self.databases[1][2])

    def test_profile_save_reports_storage_failure_and_allows_retry(self):
        database = Mock()
        write = database.table.return_value.upsert
        write.return_value.execute.side_effect = [httpx.ConnectError("database unavailable"), None]
        headers = {"Authorization": "Bearer synthetic"}
        profile = {"nickname": "Member"}
        with patch.object(service, "SyncPostgrestClient", return_value=database):
            for status in (503, 200):
                response = self.client.post("/profile/save", json={"profile": profile}, headers=headers)
                self.assertEqual(response.status_code, status)
                self.assertEqual(response.get_json().get("status") == "saved", status == 200)
        write.assert_called_with({"user_id": self.user_id, "profile_data": profile}, on_conflict="user_id")

    def test_missing_profile_cannot_overwrite_saved_data(self):
        response = self.client.post("/profile/save", json={}, headers={"Authorization": "Bearer synthetic"})
        self.assertEqual(response.status_code, 400)
        self.databases[-1][2].table.assert_not_called()

    def test_profile_query_is_scoped_to_verified_identity(self):
        scoped_db = Mock()
        query = scoped_db.table.return_value.select.return_value.eq
        query.return_value.single.return_value.execute.return_value = SimpleNamespace(
            data={"profile_data": {"nickname": "Member"}}
        )
        with patch.object(service, "SyncPostgrestClient", return_value=scoped_db):
            response = self.client.get("/profile/load", headers={"Authorization": "Bearer synthetic"})
        self.assertEqual(response.get_json(), {"profile": {"nickname": "Member"}})
        query.assert_called_once_with("user_id", self.user_id)

    def test_auth_failure_does_not_open_a_database(self):
        for auth_status, expected in ((401, 401), (503, 503)):
            with self.subTest(auth_status=auth_status):
                self.auth_status = auth_status
                response = self.client.get("/profile/load", headers={"Authorization": "Bearer synthetic"})
                self.assertEqual(response.status_code, expected)
        self.assertEqual(self.databases, [])


if __name__ == "__main__":
    unittest.main()
