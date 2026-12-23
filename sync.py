"""Makes index.json and plans/ from the posts (issues) of this repository.

The upload service posts every plan in the owner's name; posts by anybody else are ignored. A plan is listed at once, and the owner gets a
mail about it. The service puts the label "downvoted" on a plan many people dislike, which is worth another mail. The owner takes a plan
off the list by answering "remove" (by email too), or by closing or deleting the post. The label "official" puts it among the official ones.
"""
import datetime
import hashlib
import json
import os
import pathlib
import re
import urllib.parse
import urllib.request

from plan import Bad, read

ROOT = pathlib.Path(__file__).parent
API = f"{os.environ.get('GITHUB_API_URL', 'https://api.github.com')}/repos/{os.environ.get('GITHUB_REPOSITORY', '')}"
OFFICIAL, DOWNVOTED, REFUSED = "official", "downvoted", "refused"
HOW = "**Reply `remove`**, here or to this email, to take it off the list."


class GitHub:
    def call(self, path, method="GET", data=None):
        request = urllib.request.Request(API + path, method=method, data=None if data is None else json.dumps(data).encode(), headers={
            "Authorization": f"Bearer {os.environ['GH_TOKEN']}", "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"})
        with urllib.request.urlopen(request, timeout=60) as answer:
            return json.load(answer)

    def pages(self, path):
        page, found = 1, []
        while True:
            some = self.call(f"{path}{'&' if '?' in path else '?'}per_page=100&page={page}")
            found += some
            if len(some) < 100:
                return found
            page += 1

    def posts(self):
        return [x for x in self.pages("/issues?state=open&sort=created&direction=asc") if "pull_request" not in x]

    def comments(self, number):
        return self.pages(f"/issues/{number}/comments")

    def comment(self, number, text):
        self.call(f"/issues/{number}/comments", "POST", {"body": text})

    def label(self, number, name):
        self.call(f"/issues/{number}/labels", "POST", {"labels": [name]})

    def unlabel(self, number, name):
        self.call(f"/issues/{number}/labels/{urllib.parse.quote(name)}", "DELETE")

    def close(self, number):
        self.call(f"/issues/{number}", "PATCH", {"state": "closed", "state_reason": "not_planned"})


def quoted(text):
    """Somebody else's words, so that they cannot mention people or format anything."""
    text = re.sub(r"\s+", " ", text.replace("`", "'")).strip()
    return f"`{text}`" if text else "-"


def removed(comments, owner):
    """Whether the owner asked to take the plan off. A reply by email has the quoted mail below the first line."""
    return any((x.get("user") or {}).get("login") == owner and re.match(r"\W*(remove|reject|delete)\b", x["body"] or "", re.I) for x in comments)


def sync(hub, owner, now, root=ROOT):
    index = root / "index.json"
    old = {x["id"]: x for x in json.loads(index.read_text("utf8"))["plans"]} if index.exists() else {}
    folder = root / "plans"
    folder.mkdir(exist_ok=True)
    listed = []
    for issue in hub.posts():
        if (issue.get("user") or {}).get("login") != owner:
            continue
        try:
            if entry := post(hub, owner, now, issue, old.get(issue["number"]), folder):
                listed.append(entry)
        except Exception as error:  # one odd post must not stop the others, or take a good plan off the list
            print(f"post {issue['number']}: {error!r}")
            if issue["number"] in old:
                listed.append(old[issue["number"]])
    keep = {x["id"] for x in listed}
    for file in folder.glob("*.json"):
        if not file.stem.isdigit() or int(file.stem) not in keep:
            file.unlink()
    lines = ",\n".join(json.dumps(x, ensure_ascii=False) for x in listed)
    # The month makes sure something changes now and then: GitHub stops timed runs in a repository where nothing happens for 60 days.
    index.write_text('{"version":1,"month":"' + now.strftime("%Y-%m") + '","plans":[\n' + lines + "\n]}\n", "utf8")


def post(hub, owner, now, issue, known, folder):
    """The entry for the list, or None if the plan is not on it."""
    number, labels = issue["number"], {x["name"] for x in issue["labels"]}
    if REFUSED in labels:
        return None
    # The first comment is the mail below.
    if issue["comments"] > 1 and removed(hub.comments(number), owner):
        hub.label(number, REFUSED)
        hub.close(number)
        return None
    code = hashlib.sha256((issue["body"] or "").encode()).hexdigest()[:16]
    file = folder / f"{number}.json"
    if known and known["code"] == code and file.exists():
        entry = known | {"official": OFFICIAL in labels}
    else:
        try:
            plan, said = read(issue["body"])
        except Bad as problem:
            hub.comment(number, f"This plan cannot be used. {problem}")
            hub.label(number, REFUSED)
            hub.close(number)
            return None
        file.write_text(json.dumps(plan, ensure_ascii=False, separators=(",", ":")), "utf8")
        entry = {
            "id": number, "name": plan["name"], "author": said["by"] or "Anonymous", "cfc": plan["cfc"], "phases": len(plan["phases"]), "mits": len(plan["entries"]),
            "about": said["about"], "updated": now.strftime("%Y-%m-%d"), "official": OFFICIAL in labels, "code": code}
        if not known:
            tell(hub, number, f"@{owner} somebody uploaded a mit plan. It is in the list now.\n\n- Plan: {quoted(plan['name'])}\n- Fight: {quoted(said['fight'])} (ID {plan['cfc']})\n"
                              f"- By: {quoted(entry['author'])}\n- About: {quoted(said['about'])}\n- {len(plan['phases'])} phases, {len(plan['entries'])} mits\n\n{HOW}")
    if DOWNVOTED in labels:
        tell(hub, number, f"@{owner} many players downvoted this plan.\n\n- Plan: {quoted(entry['name'])}\n- By: {quoted(entry['author'])}\n\nIt is still in the list. {HOW}")
        hub.unlabel(number, DOWNVOTED)
    return entry


def tell(hub, number, text):
    try:
        hub.comment(number, text)
    except OSError as error:  # the plan is fine without the mail
        print(f"post {number}: no comment, {error!r}")


if __name__ == "__main__":
    sync(GitHub(), os.environ["GITHUB_REPOSITORY_OWNER"], datetime.datetime.now(datetime.timezone.utc))
