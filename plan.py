"""Checks a shared plan. Everything in a post is untrusted: only known fields of the right kind are kept."""
import base64
import binascii
import json
import math
import re
import unicodedata
import zlib

MARK = "MITPLAN1:"
MAX_JSON, MAX_ROWS, MAX_PHASES, MAX_TIME = 3_000_000, 5000, 40, 36_000
SYNCS = {"None", "Cast", "Ability", "Yell", "Dialogue", "Status", "Spawn", "Target"}


class Bad(Exception):
    """What is wrong, in words for the player."""


def line(value, length):
    if not isinstance(value, str):
        raise Bad("The plan has a text that is not a text.")
    return "".join(c for c in value if c == "\n" or unicodedata.category(c) not in ("Cc", "Cs")).strip()[:length]


def number(value, low=0, high=MAX_TIME):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
        raise Bad("The plan has a time or number that makes no sense.")
    return value


def flag(value):
    if not isinstance(value, bool):
        raise Bad("The plan has a setting that makes no sense.")
    return value


def rows(plan, name, most):
    found = plan.get(name, [])
    if not isinstance(found, list) or len(found) > most or not all(isinstance(x, dict) for x in found):
        raise Bad(f"The plan's {name} cannot be read.")
    return found


def words(value, pattern, most):
    if not isinstance(value, list) or len(value) > most or not all(isinstance(x, str) and re.fullmatch(pattern, x) for x in value):
        raise Bad("The plan has a job, role or ID that makes no sense.")
    return value


def keep(row, fields):
    return {name: check(row[name]) for name, check in fields.items() if name in row and row[name] is not None}


def text(length):
    return lambda x: line(x, length)


def unpack(encoded):
    try:
        raw = base64.b64decode(encoded, validate=True)
        zipped = zlib.decompressobj(wbits=31)
        data = zipped.decompress(raw, MAX_JSON + 1)
        if len(data) > MAX_JSON or not zipped.eof:
            raise Bad("The plan is too big or cut off. Copy it again.")
        plan = json.loads(data)
    except (binascii.Error, zlib.error, ValueError, RecursionError):
        raise Bad("The plan is damaged or cut off. Copy it again in MitPlan and paste all of it.") from None
    if not isinstance(plan, dict):
        raise Bad("That is not a plan.")
    return plan


def clean(plan):
    who = {name: lambda x: words(x, r"[A-Z0-9]{1,8}", 30) for name in ("slots", "jobs", "co", "prio")}

    def audience(value):
        if not isinstance(value, dict):
            raise Bad("The plan has a mit for nobody.")
        return keep(value, who)

    def sync(value):
        if not isinstance(value, str) or value not in SYNCS:
            raise Bad("The plan has a sync of an unknown kind.")
        return value

    def skill(value):
        return words([value], r"[a-z0-9_-]{1,60}", 1)[0]

    done = {
        "name": line(plan.get("name", ""), 120).replace("\n", " "),
        "cfc": int(number(plan.get("cfc", 0), 0, 65_535)),
        "territory": int(number(plan.get("territory", 0), 0, 65_535)),
        "level": int(number(plan.get("level", 100), 1, 100)),
        "phases": [keep(x, {"name": text(60), "start": number, "afterPrev": number, "afterKill": number}) for x in rows(plan, "phases", MAX_PHASES)],
        "timeline": [keep(x, {
            "t": number, "name": text(200), "dur": number, "type": sync, "ids": lambda v: words(v, r"[0-9A-Fa-f]{1,8}", 200),
            "before": number, "after": number, "jump": number, "force": flag}) for x in rows(plan, "timeline", MAX_ROWS)],
        "branches": [keep(x, {"name": text(60), "start": number, "end": number, "shift": lambda v: number(v, -MAX_TIME)}) for x in rows(plan, "branches", MAX_PHASES)],
        "entries": [keep(x, {
            "id": text(100), "phase": lambda v: int(number(v, 0, MAX_PHASES)), "t": number, "end": number, "mech": text(200), "skill": skill,
            "who": audience, "note": text(500), "carry": flag, "maybe": flag, "set": text(20), "src": text(200)}) for x in rows(plan, "entries", MAX_ROWS)],
    }
    if not done["name"]:
        raise Bad("The plan has no name. Give it one in MitPlan first.")
    if not done["cfc"]:
        raise Bad("The plan has no fight. Press \"Pick the fight\" in MitPlan first.")
    if not done["phases"]:
        raise Bad("The plan has no phases.")
    if not done["entries"]:
        raise Bad("The plan has no mits yet.")
    return done


def read(body):
    """The checked plan from the text of a post, and what its author said: by, about and fight."""
    body = (body or "").replace("\r", "")
    found = re.search(re.escape(MARK) + r"\s*([A-Za-z0-9+/=]+)", body)
    if not found:
        raise Bad("There is no plan in this post.")
    said = {}
    if meta := re.search(r"MITMETA1:([A-Za-z0-9+/=]+)", body):
        try:
            said = json.loads(base64.b64decode(meta.group(1), validate=True))
        except (binascii.Error, ValueError, RecursionError):
            raise Bad("The post is damaged.") from None
        if not isinstance(said, dict):
            raise Bad("The post is damaged.")
    said = {"by": line(said.get("by", ""), 40).replace("\n", " "), "about": line(said.get("about", ""), 300), "fight": line(said.get("fight", ""), 100).replace("\n", " ")}
    return clean(unpack(found.group(1))), said
