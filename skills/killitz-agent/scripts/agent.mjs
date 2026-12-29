#!/usr/bin/env node
// Killitz Agent: studies a web app without anyone clicking, and writes what it found as a package an agent can build from.
// Needs Node 20 or later and Chrome. It calls no AI and installs nothing.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { appendFile, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HELP = `Killitz Agent

Study an app
  scan <link>            Open every kind of screen, record the API, try the forms and write the package. Nothing is saved on the site
  signin <link>          Open Chrome once so a person can sign in. Later commands use it on their own
  build <folder>         Write the package again from what was recorded

Look closer, only where the package says something is unknown
  open <link>            Start a session that stays open
  look [--all]           The page as text, with a reference for everything you can use
  click <ref>            type <ref> <text>    press <key>    fill    goto <link>    back    shot
  get <address>          Read an address the app itself uses, with its sign-in. Reading only
  close                  End it, and add what was seen to the package
  Join steps with --then, such as: click e5 --then type e9 "Ann" --then press Enter

Check your version
  verify <your link> <folder>    What is missing or different

Options for scan
  --pages <n>       Screens to open at most (default 40, most 300)
  --per-kind <n>    Screens of the same kind, such as two articles (default 2)
  --clicks <n>      Buttons to try on each kind of screen (default 12)
  --minutes <n>     Stop after this long (default 10)
  --tabs <n>        Tabs side by side (default 2, most 6)
  --design <n>      Also capture the exact design of this many screens (default 3, 0 for none)
  --no-forms        Don't try the forms
  --account <name>  Use, or make, a second sign-in for the same site. Scan with two to see what each may do
  --signed-out      Don't use the saved sign-in
  --samples         Keep texts and values too. Without it only their kind is kept
  --allow-read <pattern>  A POST address that only reads, when the app needs it to show anything
  --out <folder>    Where to write (default .killitz/<site>-app)
  --width <px>  --dark  --show

Options for signin
  --list  --forget  --export <file>  --import <file>

--allow-writes <host> lets this command change things on that host, and nowhere else: --allow-writes localhost, or --allow-writes example.com.
Give it once for each host the app saves to`;

const { values: o, positionals } = (() => {
  try {
    return parseArgs({ allowPositionals: true, options: { pages: { type: "string", default: "40" }, "per-kind": { type: "string", default: "2" }, clicks: { type: "string", default: "12" }, minutes: { type: "string", default: "10" }, tabs: { type: "string", default: "2" }, design: { type: "string", default: "3" }, "no-forms": { type: "boolean" }, account: { type: "string" }, "signed-out": { type: "boolean" }, samples: { type: "boolean" }, "allow-read": { type: "string", multiple: true, default: [] }, "allow-writes": { type: "string", multiple: true, default: [] }, out: { type: "string" }, width: { type: "string", default: "1440" }, dark: { type: "boolean" }, show: { type: "boolean" }, all: { type: "boolean" }, list: { type: "boolean" }, forget: { type: "boolean" }, export: { type: "string" }, import: { type: "string" }, help: { type: "boolean", short: "h" } }, args: process.argv.slice(2).map((a) => (a === "--then" ? "\u0000then" : a)) });
  } catch (e) {
    console.error(`${e.message}\n\n${HELP}`);
    process.exit(1);
  }
})();
if (o.help || !positionals.length) {
  console.log(HELP);
  process.exit(0);
}
const { Plain, address, killitz, shown, siteName } = await import("./shared.mjs");
const [command, ...rest] = positionals;
const number = (name, min, max) => { const n = Number(o[name]); if (!Number.isInteger(n) || n < min || n > max) throw new Plain(`--${name} must be a whole number from ${min} to ${max}.`); return n; };
// Relative to where the command is run from, so the agent can paste it.
const cmd = `node ${shown(fileURLToPath(import.meta.url))}`;

function rulesFor(link, signedIn) {
  const host = new URL(link).hostname;
  const local = /^(localhost|127\.0\.0\.1|\[::1\]|.+\.(localhost|test))$/.test(host);
  const writes = o["allow-writes"].map((h) => h.toLowerCase());
  const covers = (h) => (h === "localhost" ? local : h.includes(".") && (host === h || host.endsWith(`.${h}`)));
  if (writes.length && !writes.some(covers)) throw new Plain(`Writes stay off for ${host}. If this is your own app, say its name: --allow-writes ${host}`);
  return { writes, reads: o["allow-read"], signedIn };
}
const outFor = (link) => path.resolve(o.out ?? path.join(".killitz", `${siteName(link)}-app`));
const settings = (link, profile) => ({ rules: rulesFor(link, !!profile), text: !!o.samples, scheme: o.dark ? "dark" : "light", width: number("width", 320, 3840) });

async function study(link, dir, { profile, account, set, pages, tabs, sitemap = true, say }) {
  const { scan } = await import("./scan.mjs");
  const { start } = await import("./signin.mjs");
  const at = path.join(dir, "raw", set);
  await rm(at, { recursive: true, force: true });
  await mkdir(at, { recursive: true });
  await mkdir(path.join(dir, "screens"), { recursive: true });
  for (const f of await readdir(path.join(dir, "screens"))) if (f.startsWith(`${set}-`)) await rm(path.join(dir, "screens", f));
  const s = settings(link, profile);
  const { chrome, done } = await start({ profile, show: o.show });
  let writing = Promise.resolve();
  try {
    const result = await scan(chrome, link, { ...s, rules: { ...s.rules, reads: s.rules.reads.map((r) => new RegExp(r)) }, pages, tabs, sitemap, perKind: number("per-kind", 1, 20), clicks: number("clicks", 0, 60), minutes: number("minutes", 1, 120), tryForms: !o["no-forms"] }, {
      call: (c) => { const line = `${JSON.stringify({ ...c, screen: c.screen && `${set}-${c.screen}` })}\n`; writing = writing.then(() => appendFile(path.join(at, "calls.jsonl"), line, { mode: 0o600 })); },
      picture: (name, bytes) => writeFileSync(path.join(dir, "screens", `${set}-${name}.jpg`), bytes),
    }, say);
    await writing;
    // Two scans, such as two accounts, must not mix up their screens.
    const screens = result.screens.map((x) => ({ ...x, id: `${set}-${x.id}`, picture: `${set}-${x.picture}`, actions: x.actions.map((a) => (a.state ? { ...a, state: `${set}-${a.state}` } : a)) }));
    await writeFile(path.join(at, "scan.json"), JSON.stringify({ when: new Date().toISOString(), account, signedIn: !!profile, ...result, screens, ids: [...result.ids] }), { mode: 0o600 });
    return { ...result, screens };
  } finally {
    await done();
  }
}

const commands = {
  async scan() {
    const { savedSignIn } = await import("./signin.mjs");
    const { checkFolder, writePackage } = await import("./package.mjs");
    const link = address(rest[0] ?? (() => { throw new Plain("Give a link to scan."); })());
    const dir = outFor(link);
    checkFolder(dir);
    const profile = o["signed-out"] ? null : savedSignIn(link, o.account);
    if (o.account && !profile) throw new Plain(`There is no sign-in called ${o.account} for ${siteName(link)}. Make it with: signin ${link} --account ${o.account}`);
    const [pages, tabs, design] = [number("pages", 1, 300), number("tabs", 1, 6), number("design", 0, 50)];
    console.log(profile ? `Signed in${o.account ? ` as ${o.account}` : ""}. Nothing will be changed in the account.` : "Signed out. If the app is behind a sign-in, run signin first.");
    const began = Date.now();
    const set = o.account ? o.account.replace(/[^\w-]+/g, "-") : profile ? "in" : "out";
    const result = await study(link, dir, { profile, account: o.account, set, pages, tabs, say: console.log });
    if (!result.screens.length) throw new Plain(result.facts.wall ? `The site shows a ${result.facts.wall}. Killitz doesn't go around those. Try the Killitz extension in your own Chrome.` : `Nothing could be opened. ${result.gaps[0]?.what ?? ""}`);
    if (profile && result.screens[0].signIn) console.log("The saved sign-in no longer works: the site asks for it again. Run signin again.");
    if (design) await captureDesign(link, dir, result.screens, design, profile);
    const { numbers: n } = await writePackage(dir, { site: siteName(link), link, cmd });
    console.log(`\nSaved to ${shown(dir)} in ${Math.round((Date.now() - began) / 1000)}s
  ${n.screens} kinds of screen in ${n.states} states, ${n.forms} forms
  ${n.records} records, ${n.operations} operations (${n.seen} seen, ${n.stopped} stopped on the way out, ${n.code} only in the code)
  ${result.facts.stopped} requests that could change something were stopped
Read ${shown(path.join(dir, "SKILL.md"))} first. ${n.gaps} things are still unknown: references/gaps.md`);
  },
  async signin() {
    const s = await import("./signin.mjs");
    if (o.list) { const all = s.listSignIns(); return console.log(all.length ? all.join("\n") : "No saved sign-ins."); }
    const link = address(rest[0] ?? (() => { throw new Plain("Give the link of the app to sign in to."); })());
    if (o.forget) return console.log((await s.forget(link, o.account)) ? `Forgot the sign-in for ${siteName(link)}.` : "There was nothing to forget.");
    if (o.export) { const n = await s.exportSignIn(link, o.account, path.resolve(o.export)); return console.log(`Saved ${n.cookies} cookies and ${n.local} other values to ${shown(path.resolve(o.export))}. Whoever has this file is signed in as you. Delete it once it is on the other computer.`); }
    if (o.import) { await s.importSignIn(link, o.account, path.resolve(o.import)); return console.log(`Signed in to ${siteName(link)}. Delete the file now.`); }
    console.log(`A Chrome window opens. Sign in to ${siteName(link)} there, then close the window${process.platform === "darwin" ? " with Cmd+Q" : ""}.`);
    const count = await s.signIn(link, o.account);
    console.log(count ? `Saved on this computer. scan and open use it from now on. Remove it with: signin ${link} --forget` : "The window was closed, but the site left nothing that says you are signed in. Try again.");
  },
  async build() {
    const dir = path.resolve(rest[0] ?? o.out ?? ".");
    await rebuild(dir);
    console.log(`Wrote ${shown(dir)} again.`);
  },
  async verify() {
    const { readRaw, writePackage } = await import("./package.mjs");
    const { compare, report } = await import("./verify.mjs");
    const link = address(rest[0] ?? (() => { throw new Plain("Give the link of your version, and the folder of the package."); })());
    const dir = path.resolve(rest[1] ?? (() => { throw new Plain("Give the folder of the package, such as .killitz/example.com-app"); })());
    const file = path.join(dir, "schema/model.json");
    if (!existsSync(file)) throw new Plain(`${rest[1]} is not a package. Run scan first.`);
    const theirs = { model: JSON.parse(readFileSync(file, "utf8")), ...readRaw(dir) };
    const { savedSignIn } = await import("./signin.mjs");
    const own = path.join(dir, "raw", "..", "mine");
    await rm(own, { recursive: true, force: true });
    await study(link, own, { profile: o["signed-out"] ? null : savedSignIn(link, o.account), set: "mine", pages: number("pages", 1, 300), tabs: number("tabs", 1, 6), sitemap: false, say: () => {} });
    const { model, raw } = await writePackage(own, { site: siteName(link), link, cmd });
    const result = compare(theirs, { model, screens: raw.screens });
    const looks = await compareLook(link, dir);
    await writeFile(path.join(dir, "verify.md"), report(result, { site: theirs.model.site, mine: link, design: looks }));
    for (const [name, list] of Object.entries(result)) if (list.length) console.log(`${name}: ${list.filter((x) => x.ok).length} of ${list.length}${list.some((x) => !x.ok) ? `\n${list.filter((x) => !x.ok).slice(0, 12).map((x) => `  ✗ ${x.name}: ${x.why}`).join("\n")}` : ""}`);
    for (const l of looks) console.log(`look: ${l}`);
    console.log(`Saved to ${shown(path.join(dir, "verify.md"))}`);
  },
  async open() {
    const { openLive } = await import("./live.mjs");
    const { savedSignIn } = await import("./signin.mjs");
    const link = address(rest[0] ?? (() => { throw new Plain("Give a link to open."); })());
    const profile = o["signed-out"] ? null : savedSignIn(link, o.account);
    (await import("./package.mjs")).checkFolder(outFor(link));
    console.log(await openLive({ link, dir: outFor(link), profile, account: o.account, show: o.show, ...settings(link, profile) }));
  },
};

/** The exact look of the most telling screens, with the /killitz skill. */
async function captureDesign(link, dir, screens, count, profile) {
  const seen = new Set();
  const list = screens.filter((s) => !s.opened && !seen.has(s.path) && seen.add(s.path)).slice(0, count).map((s) => s.url);
  if (!list.length) return;
  console.log(`Capturing the exact design of ${list.length} screen${list.length === 1 ? "" : "s"} …`);
  const file = path.join(dir, "raw", "design-pages.json");
  await writeFile(file, JSON.stringify(list));
  await rm(path.join(dir, "design"), { recursive: true, force: true });
  await new Promise((ok) => execFile(process.execPath, [killitz, "capture", link, "--list", file, "--out", path.join(dir, "design"), "--width", o.width, "--read-only", ...(profile ? ["--profile", profile] : []), ...(o.dark ? ["--dark"] : [])], { timeout: 12 * 60_000, maxBuffer: 1e8 }, (e, out, err) => {
    if (e) console.log(`The design was not captured: ${(err || out || e.message).trim().split("\n").at(-1)}`);
    else for (const l of out.split("\n").filter((x) => /^(Check|✗)/.test(x))) console.log(`  ${l}`);
    ok();
  }));
}
async function compareLook(link, dir) {
  const pages = path.join(dir, "design/pages");
  const out = [];
  for (const name of existsSync(pages) ? await readdir(pages) : []) {
    const info = path.join(pages, name, "parts.json");
    if (!existsSync(info)) continue;
    const u = new URL(JSON.parse(readFileSync(info, "utf8")).url);
    const said = await new Promise((ok) => execFile(process.execPath, [killitz, "compare", new URL(u.pathname + u.search + u.hash, link).href, path.join(pages, name), "--read-only"], { timeout: 3 * 60_000, maxBuffer: 1e8 }, (e, stdout) => ok(stdout)));
    const match = /Match: ([\d.]+)%/.exec(said)?.[1];
    if (match) out.push(`${u.pathname}: ${match}% the same. See design/pages/${name}/diff.png`);
  }
  return out;
}
async function rebuild(dir) {
  const { writePackage } = await import("./package.mjs");
  const file = path.join(dir, "schema/model.json");
  const raw = existsSync(path.join(dir, "raw")) ? await readdir(path.join(dir, "raw")) : [];
  const first = raw.map((s) => path.join(dir, "raw", s, "scan.json")).find((f) => existsSync(f));
  if (!first) throw new Plain(`There is no recording in ${shown(dir)}. Run scan first.`);
  const link = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).link : JSON.parse(readFileSync(first, "utf8")).facts.start;
  return writePackage(dir, { site: siteName(link), link, cmd });
}

/** click e5 --then type e9 "Ann": several steps for the price of one command. */
async function steps() {
  const { ask, current } = await import("./live.mjs");
  const all = [[]];
  for (const p of positionals) if (p === "\u0000then") all.push([]); else all.at(-1).push(p);
  const session = current();
  for (const [name, ...a] of all) {
    const message = { look: { all: o.all }, click: { ref: a[0] }, type: { ref: a[0], text: a.slice(1).join(" ") }, press: { key: a[0] }, fill: {}, goto: { to: a[0] }, back: {}, shot: {}, get: { to: a[0] }, status: {}, close: {} }[name];
    if (!message) throw new Plain(`Unknown command: ${name}\n\n${HELP}`);
    if (/^(click|type|press|goto|get)$/.test(name) && !a.length) throw new Plain(`${name} needs something: ${{ click: "a reference from look, such as e5", type: "a reference and the text", press: "a key, such as Enter", goto: "a link", get: "an address from references/api.md" }[name]}`);
    const said = await ask({ do: name, ...message });
    if (all.length > 1) console.log(`> ${[name, ...a].join(" ")}`);
    console.log(said);
    if (name === "close" && session) await rebuild(session.dir).then(() => console.log(`The package in ${shown(session.dir)} is up to date.`));
  }
}

try {
  await (Object.hasOwn(commands, command) ? commands[command]() : steps());
} catch (e) {
  // A plain message is for the person or the agent. Anything else is a fault of ours, and says where it is.
  console.error(e instanceof Plain ? e.message : process.env.KILLITZ_DEBUG ? e.stack : `Something went wrong: ${e.message}`);
  process.exitCode = 1;
}
