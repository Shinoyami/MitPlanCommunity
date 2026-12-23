"""Makes index.json and plans/ from the open posts (issues) of this repository. A closed or deleted post is off the list."""
import hashlib
import json
import os
import pathlib
import urllib.request

from plan import Bad, read

ROOT = pathlib.Path(__file__).parent
API = f"{os.environ.get('GITHUB_API_URL', 'https://api.github.com')}/repos/{os.environ.get('GITHUB_REPOSITORY', '')}"
MOST_PER_PLAYER = 50


def api(path, method="GET", data=None):
    request = urllib.request.Request(API + path, method=method, data=None if data is None else json.dumps(data).encode(), headers={
        "Authorization": f"Bearer {os.environ['GH_TOKEN']}", "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"})
    with urllib.request.urlopen(request, timeout=60) as answer:
        return json.load(answer)


def posts():
    page, found = 1, []
    while True:
        some = api(f"/issues?state=open&sort=created&direction=asc&per_page=100&page={page}")
        found += [x for x in some if "pull_request" not in x]
        if len(some) < 100:
            return found
        page += 1


def sync(issues, answer, root=ROOT):
    """answer(number, text) tells the author how it went."""
    index = root / "index.json"
    before = json.loads(index.read_text("utf8")) if index.exists() else {}
    old = {x["id"]: x for x in before.get("plans", [])}
    # Posts that already heard what is wrong with them.
    told, refused = before.get("refused", {}), {}
    folder = root / "plans"
    folder.mkdir(exist_ok=True)
    listed, count = [], {}
    for issue in issues:
        number, author = issue["number"], (issue.get("user") or {}).get("login", "ghost")
        code = hashlib.sha256((issue["body"] or "").encode()).hexdigest()[:16]
        file = folder / f"{number}.json"
        count[author] = count.get(author, 0) + 1
        try:
            if count[author] > MOST_PER_PLAYER:
                raise Bad(f"You already have {MOST_PER_PLAYER} plans in the list. Close one of them first.")
            if number in old and old[number]["code"] == code and file.exists():
                listed.append(old[number] | {"author": author})
                continue
            plan, about = read(issue["body"])
        except Bad as problem:
            refused[str(number)] = code
            if told.get(str(number)) != code:
                answer(number, f"This plan could not be added. {problem}\n\nEdit this post to fix it. It is checked again by itself.")
            continue
        except Exception as error:  # one odd post must not stop the others
            print(f"post {number}: {error!r}")
            continue
        file.write_text(json.dumps(plan, ensure_ascii=False, separators=(",", ":")), "utf8")
        listed.append({
            "id": number, "name": plan["name"], "author": author, "cfc": plan["cfc"], "phases": len(plan["phases"]), "mits": len(plan["entries"]),
            "about": about, "updated": issue["updated_at"][:10], "code": code})
        if number not in old:
            answer(number, "Your plan is in the Community Mit Plan list now. It can take five minutes to show in MitPlan.\n\n"
                           "To change it, edit this post and paste the new version. To take it off the list, close it.")
    keep = {x["id"] for x in listed}
    for file in folder.glob("*.json"):
        if not file.stem.isdigit() or int(file.stem) not in keep:
            file.unlink()
    lines = ",\n".join(json.dumps(x, ensure_ascii=False) for x in listed)
    index.write_text('{"version":1,"refused":' + json.dumps(refused) + ',"plans":[\n' + lines + "\n]}\n", "utf8")


def tell(number, text):
    api(f"/issues/{number}/comments", "POST", {"body": text})


if __name__ == "__main__":
    sync(posts(), tell)
