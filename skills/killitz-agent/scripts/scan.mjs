// Studies a whole app on its own: every kind of screen, what opens on it, what its forms send and what its server answers.
// No AI takes part. What it couldn't reach goes into `gaps`, which is all an agent has to look at afterwards.
import { laterFiles, readScripts } from "./code.mjs";
import { dataIn, readFlight } from "./recorder.mjs";
import { Plain, mark, site as S, sleep } from "./shared.mjs";
import { ID_FORMATS, cleanName, hide, hideIn, isIdLike, isPrivatePart } from "./shape.mjs";
import { openTab } from "./tab.mjs";

const IDENTITY = /^(_?id|uuid|slug|username|handle|key|code|number|permalink)$|(_id|Id|_slug|Slug)$/;

/** Every mark of a value that names a record, so that an address holding the same value is known to hold a parameter. */
export function identities(shape, into, name = "") {
  if (!shape) return into;
  if (shape.h && shape.k !== "float" && (IDENTITY.test(name) || ID_FORMATS.has(shape.f))) into.add(shape.h);
  for (const s of shape.items ?? []) identities(s, into, name);
  for (const [k, s] of Object.entries(shape.props ?? {})) identities(s, into, k);
  return into;
}
/** /projects/apollo-1 → /projects/{id}. `roots` are first parts that are known to be pages, such as those in the menu, or true for all. */
export const kindOf = (path, ids, roots = true) => path.split("/").map((s, i) => (s && (isIdLike(decode(s)) || isPrivatePart(decode(s), path.split("/")[i - 1]) || (ids.has(mark(decode(s))) && !(i === 1 && (roots === true || roots.has(s))))) ? "{id}" : s)).join("/") || "/";
/** Opening these may change something, although a link should only show something. */
const ACTS = /(^|[/_-])(log|sign)[-_]?(out|off)([/_-]|$)|(^|\/)(exit|quit)\/?$|\/sessions?\/(end|destroy)|\/(invite|invitation)s?\/(accept|decline)|mark[-_]?(all|as)|\/(cart|basket|bag)\/(add|remove|clear|update)|\/[^/]+\/[^/]+\/(accept|approve|reject|decline|archive|unarchive|cancel|confirm|activate|enable|disable|revoke|destroy|publish|unpublish|vote|upvote|like|follow|unfollow|leave|duplicate|clone|restore|star|pin|unsubscribe|delete|remove)\/?$|[?&](_method|action|do|cmd)=(?!view|show|list)/i;
const ACTS_NAME = /^\s*(log ?-?out|log ?-?off|sign ?-?out|delete|remove|unsubscribe|deactivate|accept|decline|approve|reject|revoke|leave|disconnect|add to (cart|basket|bag))\b/i;
export const acts = (url, name = "") => { const u = new URL(url); return ACTS.test(u.pathname + u.search) || ACTS.test(u.hash) || ACTS_NAME.test(name); };
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/**
 * Options: pages (how many at most), perKind (screens of the same kind), clicks (per screen), tabs, minutes, tryForms, sitemap.
 * `store` keeps what is found: { call(c), screen(s), picture(name, bytes) }.
 */
export async function scan(chrome, start, options, store, say = () => {}) {
  const { pages = 40, perKind = 2, clicks = 12, tabs = 2, minutes = 10, tryForms = true, rules, text, scheme, width } = options;
  const until = Date.now() + minutes * 60_000;
  const base = new URL(start);
  const ids = new Set();
  const roots = new Set(); // first parts of the addresses in the menu
  const screenKind = (path) => kindOf(path, ids, roots);
  const queue = new Map(); // address → { from }
  const taken = new Map(); // kind → how many were opened
  const seen = new Set();
  const tried = new Map(); // a control or form, wherever it is → how often
  const explored = new Set();
  const scripts = new Map();
  const gaps = [];
  const screens = [];
  const facts = { start, tech: new Set(), storage: { local: new Set(), session: new Set() }, structured: new Set(), sockets: new Set(), dialogs: [], stopped: 0, routes: new Set(), wall: "", signedOut: false, lang: "" };
  const gap = (kind, where, what) => { if (!gaps.some((g) => g.kind === kind && g.where === where && g.what === what)) gaps.push({ kind, where, what }); };

  const save = (call) => {
    identities(call.reply, ids);
    store.call(call);
  };
  /** The address without what doesn't belong to it, or null when it isn't part of this app. */
  const own = (href) => {
    let u;
    try { u = new URL(href, base); } catch { return null; }
    const page = S.pageUrl(u.href, base.href);
    return page && (/^#!?\//.test(u.hash) ? `${page}${u.hash.split("?")[0]}` : page);
  };
  const add = (list, from) => {
    for (const href of list) {
      if (URL.canParse(href, base) && new URL(href, base).host === base.host && acts(new URL(href, base).href)) { gap("page", screenKind(pathOf(new URL(href, base).href)), "looks like it does something, so it was not opened"); continue; }
      const url = own(href);
      if (url && !seen.has(url) && !(queue.get(url)?.from <= from)) queue.set(url, { from });
    }
  };
  const pathOf = (url) => { const u = new URL(url); return (/^#!?\//.test(u.hash) ? u.hash.replace(/^#!?/, "") : u.pathname).replace(/(.)\/+$/, "$1"); };
  /** The next page worth opening: a kind of screen we know least about, the menu first. */
  function next() {
    const folders = new Map();
    for (const [url, { from }] of queue) if (from > 0) { const f = pathOf(url).replace(/\/[^/]*$/, ""); folders.set(f, (folders.get(f) ?? 0) + 1); }
    let best = null;
    for (const [url, { from }] of queue) {
      const path = pathOf(url);
      let kind = screenKind(path);
      // Many addresses in one folder are the same screen with other content: /blog/one, /blog/two …
      const folder = path.replace(/\/[^/]*$/, "");
      if (from > 0 && (folders.get(folder) ?? 0) > 6 && !kind.endsWith("{id}")) kind = `${screenKind(folder)}/{id}`;
      const n = taken.get(kind) ?? 0;
      if (n >= perKind) continue;
      const score = n * 100 + from * 10 + path.split("/").length;
      if (!best || score < best.score) best = { url, kind, score };
    }
    if (best) { queue.delete(best.url); seen.add(best.url); taken.set(best.kind, (taken.get(best.kind) ?? 0) + 1); }
    return best;
  }

  seen.add(own(start) ?? start);
  const first = { url: start, kind: screenKind(pathOf(start)) };
  taken.set(first.kind, 1);
  let count = 0;
  let number = 0;

  async function look(tab, screen, name) {
    const [about, outline, forms, tables] = await tab.ask("[KZA.about(), KZA.outline({ max: 5000 }), KZA.forms(), KZA.tables()]");
    store.picture(name, await tab.picture({ full: !name.includes("-") }));
    return Object.assign(screen, { title: about.title, heading: about.heading, regions: about.regions, outline, forms, tables, picture: name }) && about;
  }

  /** Tries a form: empty first, for what it complains about, then filled in, for what it would send. Nothing is saved. */
  async function tryForm(tab, state, form, home) {
    const key = `form|${form.submit}|${form.fields.map((f) => `${f.name}:${f.type}`)}`;
    if (tried.has(key)) return false;
    tried.set(key, 1);
    const name = form.title || form.submit || "form";
    if (!form.submit) return false;
    if (/^(search|filter|find|go)$/i.test(form.submit) || form.fields.every((f) => f.type === "search")) return false;
    if (await tab.ask(`KZA.isMoney(KZA.forms()[${form.i}])`)) { gap("form", state.path, `"${name}" is about payment, so it was not tried`); return false; }
    const entry = { form: name, says: [], sends: [] };
    for (const how of ["empty", "filled in"]) {
      await tab.rec.holdSockets(true);
      if (how === "filled in" && !(await tab.ask(`KZA.fill(${form.i})`))) break;
      const ref = await tab.ask(`KZA.submitOf(${form.i})`);
      if (!ref) break;
      tab.rec.at.step = `Submit "${name}", ${how}`;
      const before = stoppedCalls.length;
      await tab.click(ref);
      await tab.rec.quiet(350, 2500);
      entry.says.push(...(await tab.ask("KZA.complaints()")).map((words) => ({ when: how, words })));
      const sent = stoppedCalls.slice(before).filter((c) => c.screen === state.id).map((c) => `${c.method} ${kindOf(c.path, ids)}`);
      entry.sends.push(...sent.filter((s) => !entry.sends.includes(s)));
      if (pathOf(await tab.tab.evaluate("location.href")) !== home) break;
    }
    if (!entry.sends.length) gap("form", state.path, `"${name}" sent nothing when it was filled in with invented values${entry.says.length ? `. It says: ${[...new Set(entry.says.map((s) => s.words))].slice(0, 3).join("; ")}` : ""}`);
    state.tries.push(entry);
    return true;
  }
  const stoppedCalls = [];

  async function explore(tab, page, trail, state, depth) {
    const home = pathOf(page.url);
    const back = async () => {
      tab.rec.at.step = null;
      await tab.goto(page.url);
      for (const sig of trail) {
        const ref = await tab.ask(`KZA.again(${JSON.stringify(sig)})`);
        if (!ref) return false;
        await tab.click(ref);
        await tab.rec.quiet(250, 2000);
      }
      return true;
    };
    if (tryForms) for (const form of state.forms) if (Date.now() < until && (await tryForm(tab, state, form, home)) && !(await back())) return;
    const { list, more, skipped } = await tab.ask(`KZA.candidates(${depth ? 6 : clicks})`);
    for (const name of skipped) gap("button", state.path, `"${name}" was not pressed`);
    if (more) gap("button", state.path, `${more} more buttons were not tried`);
    for (const c of list) {
      if (Date.now() > until) return;
      const times = tried.get(c.sig) ?? 0;
      if (times >= 2) continue;
      tried.set(c.sig, times + 1);
      const ref = await tab.ask(`KZA.again(${JSON.stringify(c.sig)})`);
      if (!ref) continue;
      const before = await tab.ask("KZA.state()");
      tab.rec.at.step = `Click "${c.name}"`;
      const stopped = stoppedCalls.length;
      try {
        await tab.click(ref);
      } catch { continue; }
      await tab.rec.quiet(300, 3000);
      const after = await tab.ask("KZA.state()");
      const action = { press: c.name, does: "nothing we could see" };
      const sends = stoppedCalls.slice(stopped).filter((x) => x.screen === state.id).map((x) => `${x.method} ${kindOf(x.path, ids)}`);
      if (sends.length) Object.assign(action, { does: "sends", sends: [...new Set(sends)] });
      if (pathOf(after.url) !== home) {
        action.does = `opens ${screenKind(pathOf(after.url))}`;
        add([after.url], 0);
      } else if (after.layers > before.layers || after.mark !== before.mark) {
        const what = after.layers > before.layers ? after.kind : "part of the page";
        const inner = { id: `${page.id}-${++page.states}`, url: page.url, path: page.path, opened: [...(state.opened ?? []), c.name], kind: what, actions: [], tries: [] };
        tab.rec.at.screen = inner.id;
        await look(tab, inner, inner.id);
        // The heading of what opened says more than the heading of the page behind it.
        inner.heading = what === "dialog" ? after.title || c.name : c.name;
        screens.push(inner);
        action.does = `shows ${what === "part of the page" ? what : `a ${what}`}${what === "dialog" && after.title ? ` "${after.title}"` : ""}`;
        action.state = inner.id;
        if (depth < 2) await explore(tab, page, [...trail, c.sig], inner, depth + 1);
        tab.rec.at.screen = state.id;
      }
      state.actions.push(action);
      if (action.does !== "nothing we could see" && !(await back())) return;
    }
    tab.rec.at.step = null;
  }

  async function visit(tab, { url, kind }) {
    const id = `s${++number}`;
    const page = { id, states: 0 };
    const screen = { id, url, path: kind, actions: [], tries: [] };
    tab.rec.at.screen = id;
    tab.rec.at.step = null;
    const began = Date.now();
    const status = await tab.goto(url);
    const landed = await tab.tab.evaluate("location.href");
    if (!own(landed)) throw new Plain(`it leads to another site (${new URL(landed).host})`);
    const wall = await tab.ask("KZA.about().wall");
    if (wall) { facts.wall = wall; throw new Plain(`the site shows a ${wall}`); }
    if (status >= 400) throw new Plain(`the site answered with error ${status}`);
    if (own(landed) !== own(url)) {
      screen.cameFrom = kind;
      if (seen.has(own(landed)) && own(landed) !== own(start)) return void say(`→ ${pathOf(url)}  goes to ${pathOf(landed)}`);
      seen.add(own(landed));
      screen.path = screenKind(pathOf(landed));
      screen.url = landed;
      queue.delete(own(landed));
    }
    await tab.scrollThrough();
    await tab.rec.quiet(400, 4000);
    for (const d of await tab.ask("KZA.data()")) {
      if (d.text) for (const { name, value } of readFlight(d.text)) tab.rec.pageData(name, value);
      else if (/ld\+json/.test(d.from)) for (const m of JSON.stringify(d.value).matchAll(/"@type":"(\w+)"/g)) facts.structured.add(m[1]);
      else for (const { name, value } of dataIn(d.value)) tab.rec.pageData(name.split(":")[0], value);
    }
    const about = await look(tab, screen, id);
    screen.status = status;
    screen.signIn = about.signIn;
    facts.lang ||= about.lang;
    for (const k of about.storage.local) facts.storage.local.add(cleanName(k));
    for (const k of about.storage.session) facts.storage.session.add(cleanName(k));
    const links = await tab.ask("KZA.links()");
    for (const u of links.menu.map(own).filter(Boolean)) roots.add(pathOf(u).split("/")[1]);
    add(links.menu, 0);
    add(links.all, 1);
    for (const name of links.risky) gap("page", screen.path, `the link "${name}" was not opened`);
    screen.links = [...new Set(links.all.map(own).filter(Boolean).map((u) => screenKind(pathOf(u))))].slice(0, 60);
    const inline = await tab.tab.evaluate("[...document.scripts].filter((s) => !s.src && !/json/.test(s.type) && s.textContent.length > 40).map((s) => s.textContent).join('\\n;').slice(0, 2e6)");
    if (inline) scripts.set(`${url}#inline`, inline);
    screens.push(screen);
    page.url = screen.url;
    page.path = screen.path;
    if (!explored.has(screen.path)) {
      explored.add(screen.path);
      await explore(tab, page, [], screen, 0);
    }
    count++;
    say(`✓ ${screen.path}  ${page.states ? `${page.states} thing${page.states === 1 ? "" : "s"} opened, ` : ""}${screen.forms.length ? `${screen.forms.length} form${screen.forms.length === 1 ? "" : "s"}, ` : ""}${Math.round((Date.now() - began) / 1000)}s`);
  }

  async function worker(jobs) {
    const tab = await openTab(chrome, { rules, text, scheme, width, save: (c) => { if (c.stopped) stoppedCalls.push(c); save(c); } });
    try {
      for (let job = jobs; job; job = Date.now() < until && count < pages && !facts.wall ? next() : null) {
        await visit(tab, job).catch((e) => {
          if (/Chrome closed/.test(e.message)) throw e;
          say(`✗ ${pathOf(job.url)}  ${e.message}`);
          gap("page", job.kind, e.message);
        });
      }
    } finally {
      for (const [u, src] of tab.rec.scripts) scripts.set(u, src);
      for (const s of tab.rec.notes.sockets) facts.sockets.add(s);
      facts.dialogs.push(...tab.rec.notes.dialogs);
      facts.stopped += tab.rec.notes.stopped;
      if (jobs === first) await more(tab).catch(() => {});
      await tab.close().catch(() => {});
    }
  }
  /** Parts of the app that load later, read without running them. */
  async function more(tab) {
    const mine = new Map([...scripts].filter(([u]) => !u.includes("#") && S.pageUrl(new URL(u).origin, base.href) !== null));
    const list = laterFiles(mine);
    if (!list.length || facts.wall) return;
    const got = await tab.ask(`Promise.all(${JSON.stringify(list)}.map((u) => fetch(u).then((r) => (r.ok && /javascript/.test(r.headers.get("content-type") ?? "") ? r.text() : "")).catch(() => "")))`);
    list.forEach((u, i) => got[i] && scripts.set(u, got[i]));
  }

  if (options.sitemap !== false) {
    const read = (u) => fetch(u, { headers: { "user-agent": chrome.userAgent }, signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.text() : "")).catch(() => "");
    add((await S.discoverSitemaps(base.origin, read, { limit: 6 })).pages.slice(0, 3000), 2);
  }
  // The first page fills the queue. After that several tabs can work side by side.
  const helpers = [];
  const main = worker(first);
  for (let i = 1; i < tabs; i++) helpers.push((async () => {
    while (!count && Date.now() < until && !facts.wall) { if (gaps.some((g) => g.kind === "page")) return; await sleep(200); }
    const job = count < pages && !facts.wall ? next() : null;
    if (job) await worker(job);
  })());
  await Promise.all([main, ...helpers]);

  // What names a record is only known at the end. Said again now, so that the first page and the last agree.
  for (const s of screens) s.path = screenKind(pathOf(s.url));
  for (const g of gaps) g.where = g.where && screenKind(g.where);
  // Who the people are is only known at the end as well.
  if (!text) {
    screens.splice(0, screens.length, ...hideIn(screens));
    for (const g of gaps) g.what = hide(g.what);
    for (const d of facts.dialogs) d.message = hide(d.message);
  }
  const code = readScripts(scripts);
  for (const r of code.routes) facts.routes.add(r);
  const opened = new Set(screens.map((s) => s.path));
  const left = new Map();
  for (const url of queue.keys()) { const k = screenKind(pathOf(url)); if (!opened.has(k) && !taken.has(k)) left.set(k, (left.get(k) ?? 0) + 1); }
  for (const [k] of [...left].slice(0, 60)) gap("page", k, "was found but not opened");
  if (Date.now() > until) gap("time", "", `the scan stopped after ${minutes} minutes`);
  const plain = Object.fromEntries(Object.entries(facts).map(([k, v]) => [k, v instanceof Set ? [...v] : v]));
  plain.storage = { local: [...facts.storage.local], session: [...facts.storage.session] };
  return { screens, gaps, code, facts: plain, ids };
}
