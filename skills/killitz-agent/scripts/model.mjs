// Turns a recording into a model of the app: its operations, its records, their fields and how they belong together.
// Pure: a recording goes in, the model comes out. Every claim carries what it rests on:
//   seen      it was in the data        inferred  it follows from names or marks        guess  it usually works like this
import { decide } from "./shared.mjs";
import { kindOf } from "./scan.mjs";
import { ID_FORMATS } from "./shape.mjs";

const WRAPPER = /^(data|result|results|items|records|rows|nodes|edges|node|payload|response|list|content|contents|hits|docs|documents|value|values|entries|collection|objects|body|page|attributes|props|pageProps|initialData|props_?data)$/i;
const PAGING = /^(total|count|page|pages|limit|offset|per_?page|page_?size|cursor|next|prev(ious)?|has_?(more|next|prev)\w*|next_?(cursor|page|token)|page_?(info|token|count)|total_?\w+|\w+_?count|success|ok|status|code|message|error|errors|meta|pagination|links|_links|took|timestamp|request_?id|start_?cursor|end_?cursor)$/i;
const ME = /^(me|self|current|current[_-]?user|viewer|whoami|session|profile|account)$/i;
const VERBISH = /^(search|query|list|all|recent|latest|popular|featured|trending|feed|find|lookup|get|new|index|export|stats|count)$/i;
const MANY = { people: "person", children: "child", data: "data", news: "news", series: "series", status: "status", media: "media", analytics: "analytics", caches: "cache", quizzes: "quiz", indices: "index", matrices: "matrix" };

export function singular(word) {
  const w = word.replace(/^(get|list|fetch|all|recent|my)(?=[A-Z])/, "");
  const low = w.toLowerCase();
  if (MANY[low]) return MANY[low];
  if (/ies$/i.test(w) && w.length > 4) return w.replace(/ies$/i, "y");
  if (/(ss|x|ch|sh|(stat|bon|vir|camp|cens|foc|men|syllab)us)es$/i.test(w)) return w.replace(/es$/i, "");
  if (/(ss|us|is)$/i.test(w)) return w;
  return w.replace(/s$/i, "");
}
export const plural = (w) => (/(s|x|ch|sh)$/.test(w) ? `${w}es` : /[^aeiou]y$/.test(w) ? w.replace(/y$/, "ies") : `${w}s`);
export const snake = (w) => w.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase() || "item";
const nameFor = (w) => snake(singular(w));
const COMMON = /^(_?id|uuid|slug|name|title|label|description|image|icon|url|href|type|status|order|position|(created|updated|deleted)_?at)$/i;
const ID_NAMES = ["id", "_id", "uuid", "uid", "guid", "slug", "username", "handle", "key", "code"];
const refBase = (field) => /^(.+?)(?:_?ids?|_?uuids?|_slug|Slug)$/i.exec(field)?.[1]?.replace(/_$/, "");

const isObject = (s) => s?.k === "object";
const kindName = (s) => (s.k === "string" && s.f ? s.f : s.k);

export function buildModel(calls, { code = { calls: [], operations: [], routes: [] }, ids: known = [], screens = [] } = {}) {
  const ids = new Set(known);
  const kinds = new Map(); // name → kind of record

  // ---------- records ----------
  const kindFor = (name) => kinds.get(name) ?? kinds.set(name, { name, seen: 0, fields: new Map(), marks: new Set(), from: new Set(), roles: new Set(), own: false, typed: false }).get(name);
  const idOf = (props) => ID_NAMES.find((k) => k in props) ?? null;

  function addRecord(name, shape, where, { own = false, role = null, typed = false } = {}) {
    const kind = kindFor(name);
    const props = shape.props;
    kind.seen++;
    kind.from.add(where);
    kind.own ||= own;
    kind.typed ||= typed;
    if (role) kind.roles.add(role);
    const id = props[idOf(props)];
    if (id?.h) kind.marks.add(id.h);
    for (const [key, s] of Object.entries(props)) {
      if (key === "__typename") continue;
      const f = kind.fields.get(key) ?? kind.fields.set(key, { name: key, seen: 0, nulls: 0, empty: 0, kinds: new Map(), choices: new Map(), marks: new Set(), max: 0, relation: null, parts: null, where: new Set() }).get(key);
      f.seen++;
      f.where.add(where);
      if (s.k === "null") { f.nulls++; continue; }
      if (s.k === "object" || s.k === "array" || s.k === "map") {
        const inner = s.k === "object" ? (relay(s) ?? [s]) : s.items;
        const many = s.k !== "object" || !!relay(s);
        const rows = inner.filter(isObject);
        if (rows.length) {
          const typeOf = rows[0].props.__typename?.v;
          const child = typeOf ? nameFor(typeOf) : nameFor(key);
          f.relation = { entity: child, many };
          for (const r of rows) addRecord(child, r, where, { role: key, typed: !!typeOf });
        } else if (many) {
          f.list = true;
          if (!inner.length) f.empty++;
          for (const x of inner) { f.kinds.set(kindName(x), (f.kinds.get(kindName(x)) ?? 0) + 1); if (x.h) f.marks.add(x.h); }
        } else f.kinds.set("object", 1);
        continue;
      }
      f.kinds.set(kindName(s), (f.kinds.get(kindName(s)) ?? 0) + 1);
      if (s.h) f.marks.add(s.h);
      if (s.len) f.max = Math.max(f.max, s.len);
      if (s.v !== undefined && f.choices.size < 40) f.choices.set(s.v, (f.choices.get(s.v) ?? 0) + 1);
    }
  }
  /** GraphQL's { edges: [{ node }] } and { nodes: [] } are lists. */
  function relay(s) {
    const list = s.props?.edges ?? s.props?.nodes;
    if (list?.k !== "array") return null;
    return list.items.map((e) => e.props?.node ?? e);
  }

  /** Finds the records in a reply. `hint` is what the address says they are. Returns { entity, list }. */
  function read(shape, hint, where, depth = 0) {
    if (!shape || depth > 6) return null;
    if (shape.k === "array" || shape.k === "map") {
      const rows = shape.items.map((x) => x.props?.node ?? x).filter(isObject);
      if (!rows.length) return hint ? { entity: null, list: true } : null;
      const found = rows.map((r) => one(r, hint, where, depth));
      return { entity: found.find((f) => f?.entity)?.entity ?? null, list: true };
    }
    return isObject(shape) ? one(shape, hint, where, depth) : null;
  }
  function one(shape, hint, where, depth) {
    const { props } = shape;
    const typed = props.__typename?.v ?? (props.attributes && props.type?.v);
    // JSON:API keeps the fields one level down.
    if (props.attributes?.k === "object" && props.id) return addRecord(nameFor(typed || hint || "item"), { k: "object", props: { id: props.id, ...props.attributes.props } }, where, { own: true, typed: !!typed }), { entity: nameFor(typed || hint || "item"), list: false };
    const inner = Object.entries(props).filter(([, v]) => ["object", "array", "map"].includes(v.k));
    const plain = Object.entries(props).filter(([, v]) => !["object", "array", "map"].includes(v.k));
    // Something around the records, not a record: only counters beside it, or a name such as "data".
    const wraps = !idOf(props) && !typed && inner.length && (plain.every(([k]) => PAGING.test(k)) || inner.some(([k]) => WRAPPER.test(k)) && plain.length <= 3);
    if (wraps) {
      let best = null;
      for (const [k, v] of inner) {
        if (PAGING.test(k) && !WRAPPER.test(k)) continue;
        const list = v.k === "object" ? relay(v) : null;
        const found = list ? read({ k: "array", items: list }, WRAPPER.test(k) ? hint : k, where, depth + 1) : read(v, WRAPPER.test(k) ? hint : k, where, depth + 1);
        if (found?.entity && (!best || (WRAPPER.test(k) || nameFor(k) === nameFor(hint ?? "")))) best = found;
      }
      return best;
    }
    if (Object.keys(props).length < 1 || plain.every(([k]) => PAGING.test(k)) && !inner.length) return null;
    const name = typed ? nameFor(typed) : hint ? nameFor(hint) : "item";
    addRecord(name, shape, where, { own: true, typed: !!typed });
    return { entity: name, list: false };
  }

  // ---------- operations ----------
  const operations = new Map();
  // Ids first, so that an address that holds one is recognised whichever came first.
  const template = (c) => (c.kind === "page-data" ? c.path : kindOf(c.path, ids));
  /** The word in the address that says what comes back: /projects/{id}/tasks → tasks */
  const hintOf = (path) => {
    const words = path.split("/").filter((s) => s && !s.startsWith("{") && !/^(api|v\d+|rest|rpc|graphql|public|internal)$/i.test(s));
    const last = words.at(-1) ?? "";
    if (ME.test(last)) return "user";
    return VERBISH.test(last) ? (words.at(-2) ?? last) : last.replace(/\.\w+$/, "");
  };
  // Addresses that differ in one part only and answer with the same fields are one operation.
  const bySibling = new Map();
  for (const c of calls) {
    if (c.kind !== "api" || !c.reply) continue;
    const parts = template(c).split("/");
    const sign = Object.keys(c.reply.props ?? c.reply.items?.[0]?.props ?? {}).sort().join();
    parts.forEach((p, i) => { if (i > 1 && p && p !== "{id}" && sign) { const k = `${c.method}|${parts.map((x, j) => (j === i ? "*" : x)).join("/")}|${sign}`; (bySibling.get(k) ?? bySibling.set(k, new Set()).get(k)).add(p); } });
  }
  const siblings = new Set();
  for (const [k, set] of bySibling) if (set.size >= 4) siblings.add(k.split("|").slice(0, 2).join("|"));
  const finalPath = (c) => {
    const parts = template(c).split("/");
    for (let i = 2; i < parts.length; i++) if (siblings.has(`${c.method}|${parts.map((x, j) => (j === i ? "*" : x)).join("/")}`)) parts[i] = "{id}";
    return parts.join("/");
  };

  for (const c of calls) {
    if (c.kind === "page-data") { read(c.reply, c.path, `the page ${c.screen ?? ""}`.trim()); continue; }
    if (c.graphql) { graphql(c); continue; }
    const path = finalPath(c);
    const key = `${c.method} ${c.origin}${path}`;
    const op = operations.get(key) ?? operations.set(key, { method: c.method, origin: c.origin, path, kind: c.kind, source: c.stopped ? "stopped" : "seen", times: 0, statuses: new Set(), query: new Map(), body: new Map(), auth: new Set(), screens: new Set(), steps: new Set(), accounts: new Map(), entity: null, list: false, paged: false }).get(key);
    op.times++;
    if (!c.stopped) op.source = "seen";
    if (c.status) { op.statuses.add(c.status); if (c.account) (op.accounts.get(c.account) ?? op.accounts.set(c.account, new Set()).get(c.account)).add(c.status); }
    for (const [k, v] of Object.entries(c.query ?? {})) (op.query.get(k) ?? op.query.set(k, new Set()).get(k)).add(kindName(v));
    for (const [k, v] of Object.entries(c.request?.props ?? {})) (op.body.get(k) ?? op.body.set(k, { kinds: new Set(), choices: new Set(), shape: v }).get(k)).kinds.add(kindName(v));
    for (const [k, v] of Object.entries(c.request?.props ?? {})) if (v.v !== undefined) op.body.get(k).choices.add(v.v);
    for (const a of c.auth ?? []) op.auth.add(a);
    if (c.screen) op.screens.add(c.screen);
    if (c.step) op.steps.add(c.step);
    if (c.status >= 400 || !c.reply) continue;
    if (c.kind === "socket" || c.kind === "events") { for (const [k, v] of Object.entries(c.reply.props ?? {})) if (isObject(v) && idOf(v.props)) addRecord(nameFor(k), v, key); continue; }
    const found = read(c.reply, hintOf(path), key);
    if (found) { op.entity ??= found.entity; op.list ||= found.list; }
    const top = Object.keys(c.reply.props ?? {});
    op.paged ||= found?.list && (top.some((k) => PAGING.test(k)) || [...op.query.keys()].some((k) => /page|cursor|offset|after/i.test(k)));
  }
  function graphql(c) {
    c.graphql.forEach((g, i) => {
      const kind = decide({ method: "POST", url: c.origin, postData: JSON.stringify({ query: g.query ?? "" }) }).why === "GraphQL query" ? "query" : /mutation/.test(c.stopped ?? "") || /\bmutation\b/.test(g.query ?? "") ? "mutation" : "query";
      const key = `${kind} ${g.name ?? "unnamed"}`;
      const op = operations.get(key) ?? operations.set(key, { method: "POST", origin: c.origin, path: c.path, kind: "graphql", graphql: { kind, name: g.name, query: g.query }, source: c.stopped ? "stopped" : "seen", times: 0, statuses: new Set(), query: new Map(), body: new Map(), auth: new Set(), screens: new Set(), steps: new Set(), accounts: new Map(), entity: null, list: false, paged: false }).get(key);
      op.times++;
      for (const [k, v] of Object.entries(g.variables.props ?? {})) (op.body.get(k) ?? op.body.set(k, { kinds: new Set(), choices: new Set(), shape: v }).get(k)).kinds.add(kindName(v));
      for (const a of c.auth ?? []) op.auth.add(a);
      if (c.screen) op.screens.add(c.screen);
      if (c.step) op.steps.add(c.step);
      if (c.status) op.statuses.add(c.status);
      const reply = c.reply?.k === "array" ? c.reply.items[i] : c.reply;
      const data = reply?.props?.data;
      for (const [field, v] of Object.entries(data?.props ?? {})) {
        const list = isObject(v) ? relay(v) : null;
        const found = list ? read({ k: "array", items: list }, field, key) : read(v, ME.test(field) ? "user" : field, key);
        if (found) { op.entity ??= found.entity; op.list ||= found.list; op.paged ||= !!v.props?.pageInfo; }
      }
    });
  }

  // ---------- one thing under two names ----------
  const alias = new Map();
  const real = (n) => { while (alias.has(n)) n = alias.get(n); return n; };
  const weight = (k) => (k.typed ? 1e6 : 0) + (k.own ? 1e4 : 0) + k.seen;
  const list = [...kinds.values()].sort((a, b) => weight(b) - weight(a));
  for (const small of [...list].reverse()) {
    let best = null;
    for (const big of list) {
      if (big === small || alias.has(big.name) || (small.typed && big.typed)) continue;
      const [a, b] = [[...small.fields.keys()], new Set(big.fields.keys())];
      const both = a.filter((k) => b.has(k)).length;
      const same = [...small.marks].filter((m) => big.marks.has(m)).length;
      const naturalId = [...small.fields.values()].some((f) => ID_NAMES.includes(f.name) && !f.kinds.has("int"));
      const sure = same > 0 && naturalId && both >= Math.max(2, a.length * 0.6);
      // Many different things have an id, a name and a picture. Only what is special to a record says it is the same one.
      const special = a.filter((k) => b.has(k) && !COMMON.test(k)).length;
      const alike = special >= 2 && both / new Set([...a, ...b]).size >= 0.75 && !(small.own && big.own && !same);
      if ((sure || alike) && (!best || both > best.both) && weight(big) >= weight(small)) best = { big, both, basis: sure ? "seen" : "inferred" };
    }
    if (!best) continue;
    alias.set(small.name, best.big.name);
    merge(best.big, small);
  }
  function merge(into, from) {
    into.seen += from.seen;
    into.also = [...(into.also ?? []), from.name, ...(from.also ?? [])];
    for (const x of from.from) into.from.add(x);
    for (const m of from.marks) into.marks.add(m);
    for (const r of from.roles) into.roles.add(r);
    for (const [k, f] of from.fields) {
      const g = into.fields.get(k);
      if (!g) { into.fields.set(k, f); continue; }
      g.seen += f.seen; g.nulls += f.nulls; g.max = Math.max(g.max, f.max);
      for (const [x, n] of f.kinds) g.kinds.set(x, (g.kinds.get(x) ?? 0) + n);
      for (const [x, n] of f.choices) g.choices.set(x, (g.choices.get(x) ?? 0) + n);
      for (const m of f.marks) g.marks.add(m);
      for (const w of f.where) g.where.add(w);
      g.relation ??= f.relation;
    }
  }

  // ---------- fields ----------
  const live = [...kinds.values()].filter((k) => !alias.has(k.name));
  const byMark = new Map();
  for (const k of live) for (const m of k.marks) byMark.set(m, byMark.has(m) && byMark.get(m) !== k.name ? null : k.name);
  const entities = live.map((kind) => {
    const idField = ID_NAMES.find((n) => kind.fields.has(n) && kind.fields.get(n).seen >= kind.seen * 0.5) ?? null;
    const fields = [...kind.fields.values()].map((f) => {
      const out = { name: f.name, type: typeOf(f), required: f.nulls ? "no, it was empty at least once" : f.seen < kind.seen ? "not always sent" : "never seen empty", basis: "seen" };
      if (f.nulls) out.nullable = true;
      if (f.seen < kind.seen) out.optional = true;
      if (f.max) out.longest = f.max;
      if (f.relation) out.relation = { entity: real(f.relation.entity), many: f.relation.many, basis: "seen" };
      else if (f.name !== idField) {
        // A field that holds the id of another record belongs to it. The marks prove it, a name only suggests it.
        const proven = [...f.marks].map((m) => byMark.get(m)).find(Boolean);
        const solid = [...f.kinds.keys()].some((k) => ID_FORMATS.has(k) || k === "slug");
        const base = refBase(f.name);
        const named = base ? live.find((k) => k.name === nameFor(base) || k.also?.includes(nameFor(base)))?.name : null;
        if (proven && solid) out.relation = { entity: proven, many: !!f.list, by: "id", basis: "seen" };
        else if (named) out.relation = { entity: named, many: !!f.list, by: "id", basis: "inferred" };
        else if (base && base.length > 1 && !/^(external|stripe|client|session|request|trace|correlation|tracking|tax|public|unique)/i.test(base) && !/_?slug$/i.test(f.name)) out.points = nameFor(base);
      }
      const words = [...f.choices.keys()];
      if (f.kinds.size && words.length && words.length <= 14 && !out.relation && f.choices.size <= Math.max(3, f.seen * 0.8 + 1) && !ID_NAMES.includes(f.name) && [...f.kinds.keys()].every((k) => k === "string" || k === "slug")) { out.choices = words; out.choicesBasis = f.seen >= words.length * 3 ? "seen" : "inferred"; }
      if (/(_|[a-z])([Cc]ount|[Tt]otal)$|^(total|num|number_of|is|has|can)[_A-Z]/.test(f.name) && !/^(is_?(active|public|private|archived|admin|default|enabled|published))/i.test(f.name)) out.computed = "guess";
      return out;
    });
    const nested = !kind.own && !idField;
    return { name: kind.name, also: [...new Set(kind.also ?? [])], as: [...kind.roles].filter((r) => nameFor(r) !== kind.name), seen: kind.seen, records: kind.marks.size, id: idField, embedded: nested, from: [...kind.from].slice(0, 20), fields };
  });
  function typeOf(f) {
    const k = [...f.kinds.keys()];
    if (f.relation) return f.relation.many ? "list of records" : "record";
    let t = "unknown";
    if (k.length === 1) t = k[0];
    else if (k.length && k.every((x) => /^(int|float)$/.test(x))) t = "float";
    else if (k.length && k.every((x) => /^(date|datetime)$/.test(x))) t = "datetime";
    else if (k.length && !k.some((x) => /^(int|float|boolean|object)$/.test(x))) t = k.every((x) => /^(url|image)$/.test(x)) ? "url" : "string";
    else if (k.length) t = "mixed";
    if (/^(slug|digits|prefixed-id)$/.test(t) && !/id$|slug|key|code|number/i.test(f.name)) t = "string";
    return f.list ? `list of ${t === "unknown" ? "unknown" : t}` : t;
  }
  const entityNames = new Set(entities.map((e) => e.name));
  for (const op of operations.values()) if (op.entity) op.entity = entityNames.has(real(op.entity)) ? real(op.entity) : null;

  // ---------- what only the code knows ----------
  const seenOps = [...operations.values()].filter((o) => o.kind === "api");
  const same = (a, b) => { const [x, y] = [a.split("/"), b.split("/")]; return x.length === y.length && x.every((p, i) => p === y[i] || (p.startsWith("{") && y[i].startsWith("{"))); };
  // Code often leaves out the start of the address: "/articles" for /api/articles. What we saw tells us what is missing.
  const starts = new Map();
  for (const c of code.calls) for (const o of seenOps) for (const cut of [1, 2, 3]) {
    const tail = `/${o.path.split("/").slice(1 + cut).join("/")}`;
    if (tail.length > 1 && !c.host && same(kindOf(c.path, ids), tail)) { const k = `${o.origin}|/${o.path.split("/").slice(1, 1 + cut).join("/")}`; starts.set(k, (starts.get(k) ?? 0) + 1); }
  }
  // No whole address in common: the same first word, /articles/{slug}/favorite beside /api/articles, still says a lot.
  for (const c of code.calls) for (const o of seenOps) {
    const words = o.path.split("/").slice(1), at = c.host ? -1 : words.indexOf(c.path.split("/")[1]);
    if (at > 0 && at <= 3 && !words.slice(0, at).some((w) => w.startsWith("{"))) { const k = `${o.origin}|/${words.slice(0, at).join("/")}`; starts.set(k, (starts.get(k) ?? 0) + 0.1); }
  }
  const [bestStart] = [...starts].sort((a, b) => b[1] - a[1])[0] ?? [];
  const [baseOrigin, basePath] = bestStart?.split("|") ?? [seenOps[0]?.origin ?? "", ""];
  for (const c of code.calls) {
    const own = kindOf(c.path, ids);
    const whole = seenOps.some((o) => same(own, o.path)) || /^\/(api|rest|v\d+)\//.test(own) ? own : `${basePath}${own}`;
    if (seenOps.some((o) => (o.method === c.method || !c.sure) && same(whole, o.path))) {
      // The code knows what a parameter is called.
      const op = seenOps.find((o) => o.method === c.method && same(whole, o.path));
      if (op && /\{(?!id\})/.test(whole)) op.path = whole;
      continue;
    }
    if (!c.sure && !/^\/(api|rest|v\d+)\//.test(whole)) continue;
    const key = `${c.method} ${c.host ? `https://${c.host}` : baseOrigin}${whole}`;
    const words = whole.split("/").filter((s) => s && !s.startsWith("{"));
    const entity = [...words].reverse().map((w) => real(nameFor(w))).find((n) => entityNames.has(n)) ?? null;
    if (!operations.has(key) && ![...operations.values()].some((o) => o.method === c.method && same(o.path, whole))) operations.set(key, { method: c.method, origin: c.host ? `https://${c.host}` : baseOrigin, path: whole, kind: "api", source: "code", sure: c.sure, times: 0, statuses: new Set(), query: new Map(), body: new Map(), auth: new Set(), screens: new Set(), steps: new Set(), accounts: new Map(), entity, list: false, paged: false });
  }
  for (const g of code.operations) {
    const key = `${g.kind} ${g.name}`;
    if (!operations.has(key)) operations.set(key, { method: "POST", origin: "", path: "/graphql", kind: "graphql", graphql: { ...g, query: null }, source: "code", sure: true, times: 0, statuses: new Set(), query: new Map(), body: new Map(Object.entries(g.variables).map(([k, t]) => [k, { kinds: new Set([t]), choices: new Set() }])), auth: new Set(), screens: new Set(), steps: new Set(), accounts: new Map(), entity: null, list: false, paged: false });
  }

  // A write that fits a record tells which of its fields people can set, and for a record nobody could list, that it exists.
  const byName = new Map(entities.map((e) => [e.name, e]));
  for (const op of operations.values()) {
    if (op.source !== "stopped" || !op.body.size || op.kind !== "api" || op.method === "DELETE") continue;
    const words = op.path.split("/").filter((s) => s && !s.startsWith("{") && !/^(api|v\d+|rest)$/i.test(s));
    const last = words.at(-1) ?? "";
    // { article: { title } }: the fields are one level down.
    const only = op.body.size === 1 ? [...op.body.values()][0].shape : null;
    const name = real(ME.test(last) ? "user" : isObject(only) && nameFor([...op.body.keys()][0]) !== "datum" ? nameFor([...op.body.keys()][0]) : nameFor(last));
    // A form that makes something nobody showed us, such as a sign-up: that it exists is all we know.
    const sentNames = isObject(only) ? Object.keys(only.props) : [...op.body.keys()];
    // It sends the very name another record is found by: a sign-up makes what the app shows as a profile.
    const twin = !byName.has(name) && entities.find((e) => /^(username|handle)$/.test(e.id ?? "") && sentNames.includes(e.id));
    if (twin) { twin.also.push(name); byName.set(name, twin); }
    if (!byName.has(name) && op.method === "POST" && (isObject(only) || singular(last) !== last) && !/^(sign|log|register|login|auth|token|session|search|event|track|batch|upload|import|export)/i.test(name)) {
      const made = { name, also: [], as: [], seen: 0, records: 0, id: null, embedded: false, basis: "inferred", from: [`${op.method} ${op.path}`], fields: [] };
      entities.push(made);
      byName.set(name, made);
    }
    const e = byName.get(name);
    if (!e) continue;
    op.entity ??= e.name;
    const sent = isObject(only) ? new Map(Object.entries(only.props).map(([k, v]) => [k, { kinds: new Set([kindName(v)]), choices: new Set() }])) : op.body;
    for (const [k, v] of sent) {
      const f = e.fields.find((x) => x.name === k);
      if (v.kinds.has("secret")) { if (/pass/i.test(k)) e.password = true; continue; }
      if (f) f.set = true;
      else e.fields.push({ name: k, type: [...v.kinds][0] ?? "unknown", required: "only seen in what a form sends", basis: "inferred", set: true, optional: true });
    }
  }
  // What the forms say: which fields have to be filled in, and every choice they offer.
  for (const screen of screens) for (const t of screen.tries ?? []) {
    const form = screen.forms?.find((f) => (f.title || f.submit) === t.form);
    for (const send of t.sends) {
      const [method, path] = send.split(" ");
      const op = [...operations.values()].find((o) => o.method === method && same(o.path, path));
      const e = op?.entity && byName.get(op.entity);
      if (!op || !form) continue;
      (op.forms ??= new Set()).add(`${screen.id}: ${t.form}`);
      if (!e) continue;
      for (const field of form.fields) {
        const f = e.fields.find((x) => x.name === field.name);
        if (!f) continue;
        if (field.required && method === "POST") f.mustFill = true;
        if (field.maxlength) f.limit = Number(field.maxlength);
        if (field.options && field.optionCount <= 14 && !f.relation && f.choices) { f.choices = [...new Set([...f.choices, ...field.options.filter((x) => f.choices.some((c) => (c === c.toLowerCase()) === (x === x.toLowerCase())))])]; f.choicesBasis = "seen"; }
      }
    }
  }
  // /articles/{slug}/comments: a comment belongs to an article, also when it doesn't say so itself.
  for (const op of operations.values()) {
    const m = /\/([\w-]+)\/\{\w+\}\/([\w-]+)$/.exec(op.path);
    if (!m || op.kind !== "api" || !op.list) continue;
    const [holder, child] = [byName.get(real(nameFor(m[1]))), byName.get(op.entity)];
    if (holder && child && holder !== child && nameFor(m[2]) === child.name && !child.fields.some((f) => f.relation?.entity === holder.name) && !holder.fields.some((f) => f.relation?.entity === child.name)) (child.belongs ??= []).push({ entity: holder.name, basis: "inferred", from: `${op.method} ${op.path}` });
  }
  // Something you can switch on and off for a record, with nothing in it: likes, follows, stars.
  const links = [];
  for (const op of operations.values()) {
    if (op.method !== "POST" || op.kind !== "api") continue;
    const m = /^(.*\/)([\w-]+)\/\{\w+\}\/([\w-]+)$/.exec(op.path);
    if (!m || ![...operations.values()].some((o) => o.method === "DELETE" && same(o.path, op.path))) continue;
    const target = real(nameFor(m[2]));
    if (byName.has(target) && !byName.has(real(nameFor(m[3])))) links.push({ name: nameFor(m[3]), entity: target, operation: `POST ${op.path}`, basis: "guess" });
  }

  // {id} after "articles" is the article's own way to be found: {slug}.
  for (const o of operations.values()) {
    if (o.kind !== "api") continue;
    const used = new Set();
    o.path = o.path.split("/").map((part, i, all) => {
      if (!part.startsWith("{")) return part;
      const before = [...all.slice(0, i)].reverse().find((x) => x && !x.startsWith("{")) ?? "";
      const e = byName.get(real(nameFor(before)));
      let name = part.slice(1, -1);
      if (name === "id" || name.length < 3) name = e?.id ?? "id";
      if (used.has(name)) name = `${nameFor(before)}_${name}`;
      used.add(name);
      return `{${name}}`;
    }).join("/");
    if (!o.entity) { const last = o.path.split("/").filter((x) => x && !x.startsWith("{")).at(-1) ?? ""; const n = real(ME.test(last) ? "user" : nameFor(last)); if (byName.has(n)) o.entity = n; }
  }
  for (const l of links) l.operation = [...operations.values()].find((o) => o.method === "POST" && same(o.path, l.operation.slice(5)))?.path.replace(/^/, "POST ") ?? l.operation;

  const flat = [...operations.values()].map((o) => ({
    id: o.graphql ? `${o.graphql.kind} ${o.graphql.name ?? "unnamed"}` : `${o.method} ${o.path}`, method: o.method, origin: o.origin, path: o.path, kind: o.kind, source: o.source, ...(o.sure === false ? { sure: false } : {}), ...(o.graphql ? { graphql: o.graphql } : {}),
    entity: o.entity, list: o.list, paged: !!o.paged, times: o.times, statuses: [...o.statuses], auth: [...o.auth],
    query: Object.fromEntries([...o.query].map(([k, v]) => [k, [...v].join(" or ")])),
    body: Object.fromEntries([...o.body].map(([k, v]) => [k, { type: [...v.kinds].join(" or "), ...(v.choices.size ? { choices: [...v.choices] } : {}), ...(isObject(v.shape) ? { fields: Object.fromEntries(Object.entries(v.shape.props).map(([n, s]) => [n, kindName(s)])) } : {}) }])),
    ...(o.forms ? { forms: [...o.forms] } : {}), screens: [...o.screens], steps: [...o.steps], ...(o.accounts.size > 1 ? { accounts: Object.fromEntries([...o.accounts].map(([k, v]) => [k, [...v]])) } : {}),
  })).sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  return { version: 1, entities: entities.filter((e) => e.fields.length).sort((a, b) => Number(a.embedded) - Number(b.embedded) || b.seen - a.seen), operations: flat, links };
}
