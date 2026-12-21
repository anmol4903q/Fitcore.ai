"""Isolated Render entry point for Fitcore's review build."""
import os
import re
from pathlib import Path

import httpx
from flask import Flask, Response, abort, jsonify, request, send_from_directory
from werkzeug.middleware.dispatcher import DispatcherMiddleware

from security_policy import protected_page

ROOT = Path(__file__).resolve().parent
PREVIEW_PROJECT = "https://xoybetwxobzfqiwqmgcz.supabase.co"
SCREENS = frozenset({
    "app.html", "auth.html", "policy.html", "profile-setup.html", "index.html", "workout.html",
    "progress.html", "diet.html", "profile.html", "coach.html", "mental.html",
})
ASSETS = frozenset({
    "Fitcore-Preview.png", "logo.png", "mobile-nav.css", "fitcore.css",
    "fitcore-dark.png", "fitcore-light.png", "loader-dark.gif", "loader-light.gif",
    "account-state.js", "page-entry.js", "supabase-config.js", "auth-screen.js",
    "fitcore-app.js", "coach-format.js", "fitcore-menu.js", "nutrition.js", "fitcore-plans.js", "fitcore-ui.js", "setup-screen.js", "wellness.js",
})


def settings(env):
    origin = env.get("RENDER_EXTERNAL_URL", "").rstrip("/")
    if not re.fullmatch(r"https://fitcore-preview(?:-[a-z0-9-]+)?\.onrender\.com", origin):
        raise RuntimeError("Use the dedicated Fitcore preview service.")
    key = env.get("SUPABASE_ANON_KEY", "")
    if (env.get("SUPABASE_URL") != PREVIEW_PROJECT
            or not re.fullmatch(r"sb_publishable_[a-zA-Z0-9_-]+", key)):
        raise RuntimeError("Configure the preview project and its publishable key.")
    return {
        "backendUrl": origin + "/api",
        "supabaseUrl": PREVIEW_PROJECT,
        "supabaseAnonKey": key,
        "preview": True,
        "aiEnabled": bool(env.get("GROQ_API_KEY")),
    }


def build():
    config = settings(os.environ)
    origin = config["backendUrl"].removesuffix("/api")
    # Validate before importing the API. Never inherit the production fallback.
    import app as api
    if api.SUPABASE_URL != PREVIEW_PROJECT or api.SUPABASE_KEY != config["supabaseAnonKey"]:
        raise RuntimeError("Inconsistent preview API settings.")
    api.ALLOWED_ORIGINS = {origin}
    frontend = Flask(__name__, static_folder=None)
    pages = {}
    for name in SCREENS:
        source = (ROOT / name).read_text(encoding="utf-8")
        source = source.replace("https://anmol4903q.github.io/Fitcore.ai/", origin + "/")
        source = source.replace("index,follow,max-image-preview:large", "noindex,nofollow")
        source = source.replace("<title>", "<title>Preview · ", 1)
        if name == "auth.html":
            source = source.replace("Your progress stays with your account.",
                                    "Preview · Use a separate test account and fictional fitness data.")
        elif name == "policy.html":
            source = source.replace('<p class="notice">',
                                    '<p class="notice">This preview is for testing. Use sample fitness data. ', 1)
            source = source.replace("GitHub Pages serves the FitCore website and Render hosts its API.",
                                    "Render hosts this preview and its API.", 1)
        # Recompute the policy from the served page. Only this origin and the
        # preview Auth/Data API may receive requests from the browser.
        pages[name] = protected_page(source, PREVIEW_PROJECT)
        if any(live in pages[name] for live in ("fitcore-backend-ib8k.onrender.com",
                                                "eswkbttcgeqbuuadxnbg.supabase.co")):
            raise RuntimeError("A page still references production.")

    @frontend.after_request
    def protect(response):
        shell = request.path in ("/", "/app.html")
        response.headers["X-Frame-Options"] = "DENY" if shell else "SAMEORIGIN"
        response.headers["Content-Security-Policy"] = "frame-ancestors " + ("'none'" if shell else "'self'")
        response.headers["X-Robots-Tag"] = "noindex, nofollow, noarchive"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = "no-store"
        return response

    @frontend.get("/public-config.json")
    def public_config():
        # Read public provider status so enabling Google needs no new deployment.
        enabled = False
        try:
            result = api.auth_http.get(
                PREVIEW_PROJECT + "/auth/v1/settings",
                headers={"apikey": config["supabaseAnonKey"]}, timeout=5.0,
            )
            enabled = result.is_success and result.json().get("external", {}).get("google") is True
        except (httpx.HTTPError, ValueError, AttributeError):
            pass
        return jsonify({**config, "googleEnabled": enabled})

    @frontend.get("/", defaults={"name": "app.html"})
    @frontend.get("/<name>")
    def asset(name):
        if name in pages:
            return Response(pages[name], mimetype="text/html")
        if name in ASSETS:
            return send_from_directory(ROOT, name)
        abort(404)

    # Avoid Flask's default redirect from /app.html to / on Google callbacks.
    frontend.url_map.redirect_defaults = False
    return DispatcherMiddleware(frontend, {"/api": api.app})
