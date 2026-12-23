import { afterEach, beforeEach, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import service, { Limits } from "../src/index.js";

const GOOD = { name: "My plan", cfc: 1100, phases: [{ name: "P1" }], entries: [{ id: "a", t: 5, skill: "reprisal" }] };
const pack = x => "MITPLAN1:" + gzipSync(typeof x === "string" ? x : JSON.stringify(x)).toString("base64");
const real = globalThis.fetch, log = console.error;
let posted, env, github;

beforeEach(() => {
  posted = [];
  github = 201;
  const objects = new Map();
  env = {
    REPOSITORY: "o/r", GITHUB_TOKEN: "key",
    LIMITS: {
      idFromName: x => x,
      get: name => {
        if (!objects.has(name)) {
          const kept = new Map();
          objects.set(name, new Limits({ storage: { get: async k => kept.get(k), put: async (k, v) => kept.set(k, v), setAlarm: async () => {}, deleteAll: async () => kept.clear() } }));
        }
        return { fetch: url => objects.get(name).fetch(new Request(url)), object: objects.get(name) };
      },
    },
  };
  globalThis.fetch = async (url, options) => {
    posted.push({ url, options, body: JSON.parse(options.body) });
    return new Response("{}", { status: github });
  };
  console.error = () => {};
});
afterEach(() => { globalThis.fetch = real; console.error = log; });

const send = async (body, { ip = "1.1.1.1", method = "POST", path = "/plans" } = {}) => {
  const got = await service.fetch(new Request("https://x" + path, { method, headers: { "CF-Connecting-IP": ip }, body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body) }), env);
  return [got.status, (await got.json()).message];
};

test("a good plan is posted", async () => {
  const about = "Für Uptime 日本\n@everyone --> <!--";
  expect(await send({ plan: pack(GOOD), by: " Bob ", about, fight: "FRU" })).toEqual([200, "Uploaded."]);
  const { url, options, body } = posted[0];
  expect(url).toBe("https://api.github.com/repos/o/r/issues");
  expect(options.headers.Authorization).toBe("Bearer key");
  expect(body.title).toBe("My plan");
  expect(body.body).not.toContain("@everyone");
  expect(JSON.parse(Buffer.from(body.body.match(/MITMETA1:(\S+)/)[1], "base64").toString())).toEqual({ by: "Bob", about: about.replace("\n", " "), fight: "FRU" });
  if (process.env.SAVE)
    await Bun.write(process.env.SAVE, body.body);
});

test("anything else is refused and not posted", async () => {
  const plan = pack(GOOD);
  for (const [body, status] of [
    ["", 400], ["null", 400], ["[]", 400], ["{", 400], [{ by: "Bob" }, 400], [{ by: "Bob", plan: 5 }, 400], [{ by: "Bob", plan: "MITPLAN1:```\n@x" }, 400],
    [{ by: "Bob", plan: "MITPLAN1:abcd" }, 400], [{ plan }, 400], [{ by: "\n", plan }, 400], [{ by: "Bob", plan: pack("null") }, 400], [{ by: "Bob", plan: pack({ ...GOOD, name: "" }) }, 400],
    [{ by: "Bob", plan: pack({ ...GOOD, cfc: 0 }) }, 400], [{ by: "Bob", plan: pack({ ...GOOD, entries: [] }) }, 400], [{ by: "Bob", plan: pack(" ".repeat(9_000_000)) }, 400],
    [{ by: "Bob", plan: "MITPLAN1:" + "A".repeat(61_000) }, 413], ["A".repeat(80_000), 413]])
    expect([JSON.stringify(body).slice(0, 60), (await send(body))[0]]).toEqual([JSON.stringify(body).slice(0, 60), status]);
  expect((await send(null, { method: "GET" }))[0]).toBe(405);
  expect((await send("{}", { path: "/" }))[0]).toBe(404);
  expect(posted).toEqual([]);
});

test("one person can upload five a day, everybody sixty", async () => {
  const good = { plan: pack(GOOD), by: "Bob" };
  for (let i = 0; i < 5; i++)
    expect((await send(good))[0]).toBe(200);
  expect(await send(good)).toEqual([429, "You can upload 5 plans a day. Try again tomorrow."]);
  for (let i = 0; i < 55; i++)
    expect((await send(good, { ip: "2.2.2." + i }))[0]).toBe(200);
  expect((await send(good, { ip: "3.3.3.3" }))[0]).toBe(429);
  expect(posted.length).toBe(60);
  await env.LIMITS.get("person 1.1.1.1").object.alarm();
  await env.LIMITS.get("everybody").object.alarm();
  expect((await send(good))[0]).toBe(200);
});

test("trouble with GitHub is told without details", async () => {
  github = 401;
  expect(await send({ plan: pack(GOOD), by: "Bob" })).toEqual([502, "The upload service has a problem. Try again later."]);
});
