// Turns data into its shape, so that what people wrote never reaches the disk. This is the only place that sees values.
import { mark } from "./shared.mjs";

const SECRET = /(^|[_-])(pass(word|wd|code)?|pwd|secret|token|jwt|otp|pin|cvv|cvc|ssn|authorization|cookie|csrf|xsrf|signature|credential|private[_-]?key|api[_-]?key|access[_-]?key|client[_-]?secret|session[_-]?(id|key)?)s?$|(Token|Secret|Password|ApiKey|PrivateKey|AccessKey|SessionId)$/i;
/** Fields whose value is one of a few words the app itself chose. Only these keep their value. */
const CHOICE = /(^|[a-z_-])(status|state|type|kind|role|level|priority|severity|category|plan|tier|currency|locale|language|lang|theme|visibility|mode|unit|method|provider|gender|interval|frequency|stage|scope|permission|access|direction|sort|order|format|variant|size|color|colour|event|action|channel|platform|source|period|object|__typename)$/i;
const WORD = /^[A-Za-z][A-Za-z0-9_./:-]{0,31}$/;
/** Several words are kept only when they are the ones apps use for this. Anything else may be what a person wrote. */
const PHRASE = /^((in|under|needs|on|to|not|no|past|over|partially|fully|ready for|waiting for|pending) (progress|review|hold|do|started|status|due|paid|approval|refunded|fulfilled|test(ing)?|qa|payment|set)|(full|part)[ -]time)$/i;

const FORMATS = [
  ["uuid", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i],
  ["secret", /^(eyJ[\w-]+\.[\w-]+\.|sk[-_]|pk[-_]live|gh[pousr]_|xox[abp]-|AKIA|Bearer )/],
  ["datetime", /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/],
  ["date", /^\d{4}-\d\d-\d\d$/],
  ["time", /^\d\d:\d\d(:\d\d)?$/],
  ["email", /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/],
  ["image", /^(https?:\/\/|\/)\S+\.(png|jpe?g|gif|webp|avif|svg)(\?\S*)?$/i],
  ["url", /^https?:\/\/\S+$/],
  ["color", /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i],
  ["objectid", /^[0-9a-f]{24}$/],
  ["ulid", /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/],
  ["cuid", /^c[a-z0-9]{23,}$/],
  ["prefixed-id", /^[a-z]{2,8}_[A-Za-z0-9]{8,}$/],
  ["decimal", /^-?\d+\.\d+$/],
  ["digits", /^\d+$/],
  ["html", /<\/?(p|div|br|ul|h[1-6]|span|strong|a)\b[^>]*>/i],
  ["slug", /^[a-z0-9]+(-[a-z0-9]+)+$/],
];
export const ID_FORMATS = new Set(["uuid", "objectid", "ulid", "cuid", "prefixed-id"]);
export const formatOf = (s) => FORMATS.find(([, r]) => r.test(s))?.[0] ?? (/^(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9_-]{16,40}$/.test(s) ? "prefixed-id" : null);
export const isIdLike = (s) => /^\d+$/.test(s) || ID_FORMATS.has(formatOf(s));
export const isSecret = (name) => SECRET.test(name);

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const TOKEN = /(?=(?:[A-Za-z]*\d){3})(?=\d*[A-Za-z])[A-Za-z0-9]{16,}|\d{5,}/g;
/** A name that came from the app, fit to be written into Markdown or SQL: one line, no backticks, no address or key in it. */
export const cleanName = (s) => String(s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029`]+/g, " ").replace(EMAIL, "{id}").replace(TOKEN, "{id}").replace(/\s+/g, " ").trim().slice(0, 80);
/** A field whose name is data: { "ann@example.com": …, "Ben Private": … }. */
const isDataKey = (k) => /\s|@/.test(k) || k.length > 60 || /^(uuid|secret|email|date|datetime|objectid|ulid|cuid|url)$/.test(formatOf(k) ?? "") || k !== cleanName(k);

/** Is this part of an address someone's, such as an email, or a key that opens something? `before` is the part in front of it. */
export function isPrivatePart(part, before = "") {
  if (!part || part.startsWith("{")) return false;
  const f = formatOf(part);
  return /[\s@]/.test(part) || f === "secret" || part.length > 40 || /^(reset|reset-?password|invite|invitations?|verify|verification|confirm|confirmation|magic|magic-?link|token|join|share|shared|unsubscribe|activate)$/i.test(before) && /\d|[a-z][A-Z]/.test(part);
}
const decoded = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
export const cleanPath = (path) => path.split("/").map((p, i, all) => (isPrivatePart(decoded(p), all[i - 1]) ? "{id}" : p)).join("/");

/** Names of people that came by, in memory only, so that a heading or button can be written down without them. */
const people = new Set();
const PERSON = /^(name|full_?name|display_?name|first_?name|last_?name|nick_?name|user_?name|login|handle)$/i;
function meet(entries) {
  if (!entries.some(([k]) => /^(e?mail|user_?name|avatar(_?url)?|first_?name|last_?name|display_?name|bio|phone)$/i.test(k))) return;
  for (const [k, v] of entries) if (PERSON.test(k) && typeof v === "string" && v.trim().length > 2) people.add(v.trim());
}
const GREETING = /^((?:hi|hello|hey|welcome(?: back)?|good (?:morning|afternoon|evening|night))[,!]?\s+)(?!to\b|back\b).+$/i;
/** The same text without the people in it. */
export function hide(text) {
  let out = text.replace(GREETING, "$1…").replace(EMAIL, "…");
  for (const p of people) if (out.toLowerCase().includes(p.toLowerCase())) out = out.replace(new RegExp(`(?<![\\p{L}\\d])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\d])`, "giu"), "…");
  return out;
}
/** Goes through everything a screen says. Addresses and names of our own are left as they are. */
export const hideIn = (value, key = "") =>
  typeof value === "string" ? (/^(url|path|id|picture|state|links|sends|type|name|sig|outline|where|kind|signIn)$/.test(key) ? value : hide(value))
  : Array.isArray(value) ? value.map((v) => hideIn(v, key))
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hideIn(v, k)])) : value;

const MAX_ITEMS = 25;
const MAX_KEYS = 250;

/**
 * Shapes, all as small as they can be:
 *   { k: "string", f?: format, h?: mark, v?: a choice the app made, len }   { k: "int" | "float", h }   { k: "boolean" | "null" }
 *   { k: "array", len, items: Shape[] }   { k: "object", props: { name: Shape } }   { k: "map", items: Shape[] } (keys are ids)
 * `text` also keeps the words, for people who asked for that.
 */
export function shapeOf(value, name = "", { text = false } = {}, depth = 0) {
  if (value === null || value === undefined) return { k: "null" };
  if (typeof value === "boolean") return { k: "boolean" };
  if (typeof value === "number") {
    const when = Number.isInteger(value) && /(at|time|date|timestamp|created|updated|expires?)$/i.test(name) && value > 1e9 && value < 4e12;
    if (isSecret(name)) return { k: "int", f: "secret" };
    return { k: Number.isInteger(value) ? "int" : "float", ...(when ? { f: value > 1e11 ? "epoch-ms" : "epoch-s" } : { h: mark(value) }) };
  }
  if (typeof value === "string") {
    const f = formatOf(value);
    if (isSecret(name) || f === "secret") return { k: "string", f: "secret" };
    const out = { k: "string", len: value.length };
    if (f) out.f = f;
    if (value && value.length <= 200) out.h = mark(value);
    if (text || (CHOICE.test(name) && (WORD.test(value) || PHRASE.test(value)) && f !== "email" && !ID_FORMATS.has(f))) out.v = value.slice(0, text ? 500 : 32);
    return out;
  }
  if (depth > 9) return { k: Array.isArray(value) ? "array" : "object", ...(Array.isArray(value) ? { len: value.length, items: [] } : { props: {} }) };
  if (Array.isArray(value)) return { k: "array", len: value.length, items: value.slice(0, MAX_ITEMS).map((v) => shapeOf(v, name.replace(/s$/, ""), { text }, depth + 1)) };
  if (typeof value !== "object") return { k: "null" };
  const all = Object.entries(value);
  meet(all);
  const entries = text ? all.map(([k, v]) => [cleanName(k), v]) : all.filter(([k]) => !isDataKey(k));
  if (!entries.length && all.length) return { k: "map", len: all.length, items: all.slice(0, MAX_ITEMS).map(([, v]) => shapeOf(v, name, { text }, depth + 1)) };
  // { "42": {...}, "43": {...} }: the names are ids, so they are data and not fields.
  if (entries.length && entries.every(([k, v]) => isIdLike(k) && v && typeof v === "object")) return { k: "map", len: entries.length, items: entries.slice(0, MAX_ITEMS).map(([, v]) => shapeOf(v, name, { text }, depth + 1)) };
  return { k: "object", props: Object.fromEntries(entries.slice(0, MAX_KEYS).map(([k, v]) => [k, shapeOf(v, k, { text }, depth + 1)])) };
}

/** What a request carried, whatever way it was written. */
export function readBody(body, type = "") {
  if (!body) return null;
  try {
    return JSON.parse(body);
  } catch {}
  if (/multipart/.test(type) || /^--/.test(body)) {
    const out = {};
    for (const m of body.matchAll(/name="([^"]+)"(; filename="[^"]*")?[^]*?\r?\n\r?\n([^]*?)\r?\n--/g)) out[m[1]] = m[2] ? "file" : m[3];
    return Object.keys(out).length ? out : null;
  }
  if (/^[^=&\s]+=/.test(body)) return Object.fromEntries(new URLSearchParams(body));
  return null;
}

/** The address without what people typed: the names of its parameters stay, their values go. */
export function cleanUrl(link, options) {
  const u = new URL(link);
  const query = {};
  for (const [k, v] of u.searchParams) query[cleanName(k)] = shapeOf(/^\d+$/.test(v) ? Number(v) : v, k, options);
  return { origin: u.origin, path: cleanPath(u.pathname.replace(/(.)\/+$/, "$1")), hash: /^#!?\//.test(u.hash) ? cleanPath(u.hash.split("?")[0]) : "", query };
}
