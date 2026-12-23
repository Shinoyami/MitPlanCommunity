import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import service, { Community } from "../src/index.js";

const GOOD = { name: "My plan", cfc: 1100, phases: [{ name: "P1" }], entries: [{ id: "a", t: 5, skill: "reprisal" }] };
const pack = x => "MITPLAN1:" + gzipSync(typeof x === "string" ? x : JSON.stringify(x)).toString("base64");
const key = n => n.toString(16).padStart(32, "0");
const real = globalThis.fetch, log = console.error, now = Date.now;
let asked, env, hub, database, clock;

beforeEach(() => {
  asked = [];
  clock = now();
  Date.now = () => clock;
  database = new Database(":memory:");
  hub = { status: 200, state: "open", next: 1, plans: [] };
  env = { REPOSITORY: "o/r", GITHUB_TOKEN: "secret" };
  start();
  globalThis.fetch = async (url, options) => {
    const path = url.replace("https://api.github.com/repos/o/r", "");
    asked.push({ path, method: options.method, options, body: options.body && JSON.parse(options.body) });
    if (hub.status !== 200)
      return new Response("{}", { status: hub.status });
    if (path === "/contents/index.json")
      return Response.json({ plans: hub.plans });
    return Response.json(options.method === "POST" ? { number: hub.next++ } : { state: hub.state, path });
  };
  console.error = () => {};
});
afterEach(() => { globalThis.fetch = real; console.error = log; Date.now = now; });

/** Also what happens when Cloudflare starts the service again: only the database is left. */
function start() {
  const one = new Community({ storage: { sql: { exec: (query, ...values) => ({ toArray: () => database.query(query).all(...values) }) } } }, env);
  env.COMMUNITY = { idFromName: x => x, get: () => one };
}

async function send(path, body, ip = "1.1.1.1", method = "POST") {
  const got = await service.fetch(new Request("https://x" + path, { method, headers: { "CF-Connecting-IP": ip }, body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body) }), env);
  return [got.status, await got.json()];
}
const upload = (who = 1, change = {}, ip = `9.9.${who >> 8}.${who & 255}`, path = "/plans") => send(path, { key: key(who), plan: pack({ ...GOOD, ...change }), by: "Bob" }, ip);
const vote = (who, vote, plan = 1, ip = `8.8.${who >> 8}.${who & 255}`) => send(`/plans/${plan}/vote`, { key: key(who), vote }, ip);

test("a good plan is posted", async () => {
  const about = "Für Uptime 日本\n@everyone --> <!--";
  expect(await send("/plans", { key: key(1), plan: pack(GOOD), by: " Bob ", about, fight: "FRU" })).toEqual([200, { message: "Uploaded.", id: 1 }]);
  const { path, options, body } = asked[0];
  expect(path).toBe("/issues");
  expect(options.headers.Authorization).toBe("Bearer secret");
  expect(body.title).toBe("My plan");
  expect(body.body).not.toContain("@everyone");
  expect(body.body).not.toContain(key(1));
  expect(JSON.parse(Buffer.from(body.body.match(/MITMETA1:(\S+)/)[1], "base64").toString())).toEqual({ by: "Bob", about: about.replace("\n", " "), fight: "FRU" });
  if (process.env.SAVE)
    await Bun.write(process.env.SAVE, body.body);
});

test("a name is not needed", async () => {
  expect((await send("/plans", { key: key(1), plan: pack(GOOD) }))[0]).toBe(200);
});

test("anything else is refused and not posted", async () => {
  const plan = pack(GOOD), from = { key: key(1), by: "Bob" };
  for (const [body, status] of [
    ["", 400], ["null", 400], ["[]", 400], ["{", 400], [{ plan }, 400], [{ plan, key: "x" }, 400], [from, 400], [{ ...from, plan: 5 }, 400],
    [{ ...from, plan: "MITPLAN1:```\n@x" }, 400], [{ ...from, plan: "MITPLAN1:abcd" }, 400], [{ ...from, plan: pack("null") }, 400], [{ ...from, plan: pack({ ...GOOD, name: "" }) }, 400],
    [{ ...from, plan: pack({ ...GOOD, cfc: 0 }) }, 400], [{ ...from, plan: pack({ ...GOOD, entries: [] }) }, 400], [{ ...from, plan: pack(" ".repeat(9_000_000)) }, 400],
    [{ ...from, plan: "MITPLAN1:" + "A".repeat(61_000) }, 413], ["A".repeat(80_000), 413]])
    expect([JSON.stringify(body).slice(0, 60), (await send("/plans", body))[0]]).toEqual([JSON.stringify(body).slice(0, 60), status]);
  for (const path of ["/", "/plans/", "/plans/x", "/plans/1/votes", "/plans/1/vote/2", "/plans/1/downloads", "/plans/download", "/plans/../x"])
    expect((await send(path, "{}"))[0]).toBe(404);
  expect((await send("/plans/1/vote", null, "1.1.1.1", "GET"))[0]).toBe(405);
  expect(asked).toEqual([]);
});

test("one plan a day for each fight", async () => {
  expect((await upload())[0]).toBe(200);
  expect(await upload(1, {}, "7.7.7.7")).toEqual([429, { message: "You already uploaded a plan for this fight today. You can change that one, or upload another tomorrow." }]);
  expect((await upload(1, { cfc: 1200 }))[0]).toBe(200);
  expect((await upload(2))[0]).toBe(200);
  start();
  expect((await upload())[0]).toBe(429);
  clock += 25 * 60 * 60 * 1000;
  expect((await upload())[0]).toBe(200);
});

test("two at the same moment are two", async () => {
  expect((await Promise.all([upload(), upload(), upload()])).map(x => x[0]).sort()).toEqual([200, 429, 429]);
});

test("many keys from one place do not help", async () => {
  for (let i = 1; i <= 5; i++)
    expect((await upload(i, {}, "2001:db8:1:2:" + i + "::1"))[0]).toBe(200);
  expect((await upload(6, {}, "2001:db8:1:2:ffff::9"))[0]).toBe(429);
  expect((await upload(6, {}, "2001:db8:1:3::9"))[0]).toBe(200);
  for (let i = 7; i <= 60; i++)
    expect((await upload(i))[0]).toBe(200);
  expect((await upload(61))[0]).toBe(429);
});

test("a failed upload does not count", async () => {
  hub.status = 401;
  expect(await upload()).toEqual([502, { message: "The community service has a problem. Try again later." }]);
  hub.status = 200;
  expect((await upload())[0]).toBe(200);
});

test("only the uploader can change a plan, at any time", async () => {
  await upload();
  expect(await upload(1, { name: "Better" }, "5.5.5.5", "/plans/1")).toEqual([200, { message: "Changed.", id: 1 }]);
  expect([asked[1].method, asked[1].path, asked[1].body.title]).toEqual(["PATCH", "/issues/1", "Better"]);
  expect((await upload(2, {}, "9.9.0.1", "/plans/1"))[0]).toBe(403);
  expect((await upload(1, { cfc: 5 }, "9.9.0.1", "/plans/1"))[0]).toBe(400);
  expect((await upload(1, {}, "9.9.0.1", "/plans/7"))[0]).toBe(404);
  clock += 90 * 24 * 60 * 60 * 1000;
  start();
  expect((await upload(1, {}, "9.9.0.1", "/plans/1"))[0]).toBe(200);
  hub.state = "closed";
  expect((await upload(1, {}, "9.9.0.1", "/plans/1"))[0]).toBe(410);
  hub.status = 410;
  expect((await upload(1, {}, "9.9.0.1", "/plans/1"))[0]).toBe(410);
});

test("everybody has one vote and can change it", async () => {
  await upload();
  expect(await vote(2, 1)).toEqual([200, { message: "Voted.", up: 1, down: 0 }]);
  expect((await vote(2, 1))[1].up).toBe(1);
  expect((await vote(2, -1))[1]).toMatchObject({ up: 0, down: 1 });
  expect((await vote(3, 1))[1]).toMatchObject({ up: 1, down: 1 });
  expect((await vote(2, 0))[1]).toMatchObject({ up: 1, down: 0 });
  expect((await vote(1, 1))[0]).toBe(403);
  expect((await vote(2, 1, 9))[0]).toBe(404);
  for (const bad of [2, "1", null, undefined, 0.5])
    expect((await vote(2, bad))[0]).toBe(400);
});

test("one connection has three votes for a plan", async () => {
  await upload();
  for (let i = 2; i <= 4; i++)
    expect((await vote(i, -1, 1, "6.6.6.6"))[0]).toBe(200);
  expect((await vote(5, -1, 1, "6.6.6.6"))[0]).toBe(429);
  expect((await vote(4, 1, 1, "6.6.6.6"))[1]).toMatchObject({ up: 1, down: 2 });
});

test("the owner hears about many downvotes", async () => {
  const labels = () => asked.filter(x => x.path.endsWith("/labels")).map(x => [x.path, x.body.labels[0]]);
  await upload();
  for (let i = 2; i <= 5; i++)
    await vote(i, -1);
  expect(labels()).toEqual([]);
  hub.status = 500;
  expect((await vote(6, -1))[1].down).toBe(5);
  hub.status = 200;
  await vote(7, -1);
  expect(labels()).toEqual(Array(2).fill(["/issues/1/labels", "downvoted"]));
  for (let i = 8; i <= 12; i++)
    await vote(i, -1);
  expect(labels().length).toBe(2);
  await vote(13, -1);
  expect(labels().length).toBe(3);
});

test("more than 60% has to be downvotes", async () => {
  const labels = () => asked.filter(x => x.path.endsWith("/labels")).length;
  await upload();
  await vote(2, 1);
  await vote(3, 1);
  for (let i = 4; i <= 6; i++)
    await vote(i, -1);
  expect(labels()).toBe(0); // 3 of 5 is 60%
  expect((await vote(7, -1))[1]).toMatchObject({ up: 2, down: 4 });
  expect(labels()).toBe(1);
});

test("a liked plan is not reported", async () => {
  await upload();
  for (let i = 2; i <= 8; i++)
    await vote(i, 1);
  for (let i = 9; i <= 15; i++)
    await vote(i, -1);
  expect(asked.length).toBe(1);
});

test("the list has the votes, and asks GitHub only now and then", async () => {
  await upload();
  hub.plans = [{ id: 1, name: "My plan" }, { id: 50, name: "By the owner" }];
  await vote(2, 1);
  const get = async () => (await send("/plans", null, "1.1.1.1", "GET"))[1].plans;
  expect(await get()).toEqual([{ id: 1, name: "My plan", up: 1, down: 0, downloads: 0 }, { id: 50, name: "By the owner", up: 0, down: 0, downloads: 0 }]);
  await vote(3, -1);
  expect((await get())[0]).toMatchObject({ up: 1, down: 1, downloads: 0 });
  expect(asked.filter(x => x.method === "GET").length).toBe(1);
  clock += 20_000;
  hub.plans = [];
  hub.status = 500;
  expect((await get()).length).toBe(2);
  clock += 20_000;
  hub.status = 200;
  expect(await get()).toEqual([]);
  expect((await send("/plans/1", null, "1.1.1.1", "GET"))[1].path).toBe("/contents/plans/1.json");
});

test("no address or key is kept as it is", async () => {
  await upload();
  await vote(2, 1);
  const all = JSON.stringify(["plans", "votes", "acts"].map(x => database.query("SELECT * FROM " + x).all()));
  for (const x of [key(1), key(2), "9.9.0.1", "8.8.0.2"])
    expect(all).not.toContain(x);
});

test("a download counts once for everybody else", async () => {
  await upload();
  const download = async (who, ip = `8.8.8.${who}`) => (await send("/plans/1/download", { key: key(who) }, ip))[1].downloads;
  expect(await download(1)).toBe(0);
  expect(await download(2)).toBe(1);
  expect(await download(2, "5.5.5.5")).toBe(1);
  start();
  expect(await download(2)).toBe(1);
  expect(await download(3)).toBe(2);
  // Many keys in one place are still one place.
  for (let i = 10; i < 20; i++)
    await download(i, "6.6.6.6");
  hub.plans = [{ id: 1, name: "My plan" }, { id: 7, name: "Older" }];
  expect((await send("/plans", null, "1.1.1.1", "GET"))[1].plans).toEqual([
    { id: 1, name: "My plan", up: 0, down: 0, downloads: 5 }, { id: 7, name: "Older", up: 0, down: 0, downloads: 0 }]);
  expect((await send("/plans/7/download", { key: key(2) }))[0]).toBe(404);
  expect((await send("/plans/1/download", {}))[0]).toBe(400);
  expect((await send("/plans/1/download", null, "1.1.1.1", "GET"))[0]).toBe(405);
});

test("only the uploader can delete a plan", async () => {
  await upload(1);
  await upload(2);
  await vote(3, 1);
  await send("/plans/1/download", { key: key(3) });
  hub.plans = [{ id: 1, name: "My plan" }, { id: 2, name: "Other" }];
  const remove = who => send("/plans/1/delete", { key: key(who) });
  const ids = async () => (await send("/plans", null, "1.1.1.1", "GET"))[1].plans.map(x => x.id);
  expect((await remove(2))[0]).toBe(403);
  hub.status = 500;
  expect((await remove(1))[0]).toBe(502);
  hub.status = 200;
  expect(await ids()).toEqual([1, 2]);
  expect(await remove(1)).toEqual([200, { message: "Deleted.", id: 1 }]);
  const { path, method, body } = asked.at(-1);
  expect([path, method, body.state, body.body]).toEqual(["/issues/1", "PATCH", "closed", ""]);
  start();
  expect(await ids()).toEqual([2]);
  expect(database.query("SELECT (SELECT COUNT(*) FROM votes) + (SELECT COUNT(*) FROM downloads) + (SELECT COUNT(*) FROM counts) AS n").get().n).toBe(0);
  expect((await remove(1))[0]).toBe(404);
  expect((await vote(3, 1))[0]).toBe(404);
  // Deleting does not allow a second one on the same day.
  expect((await upload(1))[0]).toBe(429);
  // The owner of the list can be faster.
  hub.status = 410;
  expect((await send("/plans/2/delete", { key: key(2) }))[0]).toBe(200);
});
