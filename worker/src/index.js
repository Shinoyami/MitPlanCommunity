// Takes plans from the MitPlan plugin and posts them in the community repository, where sync.py checks them fully and the owner approves them.
// It exists so that the GitHub key does not have to be in the plugin, where anybody could take it.

const MARK = "MITPLAN1:";
const MAX_BODY = 70_000, MAX_PLAN = 60_000, MAX_JSON = 3_000_000;
const PER_PERSON = 5, PER_DAY = 60;

class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export default {
  async fetch(request, env) {
    try {
      if (new URL(request.url).pathname !== "/plans")
        throw new Refused(404, "Nothing here.");
      if (request.method !== "POST")
        throw new Refused(405, "Only uploads from MitPlan are taken here.");
      const upload = await read(request);
      await count(env, request.headers.get("CF-Connecting-IP") ?? "unknown");
      await post(env, upload);
      return answer(200, "Uploaded.");
    } catch (e) {
      if (e instanceof Refused)
        return answer(e.status, e.message);
      console.error(e);
      return answer(502, "The upload service has a problem. Try again later.");
    }
  },
};

const answer = (status, message) => Response.json({ message }, { status });

const line = (value, length) => (typeof value === "string" ? value : "").replace(/\p{Cc}+/gu, " ").trim().slice(0, length);

/** The upload, checked just enough to tell the player right away. */
async function read(request) {
  const damaged = new Refused(400, "That is not a plan. Update MitPlan and try again.");
  if (Number(request.headers.get("Content-Length")) > MAX_BODY)
    throw new Refused(413, "This plan is too big to upload.");
  const text = await request.text();
  if (text.length > MAX_BODY)
    throw new Refused(413, "This plan is too big to upload.");
  let sent, plan;
  try {
    sent = JSON.parse(text);
  } catch {
    throw damaged;
  }
  if (typeof sent?.plan !== "string" || !sent.plan.startsWith(MARK) || !/^[A-Za-z0-9+/=]+$/.test(sent.plan.slice(MARK.length)))
    throw damaged;
  if (sent.plan.length > MAX_PLAN)
    throw new Refused(413, "This plan is too big to upload.");
  const upload = { plan: sent.plan, by: line(sent.by, 40), about: line(sent.about, 300), fight: line(sent.fight, 100) };
  if (!upload.by)
    throw new Refused(400, "Write the name to show first.");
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

async function count(env, address) {
  const take = async (name, most) => (await env.LIMITS.get(env.LIMITS.idFromName(name)).fetch(`https://limits/?most=${most}`)).ok;
  if (!await take("person " + address, PER_PERSON))
    throw new Refused(429, `You can upload ${PER_PERSON} plans a day. Try again tomorrow.`);
  if (!await take("everybody", PER_DAY))
    throw new Refused(429, "Too many plans were uploaded today. Try again tomorrow.");
}

async function post(env, { plan, by, about, fight, name }) {
  const said = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify({ by, about, fight }))));
  const done = await fetch(`https://api.github.com/repos/${env.REPOSITORY}/issues`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "mitplan-upload" },
    body: JSON.stringify({
      title: name,
      body: `Uploaded from MitPlan. The details follow in a comment.\n\n<details><summary>Plan</summary>\n\n\`\`\`text\n${plan}\n\`\`\`\n\n</details>\n<!-- MITMETA1:${said} -->`,
    }),
  });
  if (!done.ok)
    throw new Error(`GitHub answered ${done.status}: ${(await done.text()).slice(0, 300)}`);
}

/** Counts the uploads of one address, or of everybody, over a day, and forgets them after that. */
export class Limits {
  constructor(state) {
    this.storage = state.storage;
  }

  async fetch(request) {
    const used = await this.storage.get("used") ?? 0;
    if (used >= Number(new URL(request.url).searchParams.get("most")))
      return new Response(null, { status: 429 });
    if (used === 0)
      await this.storage.setAlarm(Date.now() + 24 * 60 * 60 * 1000);
    await this.storage.put("used", used + 1);
    return new Response();
  }

  async alarm() {
    await this.storage.deleteAll();
  }
}
