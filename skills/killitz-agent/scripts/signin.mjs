// A person signs in once, in a normal Chrome window. Killitz never sees the password: it only opens the same profile again later.
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { GUARD_FLAGS, Plain, findChrome, home, launch, privateDir, siteName, sleep, talkOf } from "./shared.mjs";

const folder = () => privateDir("signins");
const nameOf = (link, account) => `${siteName(link)}${account ? `@${account.replace(/[^\w-]+/g, "-")}` : ""}`;
/** The saved sign-in for a site, or null. One site never gets the sign-in of another. */
export function savedSignIn(link, account) {
  const dir = path.join(home, "signins", nameOf(link, account));
  return existsSync(dir) ? dir : null;
}
export const listSignIns = () => (existsSync(path.join(home, "signins")) ? readdirSync(folder()).filter((d) => !d.endsWith(".new")) : []);
export async function forget(link, account) {
  const dir = savedSignIn(link, account);
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  return !!dir;
}

/** Sites often end a sign-in when the browser closes. This one closes after every command, so those cookies get a date instead. */
async function keepCookies(chrome) {
  const { cookies } = await chrome.send("Storage.getCookies");
  const brief = cookies.filter((c) => c.session);
  if (brief.length) await chrome.send("Storage.setCookies", { cookies: brief.map(({ name, value, domain, path: p, secure, httpOnly, sameSite, priority, sourceScheme, sourcePort, partitionKey }) => ({ name, value, domain, path: p, secure, httpOnly, sameSite, priority, sourceScheme, sourcePort, partitionKey, expires: Math.floor(Date.now() / 1000) + 30 * 86400 })) });
  return cookies.length;
}

/** The forms of live messages an app sends just to read. After the first click they are all that may be sent, also in later runs. */
const talkFile = (profile) => path.join(profile, "killitz-messages.json");
const NO_NETWORK = ["--proxy-server=127.0.0.1:9", "--proxy-bypass-list=<-loopback>"];

/** Chrome with the saved sign-in, or an empty one. `done` closes it and keeps the sign-in fresh. */
export async function start({ profile = null, show = false, flags = [] } = {}) {
  const chrome = await launch({ show, profile, flags: [...GUARD_FLAGS, ...flags] });
  const talk = talkOf(chrome);
  if (profile && existsSync(talkFile(profile))) Object.assign(talk, { touched: true, known: new Set(JSON.parse(await readFile(talkFile(profile), "utf8"))) });
  return {
    chrome,
    async done() {
      if (profile) await keepCookies(chrome).catch(() => {});
      await chrome.close();
      if (profile && talk.touched) await writeFile(talkFile(profile), JSON.stringify([...talk.known]), { mode: 0o600 });
    },
  };
}

export async function signIn(link, account) {
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) throw new Plain("Signing in needs a screen. Sign in on your own computer, run signin --export there, and bring the file here with signin --import.");
  // Always a new profile. The old one may hold things Killitz tried to save, and this Chrome would send them.
  const saved = path.join(folder(), nameOf(link, account));
  const dir = `${saved}.new`;
  await rm(dir, { recursive: true, force: true });
  const child = spawn(findChrome(), [`--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-background-mode", link], { stdio: "ignore" });
  await new Promise((ok, no) => child.on("exit", ok).on("error", no));
  const count = await settle(dir);
  if (count) {
    await rm(saved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rename(dir, saved);
  } else await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  return count;
}
/** The first start after signing in. Without a network, so the tabs that come back can't do anything. */
export async function settle(dir) {
  const { chrome, done } = await start({ profile: dir, flags: ["--restore-last-session", ...NO_NETWORK] });
  await sleep(800);
  const count = (await chrome.send("Storage.getCookies")).cookies.length;
  await done();
  return count;
}

/** An empty page on a site's own address, without asking the site for anything. */
async function emptyPage(chrome, origin) {
  const tab = await chrome.open({ width: 400, height: 300 });
  await tab.call("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  tab.on("Fetch.requestPaused", ({ requestId }) => tab.call("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "text/html" }], body: "" }).catch(() => {}));
  await tab.call("Page.navigate", { url: `${origin}/` });
  await sleep(400);
  return tab;
}
/** To take a sign-in to another computer, such as a cloud agent. The file is as good as the password: it's for that computer only. */
export async function exportSignIn(link, account, file) {
  const profile = savedSignIn(link, account);
  if (!profile) throw new Plain(`There is no saved sign-in for ${siteName(link)}. Run signin first.`);
  const { chrome, done } = await start({ profile, flags: NO_NETWORK });
  try {
    const { cookies } = await chrome.send("Storage.getCookies");
    const tab = await emptyPage(chrome, new URL(link).origin);
    const local = await tab.evaluate("({ ...localStorage })");
    await writeFile(file, JSON.stringify({ site: siteName(link), cookies, local, talk: existsSync(talkFile(profile)) ? JSON.parse(await readFile(talkFile(profile), "utf8")) : null }), { mode: 0o600 });
    return { cookies: cookies.length, local: Object.keys(local).length };
  } finally {
    await done();
  }
}
export async function importSignIn(link, account, file) {
  const data = JSON.parse(await readFile(file, "utf8").catch(() => { throw new Plain(`Can't read ${file}`); }));
  if (data.site !== siteName(link)) throw new Plain(`That file is for ${data.site}, not for ${siteName(link)}.`);
  const { chrome, done } = await start({ profile: path.join(folder(), nameOf(link, account)), flags: NO_NETWORK });
  try {
    await chrome.send("Storage.setCookies", { cookies: data.cookies.map(({ size, session, ...c }) => (void size, session ? { ...c, expires: undefined } : c)) });
    const tab = await emptyPage(chrome, new URL(link).origin);
    await tab.evaluate(`Object.assign(localStorage, ${JSON.stringify(data.local)}) && 1`);
    await sleep(300);
    if (data.talk) Object.assign(talkOf(chrome), { touched: true, known: new Set(data.talk) });
  } finally {
    await done();
  }
}
