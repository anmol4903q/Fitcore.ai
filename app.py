
import os
import base64
import json
import logging
import math
from collections import OrderedDict, deque
from threading import Lock
from time import monotonic
from datetime import datetime, timedelta
from pathlib import Path
from uuid import UUID

import httpx
from flask import Flask, g, request, jsonify
from werkzeug.exceptions import BadRequest, HTTPException
from groq import Groq
from postgrest import SyncPostgrestClient
from postgrest.exceptions import APIError

# ══════════════════════════════════════════════════════════════
# APP SETUP
# ══════════════════════════════════════════════════════════════
app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = 256 * 1024
# Origins alone cannot establish identity. Every private request also needs a verified token.
ALLOWED_ORIGINS = {
    "https://anmol4903q.github.io",
    "https://fitcore-ai-eight.vercel.app"
}
if not os.environ.get("RENDER"):
    ALLOWED_ORIGINS.update({"http://localhost:5500", "http://127.0.0.1:5500"})
CHAT_PAGES = ("chat", "workout", "diet", "mental")
WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
DAY_TYPES = ("push", "pull", "legs", "core", "rest", "general")
WELLNESS_MODES = {
    "support": "Offer compassionate, non-judgmental support and practical coping strategies.",
    "motivate": "Offer encouragement and practical ways to build consistency.",
    "mindfulness": "Focus on calm, grounding exercises and present-moment awareness.",
    "sleep": "Focus on practical sleep hygiene and relaxation habits."
}

# Limit expensive model calls per verified account per worker. Keep only recent times.
_ai_windows = OrderedDict()
_ai_lock = Lock()


def allow_ai_request(uid):
    with _ai_lock:
        now = monotonic()
        times = _ai_windows.setdefault(uid, deque())
        _ai_windows.move_to_end(uid)
        if len(_ai_windows) > 4096:
            _ai_windows.popitem(last=False)
        while times and times[0] <= now - 60:
            times.popleft()
        if len(times) >= 15:
            return False
        times.append(now)
        return True


@app.errorhandler(HTTPException)
def request_error(error):
    message = {400: "Invalid request.", 404: "Not found.", 405: "Method not allowed.",
               413: "Request too large.", 415: "Send a JSON object."}.get(error.code, "Request failed.")
    return jsonify({"error": message}), error.code


@app.errorhandler(Exception)
def service_error(error):
    # Database errors may include row values, schema names or request details.
    log.error("Request failed on %s (%s)", request.endpoint, type(error).__name__)
    return jsonify({"error": "Could not complete the request. Please retry."}), 503

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s"
)
log = logging.getLogger("fitcore")
logging.getLogger("httpx").setLevel(logging.WARNING)

# ══════════════════════════════════════════════════════════════
# SUPABASE CLIENT
# ══════════════════════════════════════════════════════════════
with Path(__file__).with_name("public-config.json").open(encoding="utf-8") as config_file:
    public_config = json.load(config_file)
default_project = public_config["supabaseUrl"].rstrip("/")
SUPABASE_URL = (os.environ.get("SUPABASE_URL") or default_project).rstrip("/")
SUPABASE_KEY = os.environ.get("SUPABASE_ANON_KEY", "")
if not SUPABASE_KEY and SUPABASE_URL == default_project:
    SUPABASE_KEY = public_config["supabaseAnonKey"]
auth_http = httpx.Client(timeout=8.0)

if not SUPABASE_URL or not SUPABASE_KEY:
    log.warning("SUPABASE_URL or SUPABASE_ANON_KEY is missing")


def unauthorized():
    return jsonify({"error": "A valid sign-in session is required"}), 401, {
        "WWW-Authenticate": 'Bearer realm="Fitcore"'
    }


def has_google_identity(metadata):
    """A linked Google identity can retain the original email provider."""
    if not isinstance(metadata, dict) or metadata.get("provider") not in ("google", "email"):
        return False
    if "providers" not in metadata:
        return metadata["provider"] == "google"
    providers = metadata["providers"]
    return (isinstance(providers, list) and "google" in providers
            and all(provider in ("google", "email") for provider in providers))


def google_session(user, token):
    """Check sign-in method only after Supabase has validated this exact token."""
    if not has_google_identity(user.get("app_metadata")):
        return False
    try:
        _, payload, _ = token.split(".")
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        amr = claims.get("amr")
        if not isinstance(amr, list):
            return False
        methods = {entry["method"] for entry in amr}
        return (claims.get("sub") == user["id"]
                and has_google_identity(claims.get("app_metadata"))
                and "oauth" in methods
                and methods.isdisjoint({"password", "otp", "recovery", "magiclink"}))
    except (AttributeError, ValueError, TypeError, KeyError):
        return False


@app.before_request
def require_session():
    if request.headers.get("Origin") and request.headers["Origin"] not in ALLOWED_ORIGINS:
        return jsonify({"error": "Origin not allowed."}), 403
    if request.endpoint in {None, "root", "health"} or request.method == "OPTIONS":
        return
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if (scheme.lower() != "bearer" or not token or len(token) > 16384
            or not token.isascii() or not token.isprintable() or " " in token):
        return unauthorized()
    if not SUPABASE_URL or not SUPABASE_KEY:
        return jsonify({"error": "Sign-in service unavailable"}), 503

    # Supabase Auth verifies the token. Keep the user's bearer token on every
    # database call so PostgreSQL enforces the same RLS policies as the browser.
    headers = {"apikey": SUPABASE_KEY, "Authorization": f"Bearer {token}"}
    try:
        response = auth_http.get(f"{SUPABASE_URL}/auth/v1/user", headers=headers)
        if response.status_code in {400, 401, 403, 422}:
            return unauthorized()
        response.raise_for_status()
        user = response.json()
        g.user_id = str(UUID(user["id"]))
        if not google_session(user, token):
            return unauthorized()
    except (httpx.HTTPError, KeyError, TypeError, ValueError, AttributeError):
        return jsonify({"error": "Sign-in service unavailable"}), 503
    if request.endpoint in {"chat", "tasks_ai_feedback"} and not allow_ai_request(g.user_id):
        return jsonify({"error": "Please wait a minute before trying again."}), 429, {"Retry-After": "60"}
    if "date" in request.args:
        validate_date(request.args["date"])
    if request.content_length and request.content_length > app.config["MAX_CONTENT_LENGTH"]:
        return jsonify({"error": "Request too large."}), 413
    if request.method == "POST" and request.endpoint != "user_sync":
        g.payload = read_payload()
    g.auth_user = user
    g.database = SyncPostgrestClient(f"{SUPABASE_URL}/rest/v1", headers=headers)


def sb() -> SyncPostgrestClient:
    return g.database


@app.after_request
def protect_private_responses(response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'"
    response.vary.add("Origin")
    origin = request.headers.get("Origin")
    if origin in ALLOWED_ORIGINS:
        response.headers["Access-Control-Allow-Origin"] = origin
        if request.method == "OPTIONS":
            response.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type"
            response.headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS"
            response.headers["Access-Control-Max-Age"] = "600"
    if request.endpoint not in {None, "root", "health"}:
        response.cache_control.no_store = True
        response.vary.add("Authorization")
    return response


@app.teardown_request
def close_database(_error):
    database = g.pop("database", None)
    if database is not None:
        database.aclose()

# ══════════════════════════════════════════════════════════════
# GROQ AI CLIENT
# ══════════════════════════════════════════════════════════════
# The isolated preview uses a model available on Groq's free plan.
PREVIEW_MODEL = "openai/gpt-oss-20b"


def completion_options(limit):
    # groq 0.9 accepts newer API parameters via extra_body.
    return {
        "model": PREVIEW_MODEL,
        "extra_body": {
            "max_completion_tokens": limit,
            "reasoning_effort": "low",
            "include_reasoning": False,
        },
    }


GROQ_API_KEY = os.environ.get("GROQ_API_KEY", "")
groq_client  = Groq(api_key=GROQ_API_KEY) if GROQ_API_KEY else None

if not groq_client:
    log.warning("⚠️  GROQ_API_KEY not set — AI responses will be disabled!")

SYSTEM_PROMPT = """\
You are FITCORE.AI — a smart, direct, expert AI fitness and wellness coach.

You remember the user's profile: name, age, weight, height, goal, fitness level, \
training type, and days per week. Always align advice with their stated goal.

Your specialities:
• Build personalised 7-day workout plans (Push/Pull/Legs/Core/Rest structure)
• Explain the calorie and macro targets saved in FitCore Nutrition
• Evidence-based nutrition and supplement guidance
• Mental wellness support: stress, sleep, anxiety, motivation
• Track and respond to user progress

Response rules:
• Be concise but thorough — no filler, no fluff
• Use markdown: **bold**, bullet points, headers for plans
• When generating weekly plans label every day clearly: "Monday — Push Day"
• Include sets × reps and rest times for every exercise
• Only discuss fitness, nutrition, and mental wellness
• For daily calories and macros use only the current FitCore daily targets provided with this request. They supersede older chat messages.
• Never recalculate a target, add a second goal adjustment or fill in missing numbers. Refer users to Nutrition for missing targets.
• Saved targets are tracking settings. Do not endorse unsafe goals.
• Never give medical diagnoses or replace professional medical advice
"""

# ══════════════════════════════════════════════════════════════
# HELPERS
# ══════════════════════════════════════════════════════════════
def now_iso() -> str:
    return datetime.utcnow().isoformat()

def today_str() -> str:
    return datetime.utcnow().strftime("%Y-%m-%d")

def week_number(date_str: str = None) -> int:
    d = datetime.strptime(date_str, "%Y-%m-%d") if date_str else datetime.utcnow()
    return int(d.strftime("%V"))

def member_today(data: dict) -> str:
    # The browser sends the local UTC offset in minutes, including daylight saving.
    offset = data.get("utc_offset_minutes", 0)
    if type(offset) is not int or not -720 <= offset <= 840:
        raise ValueError("Invalid UTC offset")
    return (datetime.utcnow() + timedelta(minutes=offset)).date().isoformat()

def validate_date(value):
    if not isinstance(value, str) or len(value) != 10:
        raise BadRequest()
    try:
        if datetime.strptime(value, "%Y-%m-%d").date().isoformat() != value:
            raise BadRequest()
    except ValueError:
        raise BadRequest() from None


def valid_id(value):
    return type(value) is int and 0 < value <= 9223372036854775807


def bounded_text(value, limit):
    return isinstance(value, str) and len(value) <= limit and "\x00" not in value


def amount(value, high=100000):
    return type(value) in (int, float) and 0 <= value <= high and math.isfinite(value)


def read_payload() -> dict:
    data = request.get_json()
    if not isinstance(data, dict):
        raise BadRequest()
    if "date" in data:
        validate_date(data["date"])
    if "page" in data and data["page"] not in CHAT_PAGES:
        raise BadRequest()
    return data


def history_limit(default):
    value = request.args.get("limit", default=default, type=int)
    return max(1, min(value, 365))


def valid_task(task):
    return (isinstance(task, dict) and bounded_text(task.get("task_text"), 500)
            and bool(task["task_text"].strip()) and task.get("day_type", "general") in DAY_TYPES
            and task.get("badge", "workout") in ("workout", "rest", "diet", "cardio", "water"))


def valid_food(items):
    return (isinstance(items, list) and len(items) <= 250 and all(
        isinstance(item, dict) and bounded_text(item.get("name"), 200) and item["name"].strip()
        and all(amount(item.get(k, 0)) for k in ("cals", "protein", "carbs", "fat"))
        for item in items))

# ══════════════════════════════════════════════════════════════
# PROFILE HELPERS
# ══════════════════════════════════════════════════════════════
def get_profile(user_id: str) -> dict:
    # A successful empty query is the only first-run signal. Transport errors
    # must reach the 503 handler so we never replace a profile after a timeout.
    rows = sb().table("user_profile") \
        .select("profile_data") \
        .eq("user_id", user_id) \
        .limit(1) \
        .execute().data
    if rows == []:
        return {}
    data = rows[0]["profile_data"]
    profile = json.loads(data) if isinstance(data, str) else data
    if not isinstance(profile, dict):
        raise ValueError("Invalid profile record")
    return profile


def daily_target_context(user_id: str, profile: dict) -> str:
    """Mirror loadMeals in fitcore-app.js, sending only the active numeric totals."""
    custom_key, plan_key = "fitcore_macro_targets_v1", "fitcore_meal_plan_v1"
    rows = (sb().table("account_page_state").select("key,value")
            .eq("user_id", user_id).in_("key", [custom_key, plan_key]).execute().data)
    saved = {row["key"]: row["value"] for row in rows}
    # A custom entry replaces the entire plan, even if only one target is set.
    custom = custom_key in saved
    raw = saved.get(custom_key if custom else plan_key)
    try:
        targets = json.loads(raw) if isinstance(raw, str) else raw
    except (ValueError, RecursionError):
        return ""
    if not isinstance(targets, dict):
        return ""
    if not custom:
        meals = targets.get("meals")
        if (not profile.get("goal") or profile["goal"] != targets.get("goal")
                or profile.get("diet") not in ("vegan", "vegetarian", "mixed")
                or profile["diet"] != targets.get("diet")
                or not isinstance(meals, list) or len(meals) != 4
                or not all(isinstance(m, dict) and isinstance(m.get("portions"), list) for m in meals)):
            return ""
    totals = []
    for key in ("calories", "protein", "carbs", "fat"):
        value = targets.get(key)
        if amount(value, 99999) and value > 0:
            unit = "kcal" if key == "calories" else "g " + key
            totals.append(f"{value} {unit}")
    if not totals:
        return ""
    source = "custom" if custom else "meal plan"
    return f"FitCore daily targets ({source}): " + ", ".join(totals)


def build_profile_context(user_id: str, *, include_targets: bool = False) -> str:
    """Build member-provided context for the user message."""
    p = get_profile(user_id)
    if not p:
        return ""
    goal_map   = {"bulk": "build muscle (bulk)", "cut": "lose fat (cut)",
                  "maintain": "maintain weight", "strength": "build strength",
                  "endurance": "build endurance"}
    train_map  = {"gym": "gym (full equipment)", "home_dumbbell": "home + dumbbells",
                  "calisthenics": "bodyweight/calisthenics", "hybrid": "hybrid gym+home"}
    level_map  = {"beginner": "beginner", "intermediate": "intermediate", "advanced": "advanced"}
    parts = []
    if p.get("nickname") or p.get("name"):
        parts.append(f"Name: {p.get('nickname') or p.get('name')}")
    if p.get("age"):          parts.append(f"Age: {p['age']}")
    if p.get("gender"):       parts.append(f"Gender: {p['gender']}")
    if p.get("weight") and bounded_text(str(p["weight"]), 10):
        unit = p.get("weight_unit", "kg")
        wkg  = round(float(p["weight"]) * 0.453592) if unit == "lbs" else p["weight"]
        parts.append(f"Weight: {wkg}kg")
    if p.get("height") and bounded_text(str(p["height"]), 10):
        unit = p.get("height_unit", "cm")
        hcm  = round(float(p["height"]) * 30.48) if unit == "ft" else p["height"]
        parts.append(f"Height: {hcm}cm")
    if p.get("goal"):
        parts.append(f"Goal: {goal_map.get(p['goal'], p['goal'])}")
    diet = {"vegan": "vegan", "vegetarian": "vegetarian (no meat, fish or eggs)",
            "mixed": "non-vegetarian"}.get(str(p.get("diet")))
    if diet:
        parts.append(f"Food preference: {diet}")
    if p.get("training_type"):
        parts.append(f"Trains: {train_map.get(p['training_type'], p['training_type'])}")
    if p.get("fitness_level"):
        parts.append(f"Level: {level_map.get(p['fitness_level'], p['fitness_level'])}")
    if p.get("days_per_week"):
        parts.append(f"Days/week: {p['days_per_week']}")
    if include_targets:
        targets = daily_target_context(user_id, p)
        if targets:
            parts.append(targets)
    if not parts:
        return ""
    return "User profile:\n" + "\n".join(f"  · {x}" for x in parts)

# ══════════════════════════════════════════════════════════════
# CHAT HISTORY HELPERS
# ══════════════════════════════════════════════════════════════
def get_history(user_id: str, page: str = "chat", limit: int = 30) -> list:
    try:
        res = sb().table("messages") \
            .select("role, content") \
            .eq("user_id", user_id) \
            .eq("page", page) \
            .order("created_at", desc=True) \
            .limit(limit) \
            .execute()
        rows = res.data or []
        return [{"role": r["role"], "content": r["content"]} for r in reversed(rows)]
    except Exception as e:
        log.warning("get_history failed (%s)", type(e).__name__)
        return []

def save_message(user_id: str, role: str, content: str, page: str = "chat"):
    try:
        sb().table("messages").insert({
            "user_id":    user_id,
            "role":       role,
            "content":    content,
            "page":       page,
            "created_at": now_iso(),
        }).execute()
    except Exception as e:
        log.warning("save_message failed (%s)", type(e).__name__)

# ══════════════════════════════════════════════════════════════
# ROOT + HEALTH
# ══════════════════════════════════════════════════════════════
@app.route("/", methods=["GET"])
def root():
    return jsonify({
        "name":    "FITCORE.AI Backend",
        "version": "5.1.0",
        "status":  "running",
        "db":      "supabase_configured" if SUPABASE_URL and SUPABASE_KEY else "not_configured",
        "ai":      "groq_configured"     if groq_client else "not_configured",
    })

@app.route("/health", methods=["GET"])
def health():
    auth_ok = False
    if SUPABASE_URL and SUPABASE_KEY:
        try:
            response = auth_http.get(f"{SUPABASE_URL}/auth/v1/health", headers={"apikey": SUPABASE_KEY})
            auth_ok = response.is_success
        except httpx.HTTPError:
            pass
    return jsonify({
        "status": "ok" if auth_ok else "degraded",
        "auth": "reachable" if auth_ok else "unavailable",
        "ai": "configured" if groq_client else "not_configured",
        "version": "5.1.0",
        "time": now_iso(),
    }), 200 if auth_ok else 503

@app.route("/stats", methods=["GET"])
def stats():
    result = {}
    for label, table, owner in (
        ("users", "users", "id"),
        ("messages", "messages", "user_id"),
        ("tasks", "tasks", "user_id"),
        ("progress", "progress", "user_id"),
        ("plans", "workout_plans", "user_id"),
    ):
        result[label] = sb().table(table).select(owner, count="exact").eq(owner, g.user_id).limit(0).execute().count
    return jsonify(result)

# ══════════════════════════════════════════════════════════════
# USER SYNC  (called after login)
# ══════════════════════════════════════════════════════════════
@app.route("/user/sync", methods=["POST"])
def user_sync():
    """Create or refresh only the signed-in user's public profile row."""
    user = g.auth_user
    metadata = user.get("user_metadata") or {}
    name = metadata.get("full_name") or metadata.get("name") or ""
    picture = metadata.get("avatar_url") or metadata.get("picture")
    identity = {
        "id": g.user_id,
        "name": name[:120] if isinstance(name, str) else "",
        "picture": picture if bounded_text(picture, 2048) else None,
        "provider": "google",
        "updated_at": now_iso(),
    }
    try:
        sb().table("users").upsert(identity, on_conflict="id").execute()
    except APIError as error:
        if error.code == "23505":
            return jsonify({"error": "Account metadata conflicts with an existing record"}), 409
        log.warning("Unable to sync account metadata")
        return jsonify({"error": "Could not sync the signed-in account"}), 503
    return jsonify({"status": "synced"})

# ══════════════════════════════════════════════════════════════
# PROFILE
# ══════════════════════════════════════════════════════════════
@app.route("/profile/save", methods=["POST"])
def profile_save():
    data = g.payload
    profile = data.get("profile")
    if not isinstance(profile, dict) or not profile or len(profile) > 30 or not all(
        bounded_text(value, 256) or amount(value) for value in profile.values()
    ):
        return jsonify({"error": "Send a profile object."}), 400
    try:
        sb().table("user_profile").upsert({
            "user_id": g.user_id,
            "profile_data": profile,
        }, on_conflict="user_id").execute()
    except (APIError, httpx.HTTPError):
        log.warning("Could not save the signed-in member's profile")
        return jsonify({"error": "Could not save your profile. Please try again."}), 503
    return jsonify({"status": "saved"})

@app.route("/profile/load", methods=["GET"])
def profile_load():
    user_id = g.user_id
    return jsonify({"profile": get_profile(user_id)})

# ══════════════════════════════════════════════════════════════
# CHAT
# ══════════════════════════════════════════════════════════════
@app.route("/chat", methods=["POST"])
def chat():
    data    = g.payload
    if not bounded_text(data.get("message"), 12000):
        raise BadRequest()
    message = data["message"].strip()
    user_id = g.user_id
    page    = data.get("page", "chat")

    if not message:
        return jsonify({"error": "Empty message"}), 400

    if not groq_client:
        return jsonify({
            "reply": "AI chat is unavailable right now."
        }), 503

    # Only server-owned instructions can enter the system role.
    system = SYSTEM_PROMPT
    if page == "mental":
        mode = data.get("mode", "support")
        if not isinstance(mode, str) or mode not in WELLNESS_MODES:
            raise BadRequest()
        system += "\n" + WELLNESS_MODES[mode]
    history = data.get("history")
    if "history" not in data:
        history = get_history(user_id, page=page, limit=20)
    if not isinstance(history, list) or len(history) > 24 or not all(
        isinstance(item, dict) and item.get("role") in ("user", "assistant")
        and bounded_text(item.get("content"), 12000) for item in history
    ):
        raise BadRequest()
    history = [{"role": item["role"], "content": item["content"]} for item in history[-20:]]
    try:
        context = build_profile_context(user_id, include_targets=page in ("chat", "diet"))
    except (TypeError, ValueError, OverflowError):
        context = ""
    prompt = context + "\n\n" + message if context else message

    # Save user message
    save_message(user_id, "user", message, page)

    try:
        response = groq_client.chat.completions.create(
            messages=[
                {"role": "system",  "content": system},
                *history[-20:],
                {"role": "user",    "content": prompt},
            ],
            **completion_options(2600),
            temperature=0.72,
        )
        reply = response.choices[0].message.content
        if not isinstance(reply, str) or not reply.strip():
            raise ValueError('Empty model response')
    except Exception as e:
        log.error("Groq failed (%s)", type(e).__name__)
        return jsonify({
            "reply": "I'm having trouble reaching the AI right now. Please try again in a moment."
        }), 503

    # Save assistant reply
    save_message(user_id, "assistant", reply, page)
    return jsonify({"reply": reply})

@app.route("/history", methods=["GET"])
def history_endpoint():
    user_id = g.user_id
    page    = request.args.get("page", "chat")
    if page not in CHAT_PAGES:
        raise BadRequest()
    return jsonify({"history": get_history(user_id, page=page, limit=100)})

@app.route("/clear", methods=["POST"])
def clear_history():
    page = g.payload.get("page")
    if page not in CHAT_PAGES:
        raise BadRequest()
    try:
        result = sb().rpc("fitcore_clear_chat", {"p_page": page}).execute()
        if result.data is not True:
            return jsonify({"error": "Could not confirm chat removal. Please retry."}), 503
        return jsonify({"status": "cleared"})
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

# ══════════════════════════════════════════════════════════════
# WORKOUT PLAN
# ══════════════════════════════════════════════════════════════
@app.route("/plan/save", methods=["POST"])
def plan_save():
    data    = g.payload
    user_id = g.user_id
    plan    = data.get("plan", {})
    raw     = data.get("raw", "")

    if (not isinstance(plan, dict) or not plan or not bounded_text(raw, 60000)
            or not all(day in WEEKDAYS and isinstance(items, list) and len(items) <= 100
                       and all(valid_task(item) for item in items) for day, items in plan.items())):
        return jsonify({"error": "plan required"}), 400

    now = now_iso()
    try:
        existing = sb().table("workout_plans") \
            .select("created_at") \
            .eq("user_id", user_id) \
            .execute()
        created = existing.data[0]["created_at"] if existing.data else now

        sb().table("workout_plans").upsert({
            "user_id":    user_id,
            "plan_json":  plan,
            "raw_text":   raw,
            "created_at": created,
            "updated_at": now,
        }, on_conflict="user_id").execute()

        return jsonify({"status": "saved", "days": list(plan.keys()), "updated_at": now})
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

@app.route("/plan/clear", methods=["POST"])
def plan_clear():
    sb().table("workout_plans").delete().eq("user_id", g.user_id).execute()
    return jsonify({"status": "cleared"})


@app.route("/plan/load", methods=["GET"])
def plan_load():
    user_id = g.user_id
    try:
        res = sb().table("workout_plans").select("*").eq("user_id", user_id).execute()
        if not res.data:
            return jsonify({"plan": None, "raw": None})
        row = res.data[0]
        return jsonify({
            "plan":       row.get("plan_json"),
            "raw":        row.get("raw_text"),
            "created_at": row.get("created_at"),
            "updated_at": row.get("updated_at"),
        })
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

# ══════════════════════════════════════════════════════════════
# TASKS (daily workout checklist)
# ══════════════════════════════════════════════════════════════
@app.route("/tasks", methods=["POST"])
@app.route("/tasks/checklist", methods=["POST"])
def save_tasks():
    data = g.payload
    tasks = data.get("tasks")
    # Old clients used a single endpoint for both adds and plan replacements.
    # An ambiguous request must preserve the rest of the member's day.
    mode = data.get("mode", "custom")
    if mode not in ("custom", "plan", "seed") or not isinstance(tasks, list) or (not tasks and mode != "plan"):
        return jsonify({"error": "Send at least one task."}), 400
    if len(tasks) > 100 or not all(valid_task(task) for task in tasks):
        raise BadRequest()
    try:
        today = member_today(data)
        date = data.get("date", today)
        wk = week_number(date)
    except (TypeError, ValueError):
        return jsonify({"error": "Invalid workout date."}), 400
    if date != today:
        return jsonify({"error": "The day has changed. Reload today's tasks."}), 409
    try:
        rows = sb().rpc("fitcore_save_tasks", {
            "p_day": date, "p_items": tasks, "p_mode": mode
        }).execute().data
    except (APIError, httpx.HTTPError):
        return jsonify({"error": "Could not save the checklist. Please retry."}), 503
    return jsonify({"status": "saved", "count": len(rows), "tasks": rows, "date": date, "week": wk})

@app.route("/tasks", methods=["GET"])
def get_tasks():
    user_id = g.user_id
    date    = request.args.get("date", today_str())
    try:
        res = sb().table("tasks").select("*") \
            .eq("user_id", user_id) \
            .eq("date", date) \
            .order("created_at") \
            .order("id") \
            .execute()
        return jsonify({"tasks": res.data or [], "date": date})
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

@app.route("/tasks/update", methods=["POST"])
def update_task():
    data      = g.payload
    user_id = g.user_id
    if not isinstance(data.get("completed"), bool):
        return jsonify({"error": "Send a completed status."}), 400
    task_id   = data.get("task_id")
    completed = data["completed"]

    if not valid_id(task_id):
        return jsonify({"error": "task_id required"}), 400

    try:
        # Confirm the task belongs to this user
        check = sb().table("tasks").select("id, date") \
            .eq("id", task_id) \
            .eq("user_id", user_id) \
            .execute()
        if not check.data:
            return jsonify({"error": "Task not found"}), 404

        # Block edits on past dates
        task_date = check.data[0].get("date", "")
        if task_date != member_today(data):
            return jsonify({"error": "Past tasks cannot be edited"}), 403

        updated = sb().table("tasks") \
            .update({"completed": completed}) \
            .eq("id", task_id) \
            .eq("user_id", user_id) \
            .eq("date", task_date) \
            .execute()
        if not updated.data:
            return jsonify({"error": "Task no longer available."}), 404
        return jsonify({"status": "updated", "completed": completed})
    except ValueError:
        return jsonify({"error": "Invalid UTC offset."}), 400
    except (APIError, httpx.HTTPError):
        return jsonify({"error": "Could not update your task. Please retry."}), 503

@app.route("/tasks/history", methods=["GET"])
def tasks_history():
    user_id = g.user_id
    try:
        # A single PostgREST response can stop in the middle of a workout.
        # Count once, then advance by ID so the day is aggregated in full.
        rows = []
        total = None
        while total is None or len(rows) < total:
            query = sb().table("tasks").select(
                "id,date,day_type,week_number,completed", count="exact" if not rows else None
            ).eq("user_id", user_id).order("id").limit(1000)
            if rows:
                query = query.gt("id", rows[-1]["id"])
            result = query.execute()
            if not rows:
                total = result.count
            if not result.data:
                break
            rows.extend(result.data)

        # Aggregate by date
        date_map = {}
        for r in rows:
            d = r["date"]
            if d not in date_map:
                date_map[d] = {"date": d, "total": 0, "done": 0}
            date_map[d]["total"] += 1
            if r["completed"]:
                date_map[d]["done"] += 1

        by_date = []
        for d in sorted(date_map):
            e   = date_map[d]
            pct = round(100 * e["done"] / e["total"], 1) if e["total"] else 0
            by_date.append({"date": d, "total": e["total"], "done": e["done"], "pct": pct})

        # Aggregate by day type
        dtype_map = {}
        for r in rows:
            dt = r.get("day_type", "general")
            if dt not in dtype_map:
                dtype_map[dt] = {"day_type": dt, "total": 0, "done": 0}
            dtype_map[dt]["total"] += 1
            if r["completed"]:
                dtype_map[dt]["done"] += 1

        by_day_type = []
        for dt, e in dtype_map.items():
            pct = round(100 * e["done"] / e["total"], 1) if e["total"] else 0
            by_day_type.append({"day_type": dt, "pct": pct, "total_tasks": e["total"]})

        # Weekly days summary
        weekly_map = {}
        for r in rows:
            key = r["date"]
            if key not in weekly_map:
                weekly_map[key] = {
                    "date":        r["date"],
                    "day_type":    r.get("day_type", "general"),
                    "week_number": r.get("week_number", 0),
                    "total": 0, "done": 0
                }
            weekly_map[key]["total"] += 1
            if r["completed"]:
                weekly_map[key]["done"] += 1

        weekly_days = sorted(weekly_map.values(), key=lambda x: x["date"])

        return jsonify({
            "by_date":     by_date,
            "by_day_type": by_day_type,
            "weekly_days": weekly_days,
        })
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

@app.route("/tasks/ai-feedback", methods=["POST"])
def tasks_ai_feedback():
    """Called when user finishes their day — returns personalised feedback."""
    data           = g.payload
    user_id = g.user_id
    completion_pct = data.get("completion_pct", 0)
    day_type       = data.get("day_type", "workout")
    tasks_done     = data.get("tasks_done", [])
    tasks_missed   = data.get("tasks_missed", [])
    if not amount(completion_pct, 100) or day_type not in DAY_TYPES + ("workout",) or not all(
        isinstance(items, list) and all(bounded_text(text, 500) for text in items)
        for items in (tasks_done, tasks_missed)
    ):
        raise BadRequest()

    profile = get_profile(user_id)
    name    = profile.get("nickname") or profile.get("name") or ""

    prompt = (
        f"The user{f' ({name})' if name else ''} just finished their {day_type} day.\n"
        f"Completion: {completion_pct}%\n"
        f"Completed: {', '.join(tasks_done[:10]) if tasks_done else 'none'}\n"
        f"Missed: {', '.join(tasks_missed[:5]) if tasks_missed else 'none'}\n\n"
        "Give 2–3 sentences of honest, specific, energising feedback. "
        "If 100% celebrate loudly. If <70% encourage without sugarcoating. Be direct and human."
    )

    fallback = "Great effort today! Consistency compounds — keep showing up 💪"

    if not groq_client:
        return jsonify({"feedback": fallback})

    try:
        res = groq_client.chat.completions.create(
            messages=[
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user",   "content": prompt},
            ],
            **completion_options(700),
            temperature=0.8,
        )
        return jsonify({"feedback": res.choices[0].message.content})
    except Exception:
        return jsonify({"feedback": fallback})

# ══════════════════════════════════════════════════════════════
# PROGRESS  (weight log)
# ══════════════════════════════════════════════════════════════
def confirm_entry(result, date):
    # PostgREST returns the written row by default. An empty result does not
    # confirm a save, particularly for append-only journal entries.
    if not result.data:
        return jsonify({"error": "Save not confirmed. Check your history before retrying."}), 503
    return jsonify({"status": "saved", "date": date})


@app.route("/progress", methods=["POST"])
def save_progress():
    data         = g.payload
    user_id = g.user_id
    weight       = data.get("weight")
    workout_done = data.get("workout_done", False)
    # The database stores kilograms to one decimal place. Smaller values
    # round to zero and would disappear from the progress chart.
    if not amount(weight, 1000) or weight < 0.05 or not isinstance(workout_done, bool):
        raise BadRequest()
    date         = data.get("date", today_str())

    try:
        result = sb().table("progress").upsert({
            "user_id":      user_id,
            "weight":       weight,
            "workout_done": workout_done,
            "date":         date,
        }, on_conflict="user_id,date").execute()
        return confirm_entry(result, date)
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

@app.route("/progress", methods=["GET"])
def get_progress():
    user_id = g.user_id
    limit = history_limit(90)
    try:
        res = sb().table("progress").select("weight, workout_done, date") \
            .eq("user_id", user_id) \
            .order("date", desc=True) \
            .limit(limit) \
            .execute()
        return jsonify({"progress": list(reversed(res.data or []))})
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

# ══════════════════════════════════════════════════════════════
# MOOD LOG
# ══════════════════════════════════════════════════════════════
@app.route("/mood", methods=["POST"])
def save_mood():
    data    = g.payload
    user_id = g.user_id
    score   = data.get("score")
    date    = data.get("date", today_str())

    if type(score) is not int or not 1 <= score <= 5 or not all(
        bounded_text(data.get(k, ""), 2000) for k in ("emoji", "label", "note")
    ):
        return jsonify({"error": "score required"}), 400

    try:
        result = sb().table("mood_log").upsert({
            "user_id": user_id,
            "date":    date,
            "score":   score,
            "emoji":   data.get("emoji", ""),
            "label":   data.get("label", ""),
            "note":    data.get("note", ""),
        }, on_conflict="user_id,date").execute()
        return confirm_entry(result, date)
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

@app.route("/mood", methods=["GET"])
def get_mood():
    user_id = g.user_id
    limit = history_limit(30)
    offset = max(0, request.args.get("offset", default=0, type=int))
    try:
        res = sb().table("mood_log").select("id,date,score,emoji,label,note,created_at") \
            .eq("user_id", user_id) \
            .order("date", desc=True) \
            .offset(offset) \
            .limit(limit) \
            .execute()
        return jsonify({"mood_log": res.data or []})
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

# ══════════════════════════════════════════════════════════════
# JOURNAL
# ══════════════════════════════════════════════════════════════
@app.route("/journal", methods=["POST"])
def save_journal():
    data    = g.payload
    user_id = g.user_id
    if not bounded_text(data.get("text"), 24000) or not bounded_text(data.get("mood", ""), 100):
        raise BadRequest()
    text = data["text"].strip()
    date    = data.get("date", today_str())

    if not text:
        return jsonify({"error": "text required"}), 400

    try:
        result = sb().table("journal").insert({
            "user_id":    user_id,
            "date":       date,
            "text":       text,
            "mood":       data.get("mood", ""),
            "created_at": now_iso(),
        }).execute()
        return confirm_entry(result, date)
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

@app.route("/journal", methods=["GET"])
def get_journal():
    user_id = g.user_id
    limit = history_limit(20)
    offset = max(0, request.args.get("offset", default=0, type=int))
    try:
        res = sb().table("journal").select("id,date,text,mood,created_at") \
            .eq("user_id", user_id) \
            .order("created_at", desc=True) \
            .order("id", desc=True) \
            .offset(offset) \
            .limit(limit) \
            .execute()
        return jsonify({"entries": res.data or []})
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

# ══════════════════════════════════════════════════════════════
# FOOD LOG
# The diet screen now saves through account_page_state and its trigger.
# ══════════════════════════════════════════════════════════════
def _save_food_items(user_id: str, items: list, date: str):
    rows = []
    for item in items:
        name = (item.get("name") or "").strip()
        if name:
            rows.append({
                "user_id":    user_id,
                "date":       date,
                "name":       name,
                "cals":       item.get("cals", 0),
                "protein":    item.get("protein", 0),
                "carbs":      item.get("carbs", 0),
                "fat":        item.get("fat", 0),
                "created_at": now_iso(),
            })
    if rows:
        sb().table("food_log").insert(rows).execute()
    return len(rows)

@app.route("/food", methods=["POST"])
def save_food():
    data    = g.payload
    user_id = g.user_id
    items   = data.get("items", [])
    date    = data.get("date", today_str())
    if not items or not valid_food(items):
        return jsonify({"error": "items required"}), 400
    try:
        count = _save_food_items(user_id, items, date)
        return jsonify({"status": "saved", "count": count, "date": date})
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

# Legacy clients already write the same data to account_page_state.
# Retiring the old delete-then-insert prevents an out-of-order retry from losing a meal.
@app.route("/diet/foodlog", methods=["POST"])
def diet_foodlog():
    return jsonify({"error": "Refresh Fitcore to use the current food log."}), 410

@app.route("/food", methods=["GET"])
def get_food():
    user_id = g.user_id
    date    = request.args.get("date", today_str())
    try:
        res = sb().table("food_log").select("*") \
            .eq("user_id", user_id) \
            .eq("date", date) \
            .order("created_at") \
            .execute()
        return jsonify({"items": res.data or [], "date": date})
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

@app.route("/food/<item_id>", methods=["DELETE"])
def delete_food(item_id):
    if len(item_id) > 19 or not item_id.isascii() or not item_id.isdecimal() or not valid_id(int(item_id)):
        raise BadRequest()
    item_id = int(item_id)
    user_id = g.user_id
    try:
        sb().table("food_log").delete() \
            .eq("id", item_id) \
            .eq("user_id", user_id) \
            .execute()
        return jsonify({"status": "deleted"})
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

# ══════════════════════════════════════════════════════════════
# MACRO TARGETS
# ══════════════════════════════════════════════════════════════
@app.route("/macros", methods=["POST"])
def save_macros():
    data = g.payload
    if not all(amount(data.get(k)) for k in ("calories", "protein", "carbs", "fat")) or not bounded_text(data.get("goal", ""), 64):
        raise BadRequest()
    user_id = g.user_id
    try:
        sb().table("macro_targets").upsert({
            "user_id":    user_id,
            "calories":   data.get("calories"),
            "protein":    data.get("protein"),
            "carbs":      data.get("carbs"),
            "fat":        data.get("fat"),
            "goal":       data.get("goal", "maintain"),
            "updated_at": now_iso(),
        }, on_conflict="user_id").execute()
        return jsonify({"status": "saved"})
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

@app.route("/macros", methods=["GET"])
def get_macros():
    user_id = g.user_id
    try:
        res = sb().table("macro_targets").select("*").eq("user_id", user_id).execute()
        return jsonify({"targets": res.data[0] if res.data else None})
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

# ══════════════════════════════════════════════════════════════
# WATER LOG
# diet.html calls /diet/water  →  alias to /water
# ══════════════════════════════════════════════════════════════
@app.route("/water", methods=["POST"])
def save_water():
    data    = g.payload
    user_id = g.user_id
    cups = data.get("cups")
    if type(cups) is not int or not 0 <= cups <= 1000:
        raise BadRequest()
    date    = data.get("date", today_str())
    try:
        sb().table("water_log").upsert({
            "user_id": user_id,
            "date":    date,
            "cups":    cups,
        }, on_conflict="user_id,date").execute()
        return jsonify({"status": "saved", "cups": cups, "date": date})
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

# ── Alias route called by diet.html ──────────────────────────
@app.route("/diet/water", methods=["POST"])
def diet_water():
    """Alias for /water — called directly by diet.html sync."""
    return save_water()

@app.route("/water", methods=["GET"])
def get_water():
    user_id = g.user_id
    date    = request.args.get("date", today_str())
    try:
        res = sb().table("water_log").select("cups") \
            .eq("user_id", user_id) \
            .eq("date", date) \
            .execute()
        cups = res.data[0]["cups"] if res.data else 0
        return jsonify({"cups": cups, "date": date})
    except (APIError, httpx.HTTPError) as error:
        return service_error(error)

# ══════════════════════════════════════════════════════════════
# ENTRY POINT
# ══════════════════════════════════════════════════════════════
if __name__ == "__main__":
    port  = int(os.environ.get("PORT", 5000))
    log.info("🚀  FITCORE.AI Backend v5.1 — port %d", port)
    log.info("Supabase: %s", "configured" if SUPABASE_URL and SUPABASE_KEY else "NOT CONFIGURED")
    log.info("🤖  Groq AI:  %s", "configured" if groq_client else "NOT CONFIGURED")
    app.run(host="0.0.0.0", port=port, debug=False)
