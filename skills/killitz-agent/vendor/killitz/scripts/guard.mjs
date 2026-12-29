// Keeps a page from changing anything while Killitz works in it. Reads pass. Everything else is stopped inside Chrome,
// before it reaches the network, and handed to `onStopped`. When in doubt it stops.

const READ_METHODS = /^(GET|HEAD|OPTIONS)$/;
/** Some apps read with POST. The last part of the address has to start with a reading word, and hold no word that does something. */
const READ_ALONE = new Set(["search", "msearch", "lookup", "autocomplete", "get", "find", "fetch"]);
const READ_FIRST = new Set([...READ_ALONE, "list", "query", "load", "count"]);
const ACTS = /^(and|or|then|create|update|edit|patch|put|delete|remove|clear|insert|upsert|save|store|set|add|append|push|pop|send|mark|make|modify|change|lock|unlock|increment|decrement|replace|next|refund|tokens?|start|stop|run|execute|exec|reset|generate|issue|claim|consume|ack|reserve|release|assign|approve|reject|cancel|confirm|submit|publish|upload|import|sync|refresh|register|login|logout|checkout|pay|buy|order)$/;
const wordsOf = (name) => name.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z\d]+/).filter(Boolean);
function readsByName(name) {
  const [first, ...rest] = wordsOf(name);
  return rest.length ? READ_FIRST.has(first) && !rest.some((w) => ACTS.test(w)) : READ_ALONE.has(first);
}
/** What says that a request is an operation with a name, or a database command, and not a plain look-up. */
const OPERATION = /\bmutation\b|doc_id|persistedQuery|operationName|\bsql\b|friendly_name/i;
/** Keeps a sign-in alive. Without it a saved sign-in stops working a few minutes later. Making a new API token is not this. */
const REFRESH = /\/(auth|oauth2?|sessions?|identity|login|jwt|tokens?)(\/(v\d+|api|jwt|tokens?|sessions?))?\/refresh$|\/refresh[_-]?tokens?$|\/client\/sessions\/[^/]+\/(tokens|touch)$/i;
const TOKEN_ADDRESS = /\/(oauth2?|auth|token|connect|openid)(\/|$)/i;
/** Opening one of these ends the sign-in. */
const SIGNS_OUT = /(^|[/_-])(log|sign)[-_]?(out|off)([/_-]|$)|\/sessions?\/(end|destroy)|end[-_]?session/i;

function topLevel(body) {
  try {
    return JSON.parse(body) ?? {};
  } catch {
    return Object.fromEntries(new URLSearchParams(body));
  }
}

/** Some servers let a header turn a GET into a DELETE. */
export const realMethod = ({ method, headers = {} }) => (READ_METHODS.test(method) ? (Object.entries(headers).find(([k]) => /^x-(http-)?method(-override)?$/i.test(k))?.[1] ?? method).toUpperCase() : method);

/** What a GraphQL body does: "query", "mutation", "subscription", or null when it doesn't say. */
export function graphqlKind(body) {
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    // application/graphql sends the document as it is.
    data = /^\s*(\{\s*[a-z_]|query\b|mutation\b|subscription\b|fragment\b)/i.test(body) ? { query: body } : null;
  }
  const kinds = (Array.isArray(data) ? data : [data]).map((one) => {
    // Texts go first: a # inside one doesn't start a comment.
    const text = typeof one?.query === "string" ? one.query.replace(/"""[^]*?"""|"(?:[^"\\\n]|\\.)*"/g, '""').replace(/#.*$/gm, "").trim() : "";
    // Something that saves a query for later has more to say than a query does.
    if (!text || !text.includes("{") || Object.keys(one).some((k) => !/^(query|variables|operationName|extensions|id)$/.test(k))) return null;
    // One document can hold several operations. A single mutation makes it a write.
    if (/(^|[^\w$@.:])mutation\b[^{]*\{/.test(text)) return "mutation";
    if (/(^|[^\w$@.:])subscription\b[^{]*\{/.test(text)) return "subscription";
    return /^(\{|query\b|fragment\b)/.test(text) ? "query" : null;
  });
  return kinds.length && kinds.every((k) => k === "query") ? "query" : (kinds.find((k) => k && k !== "query") ?? null);
}

/** The person names each host that may be changed. localhost is every port on this computer. */
const named = (host, list) => list.some((h) => host === h || host.endsWith(`.${h}`) || (h === "localhost" && /^(127\.0\.0\.1|\[::1\])$/.test(host)));

/**
 * May this request leave the browser? Returns { ok, why }.
 * `writes` are the hosts the person allows to change. `reads` are extra addresses they said are safe to POST to, as patterns.
 * `signedIn` lets a saved sign-in renew itself, and keeps it from being ended.
 */
export function decide({ method, url, postData = "" }, { writes = [], reads = [], signedIn = false } = {}) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, why: "write" };
  }
  if (READ_METHODS.test(method)) return signedIn && SIGNS_OUT.test(u.pathname) ? { ok: false, why: "would sign out" } : { ok: true, why: "read" };
  if (named(u.hostname, writes)) return { ok: true, why: "writes are allowed" };
  if (reads.some((r) => r.test(url))) return { ok: true, why: "allowed by you" };
  if (method !== "POST") return { ok: false, why: "write" };
  const kind = graphqlKind(postData);
  if (kind) return kind === "query" ? { ok: true, why: "GraphQL query" } : { ok: false, why: `GraphQL ${kind}` };
  if (signedIn && (REFRESH.test(u.pathname) || (TOKEN_ADDRESS.test(u.pathname) && topLevel(postData).grant_type === "refresh_token"))) return { ok: true, why: "renews the sign-in" };
  if (OPERATION.test(u.search + postData)) return { ok: false, why: "may be a write" };
  const last = u.pathname.split("/").filter(Boolean).pop() ?? "";
  if (/\.algolia(net)?\.(com|net)$/.test(u.hostname) && last === "queries") return { ok: true, why: "looks something up" };
  if (readsByName(last)) return { ok: true, why: "looks something up" };
  return { ok: false, why: "write" };
}

/** The form of a live message without its content: enough to know "subscribe" from "save". Runs here and in the page. */
export function outline(data) {
  if (typeof data !== "string") return "binary";
  const calm = (s) => s.replace(/\d+/g, "0").slice(0, 60);
  const SAYS = /^(type|op|event|method|action|kind|cmd|command|topic|channel|t|e|msg|name|query|path|udfPath|target|fn)$/i;
  const walk = (v, key, d) =>
    v === null || typeof v !== "object" ? (typeof v === "string" && (key === "[]" || SAYS.test(key)) ? calm(v) : typeof v)
    : d > 6 ? "deep"
    : Array.isArray(v) ? `[${v.map((x) => walk(x, "[]", d + 1)).filter((x, i, all) => all.indexOf(x) === i).join()}]`
    : `{${Object.keys(v).sort().map((k) => `${calm(k)}:${walk(v[k], k, d + 1)}`).join()}}`;
  const m = /^(\d*)([[{][^]*)$/.exec(data);
  if (m) try { return m[1] + walk(JSON.parse(m[2]), "", 0); } catch {}
  return data.length < 40 ? calm(data) : "text";
}

/**
 * Runs inside pages and workers. Live sockets can't be stopped from outside, so what they send is held here:
 *   0  everything passes: nothing was touched yet
 *   1  only messages of a form that was sent before anything was touched, such as "subscribe"
 *   2  nothing passes: from the first click until the page is left
 */
const SOCKETS = `(() => {
  if (globalThis.__kzHold) return;
  const state = { mode: 0, known: new Set(), held: 0 };
  Object.defineProperty(globalThis, "__kzHold", { value: state });
  const outline = ${outline};
  const wrap = (type, name) => {
    const proto = globalThis[type]?.prototype, real = proto?.[name];
    if (real) proto[name] = function (...a) { if (state.mode === 2 || (state.mode === 1 && !state.known.has(outline(a[0])))) { state.held++; return; } return real.apply(this, a); };
  };
  wrap("WebSocket", "send");
  wrap("RTCDataChannel", "send");
  // Ways out that can't be held. Apps check for them first, because not every browser has them.
  for (const name of ["WebTransport", "WebSocketStream"]) if (name in globalThis) delete globalThis[name];
  if (globalThis.document) {
    // A shared worker belongs to no tab, so nothing would guard it.
    delete globalThis.SharedWorker;
    // It sends when the browser likes, which can be after everything is closed.
    delete globalThis.fetchLater;
    // A pop-up would take the focus and leave this page deaf. Browsers may refuse them, so apps expect null.
    globalThis.open = () => null;
  }
})()`;
/** For workers whose requests Chrome doesn't always let us stop from outside. Its first ones can slip past, so this is always there. */
const WORKER = `(() => {
  const read = (m) => /^(GET|HEAD|OPTIONS)$/i.test(m || "GET");
  const real = globalThis.fetch;
  if (real) globalThis.fetch = (a, b) => (read(b?.method ?? a?.method) ? real(a, b) : Promise.reject(new TypeError("Failed to fetch")));
  const open = globalThis.XMLHttpRequest?.prototype.open;
  if (open) XMLHttpRequest.prototype.open = function (m, ...rest) { if (!read(m)) throw new TypeError("Blocked"); return open.call(this, m, ...rest); };
})()`;
const LEAVING = 500;

/**
 * Guards a tab and everything it opens: frames on other sites and workers included. Call it before the tab goes anywhere.
 * `watch(sessionId)` is called for each of them before it runs, so a recorder can listen too.
 */
export async function guard(chrome, tab, { rules = {}, onStopped = () => {}, watch = async () => {} } = {}) {
  const sessions = new Map(); // session → { type, script }: the script that tells new pages in it which mode they start in
  const talk = talkOf(chrome);
  let hold = false;

  const mode = () => (hold ? 2 : talk.touched ? 1 : 0);
  const tell = () => `globalThis.__kzHold && (__kzHold.mode = ${mode()}, __kzHold.known = new Set(${JSON.stringify([...talk.known])}), 1)`;
  /** The mode for pages and frames that don't exist yet. The new script is there before the old one goes. */
  async function newPages(sessionId, s) {
    const old = s.script;
    s.script = (await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: `${SOCKETS};${tell()}` }, sessionId)).identifier;
    if (old) await chrome.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: old }, sessionId);
  }
  /** The mode for what is open now, in every frame. Chrome lists the frames each time this is turned on again. */
  async function openPages(sessionId) {
    const contexts = [];
    const stop = chrome.listen((m) => { if (m.sessionId === sessionId && m.method === "Runtime.executionContextCreated" && m.params.context.auxData?.isDefault) contexts.push(m.params.context.id); });
    await chrome.send("Runtime.disable", {}, sessionId).catch(() => {});
    await chrome.send("Runtime.enable", {}, sessionId).catch(() => {});
    stop();
    await Promise.all(contexts.map((contextId) => chrome.send("Runtime.evaluate", { expression: `${SOCKETS};${tell()}`, contextId }, sessionId).catch(() => {})));
  }

  async function protect(sessionId, type) {
    const call = (method, params) => chrome.send(method, params, sessionId);
    const worker = /worker/.test(type);
    const s = { type, script: null };
    sessions.set(sessionId, s);
    const caught = await call("Fetch.enable", { patterns: [{ urlPattern: "*" }] }).then(() => true, () => false);
    if (!caught && !worker) throw new Error("Chrome didn't let Killitz guard this page, so it wasn't opened.");
    if (worker) {
      // A worker that refuses this doesn't get to run.
      const safe = await call("Runtime.evaluate", { expression: `${caught && type === "worker" ? "" : WORKER};${SOCKETS};${tell()};1` }).then((r) => !r.exceptionDetails, () => false);
      if (!safe) return false;
    } else {
      await call("Page.enable").catch(() => {});
      await newPages(sessionId, s);
      // A frame from another site is still held here and answers later, so nobody waits for it.
      const now = call("Runtime.evaluate", { expression: `${SOCKETS};${tell()}` }).catch(() => {});
      if (type === "page") await now;
    }
    await call("Network.enable").catch(() => {});
    await call("Network.setBypassServiceWorker", { bypass: true }).catch(() => {});
    await call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch(() => {});
    await watch(sessionId, type);
    return true;
  }

  await noPopups(chrome);
  const off = chrome.listen(async ({ sessionId, method, params }) => {
    if (!sessions.has(sessionId)) return;
    if (method === "Fetch.requestPaused") {
      const { requestId, request } = params;
      let body = request.postData ?? (request.postDataEntries ?? []).map((e) => Buffer.from(e.bytes ?? "", "base64").toString()).join("");
      // Chrome leaves out large bodies. A request whose body we can't see is judged as one that writes.
      if (!body && request.hasPostData) body = "mutation (too large to read)";
      const verdict = decide({ method: realMethod(request), url: request.url, postData: body }, typeof rules === "function" ? rules() : rules);
      if (verdict.ok) return void chrome.send("Fetch.continueRequest", { requestId }, sessionId).catch(() => {});
      chrome.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }, sessionId).catch(() => {});
      onStopped({ sessionId, method: request.method, url: request.url, headers: request.headers, body, why: verdict.why });
    } else if (method === "Target.attachedToTarget") {
      const child = params.sessionId;
      const ready = await protect(child, params.targetInfo.type).catch(() => false);
      if (ready) await chrome.send("Runtime.runIfWaitingForDebugger", {}, child).catch(() => {});
      else await chrome.send("Target.closeTarget", { targetId: params.targetInfo.targetId }).catch(() => {});
    } else if (method === "Target.detachedFromTarget") {
      sessions.delete(params.sessionId);
    } else if (method === "Network.webSocketFrameSent" && !talk.touched) {
      if (params.response.opcode === 1) talk.known.add(outline(params.response.payloadData));
    } else if (method === "Page.javascriptDialogOpening" && params.type === "beforeunload") {
      chrome.send("Page.handleJavaScriptDialog", { accept: true }, sessionId).catch(() => {});
    }
  });
  await protect(tab.sessionId, "page");

  /** Pages save things as they are left, and Chrome lets go of stopped requests when a tab closes. So the page is left first, still guarded. */
  async function leave(wait = LEAVING) {
    if (!sessions.has(tab.sessionId)) return;
    await Promise.race([chrome.send("Page.navigate", { url: "about:blank" }, tab.sessionId).catch(() => {}), sleep(4000)]);
    await sleep(wait);
  }
  const close = tab.close;
  let closing;
  tab.close = () => (closing ??= (async () => {
    await leave();
    off();
    talk.tabs.delete(tab);
    return close();
  })());
  talk.tabs.add(tab);

  return {
    has: (sessionId) => sessions.has(sessionId),
    leave,
    /** Turned on before the first click: from then on live sockets only receive. Turn it off only on an empty page. */
    async holdSockets(on) {
      if (hold === !!on) return;
      hold = !!on;
      talk.touched ||= hold;
      await Promise.all([...sessions].map(async ([id, s]) => {
        if (/worker/.test(s.type)) return chrome.send("Runtime.evaluate", { expression: tell() }, id).catch(() => {});
        await newPages(id, s).catch(() => {});
        await openPages(id);
      }));
    },
  };
}

/** What a whole browser remembers: the forms of messages sent before anything was touched, and the tabs to leave before it closes. */
const talks = new WeakMap();
export function talkOf(chrome) {
  if (!talks.has(chrome)) {
    const talk = { touched: false, known: new Set(), tabs: new Set() };
    talks.set(chrome, talk);
    const close = chrome.close;
    chrome.close = async () => {
      await Promise.all([...talk.tabs].map((t) => t.close().catch(() => {})));
      return close();
    };
  }
  return talks.get(chrome);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A pop-up would run outside the guard. Chrome holds every new window before its first request, and the ones a page opened are closed. */
const watched = new WeakSet();
async function noPopups(chrome) {
  if (watched.has(chrome)) return;
  watched.add(chrome);
  chrome.listen(({ sessionId, method, params }) => {
    if (sessionId || method !== "Target.attachedToTarget") return;
    const { targetId, openerId } = params.targetInfo;
    if (openerId) chrome.send("Target.closeTarget", { targetId }).catch(() => {});
    else chrome.send("Runtime.runIfWaitingForDebugger", {}, params.sessionId).catch(() => {});
  });
  await chrome.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }] });
}

/** Chrome's own switches for guarded work. */
export const GUARD_FLAGS = ["--block-new-web-contents", "--disable-background-networking", "--disable-component-update"];
