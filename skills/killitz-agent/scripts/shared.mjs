// Finds the /killitz skill's code, which this skill is built on. In the download it is in vendor/. In the Killitz project it is next door.
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const here = path.dirname(fileURLToPath(import.meta.url));
const base = [path.join(here, "../vendor/killitz"), path.resolve(here, "../../killitz")].find((d) => existsSync(path.join(d, "scripts/chrome.mjs")));
if (!base) throw new Error("Part of the skill is missing. Install it again.");
const load = (file) => import(pathToFileURL(path.join(base, "scripts", file)).href);

export const { launch, sleep, findChrome } = await load("chrome.mjs");
export const { guard, decide, graphqlKind, talkOf, GUARD_FLAGS } = await load("guard.mjs");
/** The /killitz command, for the design. */
export const killitz = path.join(base, "scripts/killitz.mjs");

const engine = [path.join(base, "engine"), path.resolve(here, "../../../../extension")].find((d) => existsSync(path.join(d, "content/site.js")));
const page = { URL };
page.window = page;
vm.runInNewContext(readFileSync(path.join(engine, "content/site.js"), "utf8"), page, { filename: "site.js" });
/** Which links belong to a site, and what its sitemaps list. */
export const site = page.KZSite;

/** Sign-ins and the key for fingerprints. Only this user can read it, and it is never inside a project. */
export const home = process.env.KILLITZ_DIR || path.join(homedir(), ".killitz");
export function privateDir(...parts) {
  const dir = path.join(home, ...parts);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

let key;
/** The same value always gives the same mark, and the mark can't be turned back without the key in the home folder. */
export function mark(value) {
  if (!key) {
    const file = path.join(privateDir(), "agent.key");
    if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600 });
    key = readFileSync(file, "utf8");
  }
  return createHmac("sha256", key).update(String(value)).digest("hex").slice(0, 12);
}

/** Something to tell the person, without a stack trace. */
export class Plain extends Error {}

export const siteName = (link) => new URL(link).host.replace(/^www\./, "").replace(/:/g, "-");
/** A web address from what someone typed. */
export function address(text) {
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(text) ? text : `${/^(localhost|127\.|\[::1\])/.test(text) ? "http" : "https"}://${text}`);
    if (/^https?:$/.test(u.protocol)) return u.href;
  } catch {}
  throw new Plain(`This isn't a web address: ${text}`);
}
export const shown = (file) => path.relative(process.cwd(), file).split(path.sep).join("/") || ".";
