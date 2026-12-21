import os
import unittest
from unittest.mock import patch
from werkzeug.test import Client

import app
import preview


class PreviewTests(unittest.TestCase):
    env = {
        "SUPABASE_URL": preview.PREVIEW_PROJECT,
        "SUPABASE_ANON_KEY": "sb_publishable_example",
        "RENDER_EXTERNAL_URL": "https://fitcore-preview-test.onrender.com",
        "GROQ_API_KEY": "synthetic-server-only",
    }

    def test_coach_serializes_the_preview_model_and_budget(self):
        import httpx
        import json

        def respond(request):
            data = json.loads(request.content)
            self.assertEqual(data["model"], "openai/gpt-oss-20b")
            self.assertEqual(data["max_completion_tokens"], 2600)
            self.assertNotIn("max_tokens", data)
            self.assertFalse(data["include_reasoning"])
            return httpx.Response(200, json={"choices": [{"message": {"content": "Test response"}}]})

        with httpx.Client(transport=httpx.MockTransport(respond)) as client:
            model = app.Groq(api_key="test-only", http_client=client, max_retries=0)
            result = model.chat.completions.create(
                messages=[{"role": "user", "content": "Test request"}], **app.completion_options(2600)
            )
            self.assertEqual(result.choices[0].message.content, "Test response")

    def test_missing_or_production_settings_are_rejected(self):
        for change in [
            {"SUPABASE_ANON_KEY": ""}, {"SUPABASE_ANON_KEY": "sb_secret_test"},
            {"SUPABASE_URL": app.default_project},
            {"RENDER_EXTERNAL_URL": "https://fitcore-backend-ib8k.onrender.com"},
            {"RENDER_EXTERNAL_URL": "https://fitcore-preview.onrender.com.example.org"},
        ]:
            with self.subTest(keys=list(change)), self.assertRaises(RuntimeError):
                preview.settings(self.env | change)

    def test_public_policy_and_preview_describe_their_own_hosts(self):
        public = (preview.ROOT / "policy.html").read_text(encoding="utf-8")
        self.assertIn("GitHub Pages", public)
        self.assertIn("Render hosts its API", public)
        self.assertNotIn("preview", public.lower())
        self.assertNotIn("sample fitness data", public)
        with patch.dict(os.environ, self.env, clear=True), patch.multiple(
            app, SUPABASE_URL=preview.PREVIEW_PROJECT, SUPABASE_KEY=self.env["SUPABASE_ANON_KEY"],
            ALLOWED_ORIGINS=set()
        ):
            hosted = Client(preview.build()).get("/policy.html").get_data(as_text=True)
        self.assertIn("Use sample fitness data", hosted)
        self.assertIn("Render hosts this preview", hosted)
        self.assertNotIn("GitHub Pages", hosted)
        for policy in (public, hosted):
            self.assertIn("General and Nutrition chats", policy)
            self.assertIn("copies saved by earlier versions", policy)
            self.assertIn("policy version you accepted", policy)

    def test_separate_api_config_and_public_assets(self):
        with patch.dict(os.environ, self.env, clear=True), patch.multiple(
            app, SUPABASE_URL=preview.PREVIEW_PROJECT, SUPABASE_KEY=self.env["SUPABASE_ANON_KEY"],
            ALLOWED_ORIGINS=set()
        ):
            client = Client(preview.build())
            with patch.object(app.auth_http, 'get') as get:
                get.return_value.json.return_value = {"external": {"google": True}}
                self.assertTrue(client.get("/public-config.json").json["googleEnabled"])
                get.return_value.json.return_value = {"external": {"google": False}}
                cfg = client.get("/public-config.json").json
            self.assertEqual(cfg["backendUrl"], self.env["RENDER_EXTERNAL_URL"] + "/api")
            self.assertEqual(cfg["supabaseUrl"], preview.PREVIEW_PROJECT)
            self.assertNotIn(self.env["GROQ_API_KEY"], str(cfg))
            self.assertFalse(cfg["googleEnabled"])
            for page in ["", *preview.SCREENS]:
                response = client.get("/" + page)
                self.assertEqual(response.status_code, 200)
                text = response.get_data(as_text=True)
                self.assertIn(preview.PREVIEW_PROJECT, text)
                self.assertNotIn(app.default_project, text)
                self.assertNotIn("fitcore-backend-ib8k", text)
                self.assertNotIn(self.env["GROQ_API_KEY"], text)
                self.assertIn("noindex", response.headers["X-Robots-Tag"])
                self.assertIn('<link rel="icon" href="logo.png">', text)
            for script in ["coach-format.js", "fitcore-menu.js", "nutrition.js"]:
                with client.get("/" + script) as response:
                    self.assertEqual(response.status_code, 200)
                    self.assertIn("javascript", response.mimetype)
            for asset in ["logo.png", "fitcore-light.png", "fitcore-dark.png",
                          "loader-dark.gif", "loader-light.gif", "Fitcore-Preview.png"]:
                response = client.get("/" + asset)
                try:
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.mimetype, "image/" + asset.split(".")[-1])
                    self.assertIn(response.data[:4], [b"GIF8", b"\x89PNG"])
                finally:
                    response.close()
            for path in ["app.py", "preview.py", "schema.sql", "tests/test_sessions.py", ".git/config", ".env"]:
                self.assertEqual(client.get("/" + path).status_code, 404)
            self.assertEqual(client.get("/api/profile/load").status_code, 401)
            self.assertEqual(client.get("/api/profile/load", headers={
                "Origin": "https://anmol4903q.github.io"
            }).status_code, 403)
            self.assertEqual(client.get("/api/profile/load", headers={
                "Origin": self.env["RENDER_EXTERNAL_URL"]
            }).status_code, 401)
