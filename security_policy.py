"""Generate or verify the script allowlist for the static Fitcore screens."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
META = '<meta http-equiv="Content-Security-Policy" content="{}">'
EXISTING = re.compile(r' *<meta http-equiv="Content-Security-Policy" content="[^"]*">\n')


def origin(value):
    parts = urlsplit(value)
    if value in ("http://127.0.0.1:5000", "http://localhost:5000"):
        return value
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.password or parts.port:
        raise ValueError("Expected an HTTPS origin in public-config.json")
    return "https://" + parts.hostname


def protected_page(source, connections):
    source = EXISTING.sub("", source)
    if re.search(r'\son[a-z]+\s*=\s*["\x27]', source, re.I):
        raise ValueError("Bind events with addEventListener instead of inline JavaScript.")
    scripts = ["'self'"]
    for attrs, code in re.findall(r"<script([^>]*)>(.*?)</script>", source, re.S):
        if 'src="' not in attrs:
            digest = hashlib.sha384(code.encode()).digest()
            scripts.append("'sha384-" + base64.b64encode(digest).decode() + "'")
        elif 'src="https://' in attrs:
            digest = re.search(r'integrity="(sha384-[\w+/]{64})"', attrs)
            if not digest or 'crossorigin="anonymous"' not in attrs:
                raise ValueError("External scripts require a pinned SHA-384 integrity check.")
            scripts.append("'" + digest[1] + "'")
    rules = [
        "default-src 'none'", "base-uri 'none'", "object-src 'none'", "form-action 'none'",
        "script-src " + " ".join(scripts), "script-src-attr 'none'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com",
        "img-src 'self' https://*.googleusercontent.com https://googleusercontent.com",
        "connect-src 'self' " + connections, "frame-src 'self'"
    ]
    tag = META.format("; ".join(rules))
    return re.sub(r'(<meta charset="utf-8">\n)', lambda m: m[1] + tag + "\n", source, count=1, flags=re.I)


def check(write=False):
    config = json.loads((ROOT / "public-config.json").read_text(encoding="utf-8"))
    connections = " ".join(origin(config[key]) for key in ("supabaseUrl", "backendUrl"))
    changed = []
    for path in sorted(ROOT.glob("*.html")):
        source = path.read_text(encoding="utf-8")
        updated = protected_page(source, connections)
        if not EXISTING.search(updated):
            raise ValueError(f"Missing charset declaration in {path.name}")
        if source != updated:
            changed.append(path.name)
            if write:
                path.write_bytes(updated.encode("utf-8"))
    if changed and not write:
        raise ValueError(f"Run python security_policy.py --write for {', '.join(changed)}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="Update each page after a script change.")
    check(parser.parse_args().write)
