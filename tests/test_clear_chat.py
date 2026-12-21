"""Check the clear-chat endpoint with the pinned PostgREST client, entirely offline."""
import base64
import json
import unittest
from unittest.mock import patch

import httpx
from postgrest.utils import SyncClient

import app


class ClearChatTests(unittest.TestCase):
    def setUp(self):
        uid = "00000000-0000-4000-8000-000000000099"
        user = {"id": uid, "app_metadata": {"provider": "google"}}
        claims = {"sub": uid, "app_metadata": user["app_metadata"], "amr": [{"method": "oauth"}]}
        token = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
        self.headers = {"Authorization": "Bearer synthetic." + token + ".test"}
        self.requests = []
        self.responses = []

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

    def test_clear_calls_only_one_rpc_with_verified_session_and_topic(self):
        for topic in app.CHAT_PAGES:
            self.responses.append(httpx.Response(200, json=True))
            response = self.client.post("/clear", headers=self.headers, json={
                "page": topic, "user_id": "other", "key": "fitcore_theme_v1"
            })
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json, {"status": "cleared"})
            request = self.requests[-1]
            self.assertEqual(request.method, "POST")
            self.assertEqual(request.url.path, "/rest/v1/rpc/fitcore_clear_chat")
            self.assertEqual(request.headers["authorization"], self.headers["Authorization"])
            self.assertEqual(json.loads(request.content), {"p_page": topic})
        self.assertEqual(len(self.requests), len(app.CHAT_PAGES))

    def test_clear_requires_valid_topic(self):
        for page in ["fitcore_theme_v1", "all", "", None]:
            response = self.client.post("/clear", headers=self.headers, json={"page": page})
            self.assertEqual(response.status_code, 400)
        self.assertEqual(self.requests, [])

    def test_clear_never_claims_success_on_missing_or_failed_rpc(self):
        self.responses.extend([httpx.Response(200, json=False), httpx.Response(204),
                               httpx.Response(404, json={"code": "PGRST202", "message": "private detail"})])
        with self.assertLogs("fitcore"):
            for _ in range(3):
                response = self.client.post("/clear", headers=self.headers, json={"page": "chat"})
                self.assertEqual(response.status_code, 503)
                self.assertNotIn("private detail", response.get_data(as_text=True))
        self.assertEqual(len(self.requests), 3)
