// Listens to a guarded tab and keeps what the app says to its server, as shapes.
import { guard, sleep } from "./shared.mjs";
import { cleanName, cleanUrl, readBody, shapeOf } from "./shape.mjs";

/** Counting visitors says nothing about the app. */
const TRACKERS = /(^|\.)(google-analytics|googletagmanager|doubleclick|googlesyndication|google|gstatic|facebook|segment|segment\.io|mixpanel|amplitude|hotjar|fullstory|clarity|sentry|sentry-cdn|datadoghq|browser-intake-[\w-]+|posthog|heapanalytics|intercom|intercomcdn|hubspot|hs-analytics|bing|tiktok|linkedin|twitter|x|plausible|cloudflareinsights|newrelic|nr-data|launchdarkly|statsig|optimizely|bugsnag|rudderstack|vercel-insights|vercel-analytics|onetrust|cookielaw|stripe|recaptcha|hcaptcha)\.(com|net|io|ai|ms|dev|org|network)$/i;
const PATH_TRACKERS = /^\/(_vercel\/(insights|speed-insights)|cdn-cgi|monitoring|ingest\/|_next\/static)/;
const MAX_REPLY = 4_000_000;

/** The JSON inside a React Server Components reply: every object and list in it. */
export function readFlight(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const m = /^[0-9a-f]+:(?:[A-Z]+)?([[{].*)$/.exec(line);
    if (!m) continue;
    try {
      out.push(...dataIn(JSON.parse(m[1])));
    } catch {}
  }
  return out;
}
/** Records inside something larger, such as a tree of components: named props that hold data, not markup. */
export function dataIn(value, name = "", out = [], depth = 0) {
  if (!value || typeof value !== "object" || depth > 40) return out;
  if (Array.isArray(value)) {
    if (value[0] === "$" && value.length >= 4) return dataIn(value[3], "", out, depth + 1);
    const rows = value.filter((v) => v && typeof v === "object" && !Array.isArray(v));
    if (name && name !== "children" && rows.length && rows.length === value.length && isRecord(rows[0])) out.push({ name, value });
    else for (const v of value) dataIn(v, name, out, depth + 1);
    return out;
  }
  if (name && name !== "children" && isRecord(value) && hasKey(value)) out.push({ name, value });
  else for (const [k, v] of Object.entries(value)) dataIn(v, k, out, depth + 1);
  return out;
}
const MARKUP = /^(className|children|dangerouslySetInnerHTML|stylesheet|precedence)$/;
const hasKey = (o) => ["id", "_id", "uuid", "slug", "username", "key"].some((k) => k in o);
const isRecord = (o) => {
  const keys = Object.keys(o);
  return keys.length >= 2 && !keys.some((k) => MARKUP.test(k)) && keys.some((k) => o[k] === null || typeof o[k] !== "object") && (hasKey(o) || keys.length >= 3);
};

/**
 * Starts recording. `save(call)` gets every call once it is complete.
 * A call: { method, origin, path, query, status, stopped?, request, reply, auth, kind, screen, step, graphql?, note? }
 */
export async function record(chrome, tab, { rules, save, text = false } = {}) {
  const at = { screen: null, step: null };
  const open = new Map(); // what is on its way
  const reading = new Set();
  const scripts = new Map();
  const headers = new Map(); // how the app signs its requests. Kept in memory only, to repeat a read later
  const notes = { stopped: 0, sockets: new Set(), dialogs: [] };
  const id = (s, r) => `${s}:${r}`;
  let last = Date.now();

  /** How a request proves who it is from, without the proof. */
  const authOf = (h = {}) => {
    const found = [];
    for (const [k, v] of Object.entries(h)) {
      if (/^authorization$/i.test(k)) found.push(`${/^(bearer|basic|token|jwt|digest|apikey|api-key|dpop|aws4-hmac-sha256)(?= )/i.exec(v)?.[1] ?? "A"} ${/^basic/i.test(v) ? "sign-in" : "token"} in Authorization`);
      else if (/^cookie$/i.test(k)) continue;
      else if (/csrf|xsrf/i.test(k)) found.push(`${cleanName(k)} header`);
      else if (/api-?key|x-.*token/i.test(k)) found.push(`${cleanName(k)} header`);
    }
    return found;
  };
  const graphqlOf = (body) => {
    const one = Array.isArray(body) ? body : [body];
    if (!one.some((b) => typeof b?.query === "string" || b?.extensions?.persistedQuery)) return null;
    // Values written into the query itself are taken out. Apps should use variables, but not all do.
    return one.map((b) => ({ name: cleanName(b.operationName ?? /(?:query|mutation|subscription)\s+(\w+)/.exec(b.query ?? "")?.[1] ?? "") || null, query: b.query?.replace(/"(?:[^"\\]|\\.)*"/g, '""').slice(0, 8000) ?? null, variables: shapeOf(b.variables ?? {}, "", { text }) }));
  };
  const keep = (call) => save({ screen: at.screen, step: at.step, ...call });
  const requestOf = (r) => {
    const body = readBody(r.postData, r.headers?.["Content-Type"] ?? r.headers?.["content-type"]);
    return { body, shape: body ? shapeOf(body, "", { text }) : null, graphql: body ? graphqlOf(body) : null };
  };

  const guarded = await guard(chrome, tab, {
    rules,
    onStopped({ method, url, headers: h, body, why }) {
      notes.stopped++;
      last = Date.now();
      const u = new URL(url);
      if (TRACKERS.test(u.hostname) || PATH_TRACKERS.test(u.pathname)) return;
      const { shape, graphql } = requestOf({ postData: body, headers: h });
      keep({ method, ...cleanUrl(url, { text }), stopped: why, status: null, request: shape, reply: null, auth: authOf(h), kind: "api", ...(graphql ? { graphql } : {}) });
    },
  });

  const listen = {
    "Network.requestWillBeSent"(s, { requestId, request, type, redirectResponse }) {
      if (/^(data|blob):/.test(request.url)) return;
      last = Date.now();
      if (redirectResponse) open.delete(id(s, requestId));
      open.set(id(s, requestId), { request, type, at: { ...at } });
    },
    "Network.requestWillBeSentExtraInfo"(s, { requestId, headers: h }) {
      const o = open.get(id(s, requestId));
      if (o) o.cookie = Object.keys(h).some((k) => /^cookie$/i.test(k));
    },
    "Network.responseReceived"(s, { requestId, response }) {
      const o = open.get(id(s, requestId));
      if (o) o.response = response;
    },
    "Network.loadingFailed": (s, { requestId }) => void open.delete(id(s, requestId)),
    "Network.loadingFinished"(s, { requestId, encodedDataLength }) {
      last = Date.now();
      const o = open.get(id(s, requestId));
      open.delete(id(s, requestId));
      if (!o?.response || encodedDataLength > MAX_REPLY) return;
      const job = finished(s, requestId, o).catch(() => {}).finally(() => reading.delete(job));
      reading.add(job);
    },
    "Network.webSocketCreated"(s, { requestId, url }) {
      open.set(id(s, `ws${requestId}`), { url, n: 0 });
      notes.sockets.add(new URL(url).origin + cleanUrl(url).path);
    },
    "Network.webSocketFrameReceived": (s, e) => frame(s, e, "in"),
    "Network.webSocketFrameSent": (s, e) => frame(s, e, "out"),
    "Network.eventSourceMessageReceived"(s, { requestId, data }) {
      const o = open.get(id(s, requestId));
      if (o && (o.n = (o.n ?? 0) + 1) <= 30) message(o.request.url, data, "in", "events");
    },
    "Page.javascriptDialogOpening"(s, { type, message: words }) {
      notes.dialogs.push({ screen: at.screen, step: at.step, type, message: words.slice(0, 200) });
      chrome.send("Page.handleJavaScriptDialog", { accept: type === "beforeunload" }, s).catch(() => {});
    },
  };
  const off = chrome.listen((m) => {
    if (guarded.has(m.sessionId)) listen[m.method]?.(m.sessionId, m.params);
  });
  function frame(s, { requestId, response }, way) {
    const o = open.get(id(s, `ws${requestId}`));
    if (o && response.opcode === 1 && ++o.n <= 60) message(o.url, response.payloadData, way, "socket");
  }
  function message(url, data, way, kind) {
    if (TRACKERS.test(new URL(url).hostname)) return;
    let value;
    try {
      value = JSON.parse(data.replace(/^\d+(?=[[{])/, "")); // Socket.IO puts a number in front
    } catch {
      return;
    }
    keep({ method: way === "in" ? "RECEIVE" : "SEND", ...cleanUrl(url, { text }), status: null, request: way === "out" ? shapeOf(value, "", { text }) : null, reply: way === "in" ? shapeOf(value, "", { text }) : null, auth: [], kind });
  }

  async function finished(s, requestId, o) {
    const { request, response, type } = o;
    const u = new URL(request.url);
    if (TRACKERS.test(u.hostname) || PATH_TRACKERS.test(u.pathname) && type !== "Script") return;
    const mime = response.mimeType ?? "";
    const code = type === "Script" || /javascript/.test(mime);
    const api = type === "XHR" || type === "Fetch" || (type === "Document" && /json/.test(mime));
    if (!code && !api) return;
    const got = await chrome.send("Network.getResponseBody", { requestId }, s);
    const body = got.base64Encoded ? Buffer.from(got.body, "base64").toString() : got.body;
    if (code) return void scripts.set(request.url, body);
    let reply = null;
    let kind = "api";
    if (/x-component/.test(mime)) {
      kind = "page-data";
      for (const { name, value } of readFlight(body)) pageData(name, value, o.at);
      return;
    }
    try {
      reply = JSON.parse(body.replace(/^\)\]\}',?\n/, ""));
    } catch {
      const lines = body.split("\n").filter((l) => /^[[{]/.test(l)).slice(0, 50);
      const rows = lines.flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
      if (!rows.length || rows.length < lines.length) return;
      reply = rows;
    }
    const h = request.headers ?? {};
    const auth = authOf(h);
    if (o.cookie) auth.push("cookie");
    headers.set(u.origin, Object.fromEntries(Object.entries(h).filter(([k]) => /^(authorization|accept|x-|api-?key|content-type)/i.test(k))));
    const { shape, graphql } = requestOf(request);
    save({ ...o.at, method: request.method, ...cleanUrl(request.url, { text }), status: response.status, request: shape, reply: shapeOf(reply, "", { text }), auth, kind, ...(graphql ? { graphql } : {}) });
  }
  /** Data that came inside a page and not from an address of its own. */
  function pageData(name, value, where = at) {
    save({ ...where, method: "PAGE", origin: "", path: cleanName(name), hash: "", query: {}, status: 200, request: null, reply: shapeOf(value, name, { text }), auth: [], kind: "page-data" });
  }

  return {
    at,
    notes,
    scripts,
    headers,
    pageData,
    holdSockets: guarded.holdSockets,
    leave: guarded.leave,
    /** Waits until nothing has happened for `calm` ms, at most `limit`. */
    async quiet(calm = 500, limit = 6000) {
      const end = Date.now() + limit;
      const busy = () => [...open.values()].some((o) => o.request && /^(XHR|Fetch|Document|Script)$/.test(o.type));
      while (Date.now() < end && (Date.now() - last < calm || (busy() && Date.now() - last < 2500))) await sleep(60);
      await Promise.all(reading);
    },
    stop() {
      off();
    },
  };
}
