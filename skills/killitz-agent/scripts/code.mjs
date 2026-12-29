// Reads the scripts the app sent to the browser, for addresses and operations that nobody used while we watched.
// Pure text in, facts out. Everything found here is marked as "in the app's code".

const VERB = /\b(get|post|put|patch|delete|del)\s*(?:<[^<>()]{0,80}>)?\(\s*$/i;

/** One JavaScript expression made of strings and names: "/a/" + id + "/b" or `/a/${id}/b`. Returns { path, end }. */
export function readPath(src, at) {
  let i = at, out = "", texts = 0;
  const space = () => { while (/\s/.test(src[i] ?? "")) i++; };
  for (;;) {
    space();
    const q = src[i];
    if (q === '"' || q === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== q && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      out += src.slice(i + 1, j);
      texts++;
      i = j + 1;
    } else if (q === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== "`") {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "$" && src[j + 1] === "{") {
          let depth = 1, k = j + 2;
          while (k < src.length && depth && k - j < 200) { if (src[k] === "{") depth++; else if (src[k] === "}") depth--; k++; }
          out += `{${nameIn(src.slice(j + 2, k - 1))}}`;
          j = k;
        } else out += src[j++];
      }
      texts++;
      i = j + 1;
    } else {
      const m = /^[\w$][\w$.?]*(?:\([^()]{0,60}\))?/.exec(src.slice(i, i + 160));
      if (!m) return null;
      out += `{${nameIn(m[0])}}`;
      i += m[0].length;
    }
    space();
    if (src[i] !== "+") break;
    i++;
  }
  return texts && out.length < 300 ? { path: out, end: i } : null;
}
const nameIn = (code) => {
  const word = [...code.replace(/encodeURIComponent|toString|String|JSON\.stringify/g, "").matchAll(/[A-Za-z_$][\w$]*/g)].map((m) => m[0]).filter((w) => w.length > 2 && !/^(this|props|params|state|data|value|undefined|null)$/.test(w)).pop();
  return word ?? "id";
};

/** An address on the app's server, or null for anything else that looks like a path. */
function toPath(raw) {
  let p = raw.replace(/\\\//g, "/");
  const host = /^https?:\/\/([^/{]+)/.exec(p)?.[1] ?? "";
  p = p.replace(/^https?:\/\/[^/{]+/, "").replace(/^(\{[^}]*\})+(?=\/)/, "").split(/[?#]/)[0];
  if (!p.startsWith("/")) p = `/${p}`;
  p = p.replace(/\{\}/g, "{id}").replace(/(.)\/+$/, "$1").replace(/\{(\w+)\}\{\w+\}/g, "{$1}");
  // "/articles{suffix}": the end is a query or an extra, not a part of the address.
  p = p.replace(/([^/{])\{\w+\}$/, "$1");
  if (!/^(\/([\w.@:~-]+|\{\w+\}))+$/.test(p) || !/[a-z]{2}/i.test(p.replace(/\{\w+\}/g, "")) || p.length > 160) return null;
  if (/\.(js|css|png|jpe?g|svg|gif|webp|ico|woff2?|html|map|mp4|wasm|txt|xml)$/i.test(p) || /^\/(assets|static|_next|node_modules|images?|fonts?)\//.test(p)) return null;
  return { host, path: p };
}

export function readScript(src) {
  const calls = new Map(), routes = new Set(), operations = new Map();
  const add = (method, raw, sure) => {
    const p = toPath(raw);
    if (p && !/w3\.org|schema\.org|reactjs|github\.com|mozilla/.test(p.host)) calls.set(`${method} ${p.host}${p.path}`, { method, ...p, sure });
  };
  // client.post("/x/" + id)
  for (const m of src.matchAll(/\.(get|post|put|patch|delete|del)\s*(?:<[^<>()]{0,80}>)?\(\s*(?=["'`]|[\w$.]+\s*\+\s*["'`])/gi)) {
    const r = readPath(src, m.index + m[0].length);
    // map.get("key") and headers.delete("name") look the same. An address has a slash.
    if (r && /\/|\{/.test(r.path) && /[a-z]/i.test(r.path) && r.path.includes("/")) add(m[1].toUpperCase().replace(/^DEL$/, "DELETE"), r.path, true);
  }
  // fetch("/x", { method: "POST" }) and the many helpers around it: api("/x", { method: "PATCH" })
  for (const m of src.matchAll(/\b([\w$]+)\(\s*(?=["'`])/g)) {
    if (VERB.test(m[0]) && src[m.index - 1] === ".") continue;
    const r = readPath(src, m.index + m[0].length);
    if (!r || !r.path.includes("/")) continue;
    const options = /^\s*,\s*\{([^]{0,400})/.exec(src.slice(r.end, r.end + 420))?.[1] ?? "";
    const method = /\bmethod\s*:\s*["'`](GET|POST|PUT|PATCH|DELETE)["'`]/i.exec(options)?.[1]?.toUpperCase();
    if (method) add(method, r.path, true);
    else if (/^(fetch|\$fetch|ofetch|useSWR|axios|request|api)$/i.test(m[1]) || /^(https?:\/\/[^/]+)?\/(api|rest|v\d+)\//.test(r.path)) add("GET", r.path, false);
  }
  // { url: "/x", method: "POST" }, either way round
  for (const m of src.matchAll(/\b(?:url|path|endpoint)\s*:\s*(?=["'`])/g)) {
    const r = readPath(src, m.index + m[0].length);
    if (!r?.path.startsWith("/") && !/^https?:/.test(r?.path ?? "")) continue;
    // Only inside the same braces, or a neighbour's method would be taken for this one.
    const around = `${src.slice(Math.max(0, m.index - 60), m.index).split(/[{}]/).pop()} ${src.slice(r.end, r.end + 80).split("}")[0]}`;
    const method = /\b(?:method|type)\s*:\s*["'`](GET|POST|PUT|PATCH|DELETE)["'`]/i.exec(around)?.[1]?.toUpperCase();
    if (method) add(method, r.path, true);
  }
  // Router tables: path: "article/:slug"
  for (const m of src.matchAll(/\bpath\s*:\s*["'`]([\w/:.*?()[\]-]{0,120})["'`]/g)) if (/^\/?[\w-]*(\/|:|$)/.test(m[1]) && !/\.\w{2,4}$/.test(m[1]) && /[\w]/.test(m[1])) routes.add(toRoute(m[1]));
  const next = /sortedPages\s*[:=]\s*\[([^\]]{2,20000})\]/.exec(src)?.[1];
  if (next) for (const m of next.matchAll(/["']([^"']+)["']/g)) if (!/^\/_/.test(m[1])) routes.add(toRoute(m[1]));
  // GraphQL documents
  for (const m of src.matchAll(/\b(query|mutation|subscription)\s+([A-Za-z_]\w*)\s*(\(([^()]{0,1500})\))?\s*(?:@\w+[^{]{0,80})?\{/g))
    operations.set(`${m[1]} ${m[2]}`, { kind: m[1], name: m[2], variables: Object.fromEntries([...(m[4] ?? "").matchAll(/\$(\w+)\s*:\s*([\w![\]]+)/g)].map((v) => [v[1], v[2]])) });
  return { calls: [...calls.values()], routes: [...routes], operations: [...operations.values()], mapped: /\/\/[#@]\s*sourceMappingURL=(?!data:)\S+\s*$/.test(src.slice(-500)) };
}
/** :slug, [slug], [...rest] and (group) written one way. */
export const toRoute = (r) => `/${r.replace(/^\//, "").split("/").filter((s) => !/^\(.*\)$/.test(s)).map((s) => s.replace(/^\[+(?:\.\.\.)?(\w+)\]+$/, "{$1}").replace(/^:(\w+).*$/, "{$1}").replace(/^\*+$/, "{rest}")).join("/")}`.replace(/(.)\/+$/, "$1");

/** Parts of the app that load later: files its scripts name but that no page has asked for yet. */
export function laterFiles(scripts, max = 60) {
  const out = new Set();
  for (const [url, src] of scripts) for (const m of src.matchAll(/["'`]((?:\.{0,2}\/)?[\w@/.-]{1,120}\.m?js)["'`]/g)) {
    try {
      const u = new URL(/^(\.|\/)/.test(m[1]) ? m[1] : /^(assets|static|_next|chunks|js)\//.test(m[1]) ? `/${m[1]}` : `./${m[1]}`, url);
      if (u.origin === new URL(url).origin && !scripts.has(u.href)) out.add(u.href);
    } catch {}
  }
  return [...out].slice(0, max);
}

export function readScripts(scripts) {
  const all = { calls: new Map(), routes: new Set(), operations: new Map(), files: 0, mapped: 0 };
  for (const [, src] of scripts) {
    if (src.length > 12_000_000) continue;
    const r = readScript(src);
    all.files++;
    if (r.mapped) all.mapped++;
    for (const c of r.calls) { const k = `${c.method} ${c.host}${c.path}`; if (!all.calls.get(k)?.sure) all.calls.set(k, c); }
    for (const x of r.routes) all.routes.add(x);
    for (const o of r.operations) all.operations.set(`${o.kind} ${o.name}`, o);
  }
  return { calls: [...all.calls.values()].slice(0, 800), routes: [...all.routes].slice(0, 400), operations: [...all.operations.values()].slice(0, 800), files: all.files, mapped: all.mapped };
}
