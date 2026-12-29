// One guarded tab: opens pages, clicks, types and takes pictures. The scan and the live session both use it.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { record } from "./recorder.mjs";
import { Plain, sleep } from "./shared.mjs";

const PAGE = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "page.js"), "utf8");
const KEYS = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, PageUp: 33, PageDown: 34, Space: 32 };

/** Chrome gives the mouse to one tab at a time, so tabs that work side by side take turns. */
const turns = new WeakMap();
function inFront(chrome, job) {
  const mine = (turns.get(chrome) ?? Promise.resolve()).then(job);
  turns.set(chrome, mine.catch(() => {}));
  return mine;
}

export async function openTab(chrome, { width = 1440, height = 900, scheme = "light", rules, save, text }) {
  const tab = await chrome.open({ width, height, scheme });
  const rec = await record(chrome, tab, { rules, save, text });
  let world = null;

  /** Runs code beside the page's own, where the page can't see or change it. */
  async function ask(expression) {
    for (let again = 0; ; again++) {
      try {
        if (world === null) {
          const { frameTree } = await tab.call("Page.getFrameTree");
          world = (await tab.call("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "killitz" })).executionContextId;
          await tab.evaluate(`${PAGE}\n;0`, world);
        }
        return await tab.evaluate(expression, world);
      } catch (e) {
        // The page went somewhere else in the meantime.
        if (again > 3 || !/context|navigat|Inspected target/i.test(e.message)) throw e;
        world = null;
        await sleep(200);
      }
    }
  }
  tab.on("Page.frameNavigated", ({ frame }) => { if (!frame.parentId) world = null; });

  async function goto(url, limit = 20_000) {
    // The page is left first, with everything still held. What it saves on its way out is stopped, and the next one starts clean.
    if ((await tab.evaluate("location.href").catch(() => "")) !== "about:blank") await rec.leave(120);
    await rec.holdSockets(false);
    let status = 0;
    let done;
    const loaded = new Promise((r) => (done = r));
    const offs = [tab.on("Page.domContentEventFired", () => done()), tab.on("Network.responseReceived", ({ type, response, frameId }) => { if (type === "Document" && (!frame || frameId === frame)) status = response.status; })];
    let frame = null;
    try {
      const r = await tab.call("Page.navigate", { url });
      frame = r.frameId;
      if (r.errorText && !/ERR_ABORTED/.test(r.errorText)) throw new Plain(`couldn't open it (${r.errorText.replace(/^net::/, "")})`);
      await Promise.race([loaded, sleep(limit)]);
      await rec.quiet(600, 8000);
    } finally {
      for (const f of offs) f();
    }
    world = null;
    return status;
  }
  /** To the page before this one. Between two pages there is always an empty one. */
  async function back() {
    const { currentIndex, entries } = await tab.call("Page.getNavigationHistory");
    const to = entries.slice(0, currentIndex).reverse().find((e) => e.url !== "about:blank");
    if (!to) throw new Plain("There is no page to go back to.");
    await goto(to.url);
  }
  // Chrome answers once the page has handled the event. A page that is busy, or lost the focus, may never do that.
  const input = (method, params) => Promise.race([tab.call(method, params), sleep(1500)]);
  const mouse = (type, x, y, more = {}) => input("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, ...more });
  async function click(ref) {
    const it = JSON.stringify(ref);
    await rec.holdSockets(true);
    return inFront(chrome, async () => {
      await tab.call("Page.bringToFront").catch(() => {});
      const p = await ask(`(() => { const p = KZA.point(${it}); globalThis.kzGot = false; KZA.find(${it}).addEventListener("click", () => (globalThis.kzGot = true), { capture: true, once: true }); return p; })()`);
      if (!p.covered) {
        await mouse("mouseMoved", p.x, p.y, { button: "none", clickCount: 0 });
        await mouse("mousePressed", p.x, p.y);
        await mouse("mouseReleased", p.x, p.y);
      }
      // Something lay over it, or the page lost the focus on the way: press it from code, as a keyboard would.
      // When the click led to another page there is nothing left to press, and that is fine.
      await ask(`globalThis.kzGot === false && (() => { try { KZA.find(${it}).click(); } catch {} })()`);
      return p;
    });
  }
  async function press(name) {
    const code = KEYS[name] ?? (name.length === 1 ? name.toUpperCase().charCodeAt(0) : null);
    if (!code) throw new Plain(`Unknown key: ${name}. Use ${Object.keys(KEYS).join(", ")} or one character.`);
    await rec.holdSockets(true);
    const key = { key: name === "Space" ? " " : name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: code };
    await input("Input.dispatchKeyEvent", { type: name === "Enter" ? "keyDown" : name.length === 1 ? "keyDown" : "rawKeyDown", ...key, ...(name === "Enter" ? { text: "\r" } : name.length === 1 ? { text: name } : {}) });
    await input("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  }
  return {
    tab,
    rec,
    ask,
    goto,
    back,
    click,
    press,
    async type(ref, text) {
      await rec.holdSockets(true);
      const plain = await ask(`(() => { const e = KZA.find(${JSON.stringify(ref)}); e.scrollIntoView({ block: "center" }); if (e.localName === "select") { const o = [...e.options].find((o) => o.text.trim() === ${JSON.stringify(text)} || o.value === ${JSON.stringify(text)}); if (!o) return "options: " + [...e.options].map((o) => o.text.trim()).join(", "); KZA.put(e, o.value); return "set"; } if (/^(date|time|datetime-local|month|week|color|range)$/.test(e.type)) { KZA.put(e, ${JSON.stringify(text)}); return "set"; } e.focus(); if (e.select) e.select(); else if (e.isContentEditable) getSelection().selectAllChildren(e); return "type"; })()`);
      if (plain.startsWith("options")) throw new Plain(`There is no option "${text}". ${plain}`);
      if (plain === "type") await (text ? tab.call("Input.insertText", { text }) : press("Backspace"));
    },
    async scrollThrough() {
      await tab.evaluate("(async () => { const h = Math.min(document.documentElement.scrollHeight, 20000); for (let y = 0; y < h; y += innerHeight * 0.8) { scrollTo({ top: y, behavior: 'instant' }); await new Promise((r) => setTimeout(r, 90)); } scrollTo({ top: 0, behavior: 'instant' }); })()").catch(() => {});
    },
    async picture({ full = true } = {}) {
      const tall = full ? Math.min(6000, await tab.evaluate("document.documentElement.scrollHeight").catch(() => height)) : height;
      const { data } = await tab.call("Page.captureScreenshot", { format: "jpeg", quality: 72, ...(full && tall > height ? { clip: { x: 0, y: 0, width, height: tall, scale: 1 }, captureBeyondViewport: true } : {}) });
      return Buffer.from(data, "base64");
    },
    async close() {
      await tab.close();
      rec.stop();
    },
  };
}
