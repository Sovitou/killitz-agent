// A browser that stays open between commands, so an agent can act step by step. It listens on a private pipe with a secret,
// answers with what changed and not with the whole page, and closes itself when nobody uses it.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { acts, identities, kindOf } from "./scan.mjs";
import { Plain, mark, privateDir, shown, sleep } from "./shared.mjs";
import { cleanName, hide, hideIn } from "./shape.mjs";
import { start } from "./signin.mjs";
import { openTab } from "./tab.mjs";

const IDLE = 10 * 60_000;
const fileFor = (cwd) => path.join(privateDir("sessions"), `${mark(path.resolve(cwd))}.json`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

export function current(cwd = process.cwd()) {
  const file = fileFor(cwd);
  if (!existsSync(file)) return null;
  const s = JSON.parse(readFileSync(file, "utf8"));
  if (s.pid && alive(s.pid)) return s;
  rmSync(file, { force: true });
  return null;
}

/** Starts the browser in the background and waits until its first page is ready. */
export async function openLive(options) {
  if (current()) throw new Plain("A session is already open here. Use goto to go to another page, or close it first.");
  const file = fileFor(process.cwd());
  const log = path.join(privateDir("sessions"), "last.log");
  writeFileSync(log, "", { mode: 0o600 });
  const child = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), "live.mjs"), JSON.stringify({ ...options, file, log })], { detached: true, stdio: "ignore", windowsHide: true, cwd: process.cwd() });
  child.unref();
  for (let i = 0; i < 300; i++) {
    await sleep(150);
    const words = readFileSync(log, "utf8");
    if (words.startsWith("error ")) throw new Plain(words.slice(6).trim());
    if (words.startsWith("ready")) return ask({ do: "look" });
    if (child.exitCode !== null) break;
  }
  throw new Plain("The browser didn't start in time.");
}

/** Sends one command to the open session. */
export function ask(message) {
  const s = current();
  if (!s) throw new Plain("No session is open here. Start with: open <link>");
  return new Promise((ok, no) => {
    const socket = connect(s.pipe);
    let text = "";
    socket.on("connect", () => socket.write(`${JSON.stringify({ secret: s.secret, ...message })}\n`));
    socket.on("data", (d) => (text += d));
    socket.on("error", () => no(new Plain("The session doesn't answer. Close it and open it again.")));
    socket.on("close", () => {
      try {
        const r = JSON.parse(text);
        if (r.error) no(new Plain(r.error));
        else ok(r.text);
      } catch {
        no(new Plain("The session ended before it answered."));
      }
    });
  });
}

async function serve({ link, dir, profile, rules, text, scheme, width, account, file, log, show }) {
  const set = path.join(dir, "raw", `live-${Date.now().toString(36)}`);
  mkdirSync(path.join(dir, "screens"), { recursive: true });
  mkdirSync(set, { recursive: true });
  const known = existsSync(path.join(dir, "schema/model.json")) ? JSON.parse(readFileSync(path.join(dir, "schema/model.json"), "utf8")) : null;
  const ids = new Set();
  const roots = new Set();
  const screenKind = (p) => kindOf(p, ids, roots);
  const screens = [];
  const recent = [];
  const patterns = (rules.reads ?? []).map((r) => new RegExp(r));
  const { chrome, done } = await start({ profile, show });
  const save = (c) => {
    identities(c.reply, ids);
    appendFileSync(path.join(set, "calls.jsonl"), `${JSON.stringify(c)}\n`);
    recent.push(c);
  };
  const tab = await openTab(chrome, { rules: { ...rules, reads: patterns }, text, scheme, width, save });
  const facts = { start: link, tech: [], storage: { local: [], session: [] }, structured: [], sockets: [], dialogs: [], stopped: 0, routes: [] };
  const keep = () => writeFileSync(path.join(set, "scan.json"), JSON.stringify({ when: new Date().toISOString(), live: true, account, signedIn: !!profile, screens: text ? screens : hideIn(screens), gaps: [], ids: [...ids], code: null, facts }));
  const prefix = path.basename(set).slice(-4);
  let last = "";
  let state = null;
  let place = null;

  const pathOf = (url) => { const u = new URL(url); return (/^#!?\//.test(u.hash) ? u.hash.replace(/^#!?/, "") : u.pathname).replace(/(.)\/+$/, "$1"); };
  /** Remembers a new page, or something new on this one. */
  async function note(opened) {
    const now = await tab.ask("KZA.state()");
    const moved = !state || pathOf(state.url) !== pathOf(now.url);
    if (!moved && now.layers <= state.layers && now.mark === state.mark) return false;
    const id = `${prefix}${screens.length + 1}`;
    const [about, outline, forms, tables, links] = await tab.ask("[KZA.about(), KZA.outline({ max: 5000 }), KZA.forms(), KZA.tables(), KZA.links()]");
    for (const u of links.menu) if (u.startsWith(new URL(now.url).origin)) roots.add(pathOf(u).split("/")[1]);
    writeFileSync(path.join(dir, "screens", `${id}.jpg`), await tab.picture({ full: moved }));
    const trail = moved ? null : [...(place?.opened ?? []), opened];
    place = { id, url: now.url, path: screenKind(pathOf(now.url)), ...(trail ? { opened: trail, kind: now.layers > (state?.layers ?? 0) ? now.kind : "part of the page" } : { links: links.all.filter((u) => u.startsWith(new URL(now.url).origin)).map((u) => screenKind(pathOf(u))).filter((x, i, all) => all.indexOf(x) === i).slice(0, 60) }), title: about.title, heading: trail ? now.title || opened : about.heading, regions: about.regions, outline, forms, tables, actions: [], tries: [], picture: id };
    screens.push(place);
    for (const k of ["local", "session"]) facts.storage[k] = [...new Set([...facts.storage[k], ...about.storage[k].map(cleanName)])];
    tab.rec.at.screen = id;
    state = now;
    keep();
    return true;
  }
  /** Only the lines that weren't there before. The page as a whole costs far more to read. */
  async function changed(all) {
    const next = await tab.ask(`KZA.outline(${JSON.stringify(all ? { all: true, max: 20000 } : {})})`);
    const before = new Set(last.split("\n"));
    const fresh = next.split("\n").filter((l) => !before.has(l));
    const whole = !last || all || fresh.length > next.split("\n").length * 0.6;
    last = next;
    return whole ? next : fresh.length ? `New on the page:\n${fresh.join("\n")}` : "Nothing new on the page.";
  }
  const traffic = () => {
    const lines = recent.splice(0).filter((c) => c.kind === "api").map((c) => `${c.stopped ? "stopped " : ""}${c.graphql ? c.graphql.map((g) => g.name).join(", ") : `${c.method} ${kindOf(c.path, ids)}`}${c.status ? ` ${c.status}` : ""}${c.stopped && c.request?.props ? ` { ${Object.keys(c.request.props).join(", ")} }` : ""}`);
    return lines.length ? `Server: ${[...new Set(lines)].join("; ")}\n` : "";
  };
  async function acted(label, run) {
    tab.rec.at.step = label;
    recent.length = 0;
    const calls = tab.rec.notes.dialogs.length;
    await run();
    await tab.rec.quiet(350, 5000);
    const action = { press: label.replace(/^\w+ "?|"$/g, ""), does: "nothing we could see" };
    const from = place;
    const sends = recent.filter((c) => c.stopped).map((c) => `${c.method} ${kindOf(c.path, ids)}`);
    if (await note(action.press)) action.does = place.opened ? `shows ${place.kind}${place.heading ? ` "${place.heading}"` : ""}` : `opens ${place.path}`;
    if (sends.length) Object.assign(action, { does: "sends", sends: [...new Set(sends)] });
    from?.actions.push(action);
    const says = await tab.ask("KZA.complaints()");
    // What a form asked for and what it sent belong together.
    if (sends.length || says.length) {
      const form = from?.forms.find((f) => f.submit === action.press) ?? from?.forms.at(-1);
      if (form) from.tries.push({ form: form.title || form.submit, says: says.map((words) => ({ when: "sent", words })), sends: [...new Set(sends)] });
    }
    keep();
    const boxes = tab.rec.notes.dialogs.slice(calls).map((d) => `The page asked: "${d.message}". It was answered with ${d.type === "beforeunload" ? "yes" : "no"}.\n`).join("");
    return `${boxes}${traffic()}${says.length ? `It says: ${says.join("; ")}\n` : ""}${await changed()}`;
  }

  const commands = {
    look: async ({ all }) => { last = ""; return `${await tab.tab.evaluate("location.href")}\n${await changed(all)}`; },
    goto: async ({ to }) => {
      const url = new URL(to, await tab.tab.evaluate("location.href")).href;
      if (new URL(url).origin !== new URL(link).origin) throw new Plain("That is another site. Open a session for it on its own.");
      if (acts(url)) throw new Plain("That address looks like it does something, so it wasn't opened.");
      return acted(`Go to ${url}`, async () => { last = ""; await tab.goto(url); });
    },
    back: () => acted("Go back", async () => { last = ""; await tab.back(); }),
    async click({ ref }) {
      const p = await tab.ask(`KZA.point(${JSON.stringify(ref)})`);
      if (/\b(log|sign) ?-?(out|off)\b/i.test(p.name)) throw new Plain(`"${p.name}" would end the sign-in, so it wasn't pressed.`);
      if (p.href && acts(p.href, p.name) && !rules.writes.length) throw new Plain(`"${p.name}" looks like it changes something, so it wasn't pressed.`);
      return acted(`Click "${p.name}"`, () => tab.click(ref));
    },
    type: ({ ref, text: words }) => acted(`Type in ${ref}`, () => tab.type(ref, words)),
    press: ({ key }) => acted(`Press ${key}`, () => tab.press(key)),
    async fill() {
      const forms = await tab.ask("KZA.forms()");
      if (!forms.length) throw new Plain("There is no form on this page.");
      await tab.rec.holdSockets(true);
      await tab.ask(`KZA.fill(${forms.length - 1})`);
      last = "";
      return `Filled "${forms.at(-1).title || forms.at(-1).submit}" with invented values. Send it with ${await tab.ask(`KZA.submitOf(${forms.length - 1})`)}.\n${await changed()}`;
    },
    async shot() {
      const at = path.join(dir, "screens", `${prefix}-view.jpg`);
      writeFileSync(at, await tab.picture({ full: false }));
      return `Saved ${shown(at)}`;
    },
    /** Reads one more record the way the app does. Only from addresses the app itself used. */
    async get({ to }) {
      const url = new URL(to, new URL(link).origin);
      const same = (a, b) => { const [x, y] = [a.split("/"), b.split("/")]; return x.length === y.length && x.every((p, i) => p === y[i] || p.startsWith("{")); };
      const ops = known?.operations ?? [];
      const op = ops.find((o) => o.method === "GET" && o.source === "seen" && same(o.path, url.pathname));
      const origin = to.startsWith("http") ? url.origin : op?.origin;
      if (!op || origin !== op.origin) throw new Plain("The app never asked for that address, so neither will this. The ones it uses are in references/api.md, marked seen.");
      const headers = tab.rec.headers.get(op.origin) ?? {};
      tab.rec.at.step = `Read ${op.path}`;
      const r = await tab.tab.evaluate(`fetch(${JSON.stringify(op.origin + url.pathname + url.search)}, { headers: ${JSON.stringify(headers)}, credentials: ${JSON.stringify(op.auth.includes("cookie") ? "include" : "same-origin")} }).then(async (r) => ({ status: r.status, body: (await r.text()).slice(0, 6000) }))`);
      await tab.rec.quiet(200, 2000);
      return `${r.status}\n${r.body}`;
    },
    status: async () => `Open: ${await tab.tab.evaluate("location.href")}\nSaved so far: ${screens.length} screens`,
  };

  let timer;
  let closing = false;
  const quit = async () => {
    if (closing) return;
    closing = true;
    server.close();
    rmSync(file, { force: true });
    facts.stopped = tab.rec.notes.stopped;
    facts.dialogs = text ? tab.rec.notes.dialogs : tab.rec.notes.dialogs.map((d) => ({ ...d, message: hide(d.message) }));
    facts.sockets = [...tab.rec.notes.sockets];
    if (screens.length) keep();
    await done().catch(() => {});
  };
  const secret = randomBytes(24).toString("hex");
  const pipe = process.platform === "win32" ? `\\\\.\\pipe\\killitz-${randomBytes(8).toString("hex")}` : path.join(privateDir("sessions"), `${randomBytes(6).toString("hex")}.sock`);
  let queue = Promise.resolve();
  const server = createServer((socket) => {
    let words = "";
    socket.on("error", () => {});
    socket.on("data", (d) => {
      words += d;
      if (!words.includes("\n")) return;
      let m;
      try { m = JSON.parse(words); } catch { return socket.destroy(); }
      if (m.secret !== secret) return socket.destroy();
      clearTimeout(timer);
      timer = setTimeout(() => quit().then(() => process.exit(0)), IDLE);
      queue = queue.then(async () => {
        const answer = m.do === "close" ? await quit().then(() => ({ text: `Closed. ${screens.length} screens were added.` })) : await Promise.resolve().then(() => { const run = commands[m.do]; if (!run) throw new Plain(`Unknown command: ${m.do}`); return run(m); }).then((t) => ({ text: t }), (e) => ({ error: e.message.replace(/^Error: /, "").split("\n")[0] }));
        socket.end(JSON.stringify(answer), () => m.do === "close" && process.exit(0));
      });
    });
  });
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => quit().then(() => process.exit(0)));
  await new Promise((r) => server.listen(pipe, r));
  await tab.goto(link);
  await note(null);
  timer = setTimeout(() => quit().then(() => process.exit(0)), IDLE);
  writeFileSync(file, JSON.stringify({ pid: process.pid, pipe, secret, dir, link }), { mode: 0o600 });
  writeFileSync(log, "ready");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = JSON.parse(process.argv[2]);
  await serve(options).catch((e) => { writeFileSync(options.log, `error ${e.message.split("\n")[0]}`); process.exit(1); });
}
