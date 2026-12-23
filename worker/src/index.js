// The service behind the community plans in the MitPlan plugin: uploads, changes, removals, votes and downloads, all without a login.
// Plans are posted in the community repository, where sync.py checks them fully and makes the list. The service exists so that the
// GitHub key does not have to be in the plugin, where anybody could take it, and to count.

const MARK = "MITPLAN1:";
const MAX_BODY = 70_000, MAX_PLAN = 60_000, MAX_JSON = 3_000_000;
const DAY = 24 * 60 * 60 * 1000;
// A person can upload one plan a day for each fight. The rest stops somebody who pretends to be many people.
const UPLOADS_BY_ADDRESS = 5, UPLOADS_BY_ALL = 60, EDITS_BY_ADDRESS = 50, VOTES_BY_ADDRESS = 300, VOTERS_AT_ADDRESS = 3, DOWNLOADS_BY_ADDRESS = 500;
// The owner hears about a plan when more than this share of its votes are downvotes, and again whenever the downvotes have doubled.
// A few votes say nothing yet: the first downvote alone would be 100%.
const DOWNVOTED_PERCENT = 60, ENOUGH_VOTES = 5;
const LIST_AGE = 15_000;

class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export default {
  fetch: (request, env) => env.COMMUNITY.get(env.COMMUNITY.idFromName("all")).fetch(request),
};

const answer = (status, message, more) => Response.json({ message, ...more }, { status });

const line = (value, length) => (typeof value === "string" ? value : "").replace(/\p{Cc}+/gu, " ").trim().slice(0, length);

/** What the plugin sent. The key is a random secret of one installation: it stands for the player, without a login. */
async function sent(request) {
  if (Number(request.headers.get("Content-Length")) > MAX_BODY)
    throw new Refused(413, "This plan is too big to upload.");
  const text = await request.text();
  if (text.length > MAX_BODY)
    throw new Refused(413, "This plan is too big to upload.");
  try {
    const found = JSON.parse(text);
    if (/^[0-9a-f]{32,64}$/.test(found.key))
      return found;
  } catch {
    // told below
  }
  throw new Refused(400, "That did not come from MitPlan. Update it and try again.");
}

/** The upload, checked just enough to tell the player right away. */
async function read(sent) {
  const damaged = new Refused(400, "That is not a plan. Update MitPlan and try again.");
  if (typeof sent.plan !== "string" || !sent.plan.startsWith(MARK) || !/^[A-Za-z0-9+/=]+$/.test(sent.plan.slice(MARK.length)))
    throw damaged;
  if (sent.plan.length > MAX_PLAN)
    throw new Refused(413, "This plan is too big to upload.");
  let plan;
  const upload = { plan: sent.plan, by: line(sent.by, 40), about: line(sent.about, 300), fight: line(sent.fight, 100) };
  try {
    plan = JSON.parse(await unpack(sent.plan.slice(MARK.length)));
  } catch {
    throw damaged;
  }
  upload.name = line(plan?.name, 120);
  if (!upload.name)
    throw new Refused(400, "Give the plan a name first.");
  if (!Number.isInteger(plan.cfc) || plan.cfc <= 0)
    throw new Refused(400, "Pick the fight first.");
  if (!Array.isArray(plan.entries) || plan.entries.length === 0)
    throw new Refused(400, "This plan has no mits yet.");
  upload.cfc = plan.cfc;
  return upload;
}

async function unpack(encoded) {
  const bytes = Uint8Array.from(atob(encoded), x => x.charCodeAt(0));
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done)
      return new Blob(parts).text();
    size += value.length;
    // A small text can unpack to gigabytes.
    if (size > MAX_JSON) {
      await reader.cancel();
      throw new Error("too big");
    }
    parts.push(value);
  }
}

async function hash(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...bytes)).slice(0, 22);
}

/** One home has one IPv4 address, or one block of IPv6 addresses. */
function home(address) {
  if (!address.includes(":"))
    return address;
  const [front, back] = address.split("::").map(x => x.split(":").filter(Boolean));
  const parts = back ? [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back] : front;
  return parts.slice(0, 4).join(":");
}

/** Everything there is to remember: whose plan is whose, the votes, who downloaded what, and what was done in the last day. There is one of these. */
export class Community {
  constructor(state, env) {
    this.env = env;
    const sql = state.storage.sql;
    this.sql = (query, ...values) => sql.exec(query, ...values).toArray();
    this.sql("CREATE TABLE IF NOT EXISTS plans (id INTEGER PRIMARY KEY, person TEXT NOT NULL, cfc INTEGER NOT NULL, up INTEGER NOT NULL DEFAULT 0, down INTEGER NOT NULL DEFAULT 0, told INTEGER NOT NULL DEFAULT 0)");
    this.sql("CREATE TABLE IF NOT EXISTS votes (plan INTEGER NOT NULL, person TEXT NOT NULL, address TEXT NOT NULL, vote INTEGER NOT NULL, PRIMARY KEY (plan, person)) WITHOUT ROWID");
    this.sql("CREATE TABLE IF NOT EXISTS downloads (plan INTEGER NOT NULL, person TEXT NOT NULL, address TEXT NOT NULL, PRIMARY KEY (plan, person)) WITHOUT ROWID");
    this.sql("CREATE TABLE IF NOT EXISTS counts (plan INTEGER PRIMARY KEY, downloads INTEGER NOT NULL DEFAULT 0)");
    this.sql("CREATE TABLE IF NOT EXISTS removed (plan INTEGER PRIMARY KEY)");
    this.sql("CREATE TABLE IF NOT EXISTS acts (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, person TEXT NOT NULL, address TEXT NOT NULL, cfc INTEGER NOT NULL, at INTEGER NOT NULL)");
    this.sql("CREATE TABLE IF NOT EXISTS secret (salt TEXT NOT NULL)");
    if (this.sql("SELECT salt FROM secret").length === 0)
      this.sql("INSERT INTO secret VALUES (?)", crypto.randomUUID());
    this.salt = this.sql("SELECT salt FROM secret")[0].salt;
  }

  async fetch(request) {
    try {
      const path = new URL(request.url).pathname.match(/^\/plans(?:\/(\d{1,9})(?:\/(vote|download|delete))?)?$/);
      if (!path)
        throw new Refused(404, "Nothing here.");
      const [, id, what] = path;
      if (request.method === "GET" && !what)
        return id ? await this.plan(id) : await this.list();
      if (request.method !== "POST")
        throw new Refused(405, "Nothing here.");
      const said = await sent(request);
      const person = await hash(said.key), address = await hash(this.salt + home(request.headers.get("CF-Connecting-IP") ?? ""));
      if (what === "vote")
        return await this.vote(Number(id), person, address, said.vote);
      if (what === "delete")
        return await this.remove(Number(id), person);
      if (what)
        return this.download(Number(id), person, address);
      const upload = await read(said);
      return id ? await this.edit(Number(id), person, address, upload) : await this.upload(person, address, upload);
    } catch (e) {
      if (e instanceof Refused)
        return answer(e.status, e.message);
      console.error(e);
      return answer(502, "The community service has a problem. Try again later.");
    }
  }

  // ---------------------------------------------------------------------------------------------- reading

  async list() {
    if (!this.index || Date.now() - this.index.at > LIST_AGE) {
      const at = Date.now();
      try {
        this.index = { at, plans: (await (await this.github("GET", "/contents/index.json")).json()).plans };
      } catch (e) {
        if (!this.index)
          throw e;
        // An old list is better than none, and GitHub gets a pause.
        this.index.at = at;
      }
    }
    const known = new Map(this.sql("SELECT id, up, down, COALESCE(downloads, 0) AS downloads FROM plans LEFT JOIN counts ON plan = id").map(x => [x.id, x]));
    // GitHub needs a moment to take a removed one off its list.
    const removed = new Set(this.sql("SELECT plan FROM removed").map(x => x.plan));
    return Response.json({ plans: this.index.plans.filter(x => !removed.has(x.id)).map(x => ({ ...x, up: 0, down: 0, downloads: 0, ...known.get(x.id) })) });
  }

  async plan(id) {
    return new Response((await this.github("GET", `/contents/plans/${id}.json`)).body, { headers: { "Content-Type": "application/json" } });
  }

  // ---------------------------------------------------------------------------------------------- uploads

  async upload(person, address, upload) {
    this.forget();
    if (this.sql("SELECT 1 FROM acts WHERE kind = 'upload' AND person = ? AND cfc = ?", person, upload.cfc).length > 0)
      throw new Refused(429, "You already uploaded a plan for this fight today. You can change that one, or upload another tomorrow.");
    if (this.done("upload", address) >= UPLOADS_BY_ADDRESS || this.sql("SELECT COUNT(*) AS n FROM acts WHERE kind = 'upload'")[0].n >= UPLOADS_BY_ALL)
      throw new Refused(429, "Too many plans were uploaded today. Try again tomorrow.");
    // Counted before GitHub answers, so that two at the same time are two.
    const act = this.act("upload", person, address, upload.cfc);
    try {
      const { number } = await (await this.github("POST", "/issues", body(upload))).json();
      this.sql("INSERT INTO plans (id, person, cfc) VALUES (?, ?, ?)", number, person, upload.cfc);
      return answer(200, "Uploaded.", { id: number });
    } catch (e) {
      this.sql("DELETE FROM acts WHERE id = ?", act);
      throw e;
    }
  }

  async edit(id, person, address, upload) {
    const plan = this.known(id);
    if (plan.person !== person)
      throw new Refused(403, "Only the player who uploaded this plan can change it.");
    if (plan.cfc !== upload.cfc)
      throw new Refused(400, "The uploaded plan is for another fight. Make a new plan for this one.");
    this.forget();
    if (this.done("edit", address) >= EDITS_BY_ADDRESS)
      throw new Refused(429, "Too many changes today. Try again tomorrow.");
    this.act("edit", person, address, upload.cfc);
    const issue = await (await this.github("PATCH", `/issues/${id}`, body(upload))).json();
    if (issue.state !== "open")
      throw new Refused(410, "This plan was taken off the community list.");
    return answer(200, "Changed.", { id });
  }

  /** The post is emptied too, because a closed one can still be read. */
  async remove(id, person) {
    if (this.known(id).person !== person)
      throw new Refused(403, "Only the player who uploaded this plan can delete it.");
    try {
      await this.github("PATCH", `/issues/${id}`, { title: "Deleted by the player", body: "", state: "closed", state_reason: "not_planned" });
    } catch (e) {
      // Then it is gone already.
      if (!(e instanceof Refused))
        throw e;
    }
    this.sql("INSERT OR IGNORE INTO removed VALUES (?)", id);
    this.sql("DELETE FROM plans WHERE id = ?", id);
    for (const table of ["votes", "downloads", "counts"])
      this.sql(`DELETE FROM ${table} WHERE plan = ?`, id);
    return answer(200, "Deleted.", { id });
  }

  // ---------------------------------------------------------------------------------------------- votes

  async vote(id, person, address, vote) {
    if (![1, 0, -1].includes(vote))
      throw new Refused(400, "That is not a vote.");
    if (this.known(id).person === person)
      throw new Refused(403, "You cannot vote for your own plan.");
    this.forget();
    if (this.done("vote", address) >= VOTES_BY_ADDRESS)
      throw new Refused(429, "Too many votes today. Try again tomorrow.");
    if (vote !== 0 && this.sql("SELECT COUNT(*) AS n FROM votes WHERE plan = ? AND address = ? AND person <> ?", id, address, person)[0].n >= VOTERS_AT_ADDRESS)
      throw new Refused(429, "Too many people voted for this plan from your connection.");
    this.act("vote", person, address, 0);
    if (vote === 0)
      this.sql("DELETE FROM votes WHERE plan = ? AND person = ?", id, person);
    else
      this.sql("INSERT OR REPLACE INTO votes VALUES (?, ?, ?, ?)", id, person, address, vote);
    this.sql("UPDATE plans SET up = (SELECT COUNT(*) FROM votes WHERE plan = ? AND vote = 1), down = (SELECT COUNT(*) FROM votes WHERE plan = ? AND vote = -1) WHERE id = ?", id, id, id);
    const { up, down, told } = this.known(id);
    if (vote === -1 && up + down >= ENOUGH_VOTES && down * 100 > (up + down) * DOWNVOTED_PERCENT && down >= told * 2) {
      this.sql("UPDATE plans SET told = ? WHERE id = ?", down, id);
      try {
        await this.github("POST", `/issues/${id}/labels`, { labels: ["downvoted"] });
      } catch (e) {
        // The vote counts anyway, and the next downvote tries again.
        console.error(e);
        this.sql("UPDATE plans SET told = ? WHERE id = ?", told, id);
      }
    }
    return answer(200, "Voted.", { up, down });
  }

  // ---------------------------------------------------------------------------------------------- downloads

  /** Everybody counts once for each plan, and nobody for their own. Too much from one place is not counted, but that is no reason to bother the player. */
  download(id, person, address) {
    const plan = this.known(id);
    this.forget();
    if (plan.person !== person && this.done("download", address) < DOWNLOADS_BY_ADDRESS
      && this.sql("SELECT 1 FROM downloads WHERE plan = ? AND person = ?", id, person).length === 0
      && this.sql("SELECT COUNT(*) AS n FROM downloads WHERE plan = ? AND address = ?", id, address)[0].n < VOTERS_AT_ADDRESS) {
      this.act("download", person, address, 0);
      this.sql("INSERT INTO downloads VALUES (?, ?, ?)", id, person, address);
      this.sql("INSERT OR IGNORE INTO counts (plan) VALUES (?)", id);
      this.sql("UPDATE counts SET downloads = downloads + 1 WHERE plan = ?", id);
    }
    return answer(200, "Counted.", { downloads: this.sql("SELECT downloads FROM counts WHERE plan = ?", id)[0]?.downloads ?? 0 });
  }

  // ---------------------------------------------------------------------------------------------- small parts

  known(id) {
    const [plan] = this.sql("SELECT * FROM plans WHERE id = ?", id);
    if (!plan)
      throw new Refused(404, "This plan is not in the community list.");
    return plan;
  }

  done(kind, address) {
    return this.sql("SELECT COUNT(*) AS n FROM acts WHERE kind = ? AND address = ?", kind, address)[0].n;
  }

  act(kind, person, address, cfc) {
    return this.sql("INSERT INTO acts (kind, person, address, cfc, at) VALUES (?, ?, ?, ?, ?) RETURNING id", kind, person, address, cfc, Date.now())[0].id;
  }

  forget() {
    this.sql("DELETE FROM acts WHERE at < ?", Date.now() - DAY);
  }

  async github(method, path, data) {
    const got = await fetch(`https://api.github.com/repos/${this.env.REPOSITORY}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.env.GITHUB_TOKEN}`, Accept: method === "GET" ? "application/vnd.github.raw+json" : "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "mitplan-community",
      },
      body: data && JSON.stringify(data),
    });
    if (got.ok)
      return got;
    if (got.status === 404 || got.status === 410)
      throw new Refused(410, "This plan is not in the community list any more.");
    throw new Error(`GitHub answered ${got.status}: ${(await got.text()).slice(0, 300)}`);
  }
}

/** The post for a plan. */
function body({ plan, by, about, fight, name }) {
  const said = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify({ by, about, fight }))));
  return {
    title: name,
    body: `Uploaded from MitPlan. The details follow in a comment.\n\n<details><summary>Plan</summary>\n\n\`\`\`text\n${plan}\n\`\`\`\n\n</details>\n<!-- MITMETA1:${said} -->`,
  };
}
