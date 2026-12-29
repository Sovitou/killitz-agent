// Runs inside the page, in a world of its own: finds what can be read, clicked and filled in. No AI, no network.
(() => {
  if (globalThis.KZA) return;
  const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const CONTROL = 'a[href], button, input, select, textarea, summary, [contenteditable=""], [contenteditable="true"], [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"], [role="combobox"], [role="treeitem"], [aria-haspopup], [tabindex]:not([tabindex="-1"])';
  /** Would change something, cost something or end the sign-in. The scan never clicks these. */
  const RISKY = /\b(log ?-?out|sign ?-?out|delete|remove|erase|destroy|deactivate|disable|unsubscribe|leave|revoke|reset|disconnect|buy|pay|purchase|check ?-?out|order now|place order|transfer|withdraw|send|publish|post|invite|approve|reject|refund|cancel (plan|subscription|order)|upgrade|download|export|upload|print|call|allow|accept)\b/i;
  const LEAVES = /\b(sign ?-?in with|continue with|log ?in with|google|github|apple|facebook)\b/i;
  const SUBMIT = /\b(save|create|add|submit|continue|next|sign|log ?in|register|join|update|post|publish|send|confirm|apply|search|done|ok|start|get started|request|book|reserve)\b/i;

  function* walk(root) {
    for (const el of root.children ?? []) {
      if (/^(script|style|template|noscript|head)$/.test(el.localName)) continue;
      yield el;
      if (el.localName === "svg") continue;
      yield* walk(el);
      const inner = globalThis.chrome?.dom?.openOrClosedShadowRoot?.(el) ?? el.shadowRoot;
      if (inner) yield* walk(inner);
      if (el.localName === "iframe") {
        let doc = null;
        try { doc = el.contentDocument; } catch {}
        if (doc?.body) yield* walk(doc);
      }
    }
  }
  const up = (el) => el.assignedSlot || el.parentElement || el.getRootNode()?.host || null;
  const near = (el, sel) => { for (let e = el; e; e = up(e)) if (e.matches?.(sel)) return e; return null; };
  const shown = (el) => {
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const byIds = (el, attr) => clean((el.getAttribute(attr) ?? "").split(/\s+/).map((id) => el.getRootNode().getElementById?.(id)?.textContent).join(" "));
  function nameOf(el) {
    const own = clean(el.getAttribute("aria-label")) || byIds(el, "aria-labelledby");
    if (own) return own.slice(0, 80);
    if (/^(input|select|textarea)$/.test(el.localName)) {
      if (/^(submit|button|reset)$/.test(el.type)) return clean(el.value) || el.type;
      const label = el.labels?.[0];
      let words = "";
      if (label) { const copy = label.cloneNode(true); copy.querySelectorAll("input, select, textarea, button, [role=alert]").forEach((x) => x.remove()); words = clean(copy.textContent); }
      return (words || clean(el.placeholder) || clean(el.title) || clean(el.name) || "").slice(0, 80);
    }
    return (clean(el.innerText ?? el.textContent) || clean(el.title) || clean(el.querySelector?.("img[alt]")?.alt) || clean(el.querySelector?.("svg title")?.textContent) || clean(el.getAttribute("data-testid"))).slice(0, 80);
  }
  const roleOf = (el) => el.getAttribute("role") || { a: "link", button: "button", select: "select", textarea: "text", summary: "button" }[el.localName] || (el.localName === "input" ? { checkbox: "checkbox", radio: "radio", submit: "button", button: "button", file: "file" }[el.type] ?? "text" : "button");

  // ---------- what is on top ----------
  const DIALOG = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
  const LAYER = `${DIALOG}, [role="menu"], [role="listbox"], [popover]`;
  function layers() {
    return [...walk(document)].filter((e) => e.matches(LAYER) && shown(e) && !near(up(e), LAYER)).filter((e) => !e.hasAttribute("popover") || e.matches(":popover-open") || e.matches(DIALOG));
  }
  const front = () => layers().at(-1) ?? null;
  const top = () => layers().filter((e) => e.matches(DIALOG)).at(-1) ?? null;

  // ---------- references an agent can use ----------
  const refs = new Map();
  const known = new WeakMap();
  let count = 0;
  const refOf = (el) => {
    if (!known.has(el)) { known.set(el, `e${++count}`); refs.set(`e${count}`, new WeakRef(el)); }
    return known.get(el);
  };
  function find(ref) {
    const el = refs.get(ref)?.deref();
    if (!el) throw new Error(`There is no ${ref}. Run look again.`);
    if (!el.isConnected) throw new Error(`${ref} is no longer on the page. Run look again.`);
    return el;
  }

  /** The page as short text: headings, words and everything that can be used, in reading order. */
  function outline({ max = 6000, all = false } = {}) {
    const scope = top() ?? document;
    const lines = [];
    let size = 0, left = 0;
    const seenText = new Set();
    const same = new Map();
    const push = (line) => { if (size + line.length > max) { left++; return; } size += line.length + 1; lines.push(line); };
    if (scope !== document) push(`[dialog] ${nameOf(scope) || clean(scope.querySelector("h1,h2,h3")?.textContent)}`);
    for (const el of walk(scope)) {
      if (!shown(el)) continue;
      if (/^h[1-6]$/.test(el.localName) || el.getAttribute("role") === "heading") { const t = clean(el.innerText).slice(0, 100); if (t) push(`${"#".repeat(Number(el.localName[1]) || 2)} ${t}`); seenText.add(el); continue; }
      if (el.matches(CONTROL)) {
        if (near(up(el), "a[href], button, [role=button], [role=menuitem], [role=option], [role=tab]")) continue;
        const role = roleOf(el), name = nameOf(el);
        // Rows of a long list repeat the same controls. Three are enough to see what a row offers.
        const kind = `${role}|${el.className}|${/^(link|option)$/.test(role) ? "" : name}`;
        const n = (same.get(kind) ?? 0) + 1;
        same.set(kind, n);
        if (n > 3 && !all && el.className) { left++; continue; }
        const state = [el.disabled || el.getAttribute("aria-disabled") === "true" ? "disabled" : "", el.getAttribute("aria-expanded") === "true" ? "open" : "", el.getAttribute("aria-selected") === "true" || el.getAttribute("aria-current") ? "current" : "", el.checked || el.getAttribute("aria-checked") === "true" ? "checked" : "", el.required ? "required" : "", el.type === "password" ? "password" : ""].filter(Boolean).join(", ");
        const value = role === "select" ? el.selectedOptions?.[0]?.text : role === "text" && el.type !== "password" ? el.value : "";
        const to = el.localName === "a" ? ` → ${(() => { try { const u = new URL(el.href); return u.origin === location.origin ? u.pathname + (/^#!?\//.test(u.hash) ? u.hash : "") : u.host; } catch { return ""; } })()}` : "";
        push(`${refOf(el)} ${role} "${name}"${value ? ` = "${clean(value).slice(0, 40)}"` : ""}${state ? ` (${state})` : ""}${to}`);
        continue;
      }
      const words = clean([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(" "));
      if (words.length > 1 && !near(el, "a[href], button, [role=button], label, option, h1, h2, h3, h4, h5, h6")) push(`  ${el.getAttribute("role") === "alert" ? "! " : ""}${words.slice(0, 140)}`);
    }
    if (left) lines.push(`… ${left} more. Add --all to see everything.`);
    return lines.join("\n");
  }

  // ---------- forms ----------
  const FIELD = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]), select, textarea, [contenteditable="true"], [role="combobox"]:not(input), [role="switch"], [role="checkbox"]';
  function fieldOf(el) {
    const type = el.localName === "select" ? "select" : el.localName === "textarea" ? "textarea" : el.getAttribute("role") === "combobox" ? "choice" : /^(switch|checkbox)$/.test(el.getAttribute("role") ?? "") ? "checkbox" : el.localName === "input" ? el.type : "rich text";
    const options = el.localName === "select" ? [...el.options].map((o) => clean(o.text)).filter(Boolean) : [];
    const rule = (k) => (el.getAttribute(k) ? { [k]: el.getAttribute(k) } : {});
    return { name: el.name || el.id || "", label: nameOf(el), type, required: !!el.required || el.getAttribute("aria-required") === "true", ...rule("minlength"), ...rule("maxlength"), ...rule("min"), ...rule("max"), ...rule("step"), ...rule("pattern"), ...rule("accept"), ...(el.multiple ? { multiple: true } : {}), ...(options.length ? { options: options.slice(0, 30), optionCount: options.length } : {}) };
  }
  function formBoxes() {
    const boxes = new Set();
    for (const el of walk(document)) if (el.matches(FIELD) && shown(el)) boxes.add(near(el, "form") ?? near(el, DIALOG) ?? near(el, "section, article, main") ?? document.body);
    return [...boxes];
  }
  const fieldsIn = (box) => [...walk(box)].filter((e) => e.matches(FIELD) && shown(e));
  function submitOf(box) {
    const buttons = [...walk(box)].filter((e) => e.matches("button, input[type=submit], [role=button]") && shown(e) && !e.matches("[role=combobox], [aria-haspopup]"));
    return buttons.find((b) => b.type === "submit" && b.hasAttribute("type")) ?? buttons.filter((b) => b.type !== "button" && b.localName !== "div").at(-1) ?? buttons.findLast((b) => SUBMIT.test(nameOf(b))) ?? null;
  }
  function describe(box, i) {
    const button = submitOf(box);
    const heading = nameOf(box.matches("form, dialog, [role=dialog]") && box.hasAttribute("aria-label") ? box : { getAttribute: () => null, getRootNode: () => document, localName: "x" }) || clean((box.querySelector("h1,h2,h3,legend") ?? near(box, DIALOG)?.querySelector("h1,h2,h3"))?.textContent) || (button ? nameOf(button) : "");
    return { i, title: heading.slice(0, 80), action: box.localName === "form" && box.getAttribute("action") ? new URL(box.action, location.href).pathname : "", method: box.localName === "form" ? box.method : "", submit: button ? nameOf(button) : "", fields: fieldsIn(box).map(fieldOf) };
  }
  const forms = () => formBoxes().map(describe);
  const isMoney = (f) => f.fields.some((x) => /card|cvc|cvv|iban|routing|account.?number|ssn|passport/i.test(`${x.name} ${x.label}`)) || /\b(pay|buy|purchase|check ?out|order)\b/i.test(f.submit);

  const INVENTED = [
    [/e-?mail/i, "sample.person@example.com"], [/phone|mobile|tel/i, "+1 555 010 0199"], [/first.?name/i, "Sample"], [/last.?name|surname/i, "Person"], [/user.?name|handle/i, "sampleperson"], [/slug/i, "sample-item"],
    [/url|website|link/i, "https://example.com"], [/zip|postal/i, "10001"], [/city/i, "Sampletown"], [/country/i, "Sampleland"], [/address|street/i, "1 Sample Street"], [/company|organi[sz]ation|workspace|team/i, "Sample Company"], [/colou?r/i, "#3366ff"], [/name|title|subject/i, "Sample item"],
  ];
  function inventFor(f) {
    const about = `${f.name} ${f.label}`;
    if (f.type === "password") return "Sample-Pass-123!";
    if (f.type === "email") return INVENTED[0][1];
    if (f.type === "url") return "https://example.com";
    if (f.type === "tel") return INVENTED[1][1];
    if (f.type === "number" || f.type === "range") return String(Math.max(Number(f.min ?? 1), Math.min(3, Number(f.max ?? 3))));
    if (f.type === "date") return "2030-01-15";
    if (f.type === "datetime-local") return "2030-01-15T09:00";
    if (f.type === "month") return "2030-01";
    if (f.type === "time") return "09:00";
    if (f.type === "color") return "#3366ff";
    const text = f.type === "textarea" || f.type === "rich text" ? "Sample text" : INVENTED.find(([r]) => r.test(about))?.[1] ?? "Sample";
    return f.maxlength ? text.slice(0, Number(f.maxlength)) : text;
  }
  /** Sets a value the way typing does, so frameworks notice. */
  function put(el, value) {
    el.focus();
    if (el.localName === "select") { el.value = value; } else if (el.isContentEditable) { el.textContent = value; } else {
      const proto = el.localName === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    }
    for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true }));
    el.blur();
  }
  function fill(i) {
    const box = formBoxes()[i];
    if (!box) return false;
    for (const el of fieldsIn(box)) {
      const f = fieldOf(el);
      if (f.type === "file" || el.disabled || el.readOnly) continue;
      if (f.type === "select") { const o = [...el.options].find((x) => x.value && !x.disabled && x.index > 0) ?? el.options[0]; if (o) put(el, o.value); }
      else if (f.type === "checkbox" || f.type === "radio") { if (f.required && !el.checked) el.click(); }
      else if (f.type !== "choice" && !el.value) put(el, inventFor(f));
    }
    return true;
  }
  /** What the page says is wrong with a form, in its own words. */
  function complaints() {
    const out = new Set();
    for (const el of walk(top() ?? document)) {
      if (el.matches("input, select, textarea")) { if (el.getAttribute("aria-invalid") === "true") out.add(`${nameOf(el)}: ${byIds(el, "aria-describedby") || byIds(el, "aria-errormessage") || "not valid"}`); else if (el.willValidate && !el.validity.valid && el.validationMessage && el === el.getRootNode().activeElement) out.add(`${nameOf(el)}: ${el.validationMessage}`); }
      else if ((el.getAttribute("role") === "alert" || /(^|[-_ ])(error|invalid|danger)($|[-_ ])/i.test(el.getAttribute("class") ?? "")) && el.children.length < 4 && !el.matches("form, fieldset, label, button") && !el.querySelector("input, select, textarea, button") && shown(el)) { const t = clean(el.innerText); if (t && t.length < 160) out.add(t); }
    }
    return [...out].slice(0, 12);
  }

  // ---------- what the scan may try on its own ----------
  const signature = (el) => `${roleOf(el)}|${nameOf(el).replace(/\d+/g, "0")}`;
  function candidates(max = 14) {
    const seen = new Set(), rows = new Map(), out = [], skipped = new Set();
    for (const el of walk(front() ?? document)) {
      if (!el.matches('button, summary, [role="button"], [role="tab"], [role="menuitem"], [role="switch"], [role="combobox"], [aria-haspopup], [aria-expanded]') || !shown(el) || el.disabled || el.getAttribute("aria-disabled") === "true") continue;
      if (el.localName === "a" && el.href && !/^#?$|^javascript:/.test(el.getAttribute("href"))) continue;
      const name = nameOf(el), sig = signature(el);
      if (seen.has(sig)) continue;
      seen.add(sig);
      if (el.getAttribute("aria-selected") === "true" || el.getAttribute("aria-current")) continue;
      if (RISKY.test(name)) { skipped.add(name); continue; }
      if (LEAVES.test(name) || el.matches("[role=switch]")) continue;
      const form = near(el, "form");
      if (form && submitOf(form) === el) continue; // forms are tried on their own
      const row = `${el.localName}.${el.getAttribute("class")}`;
      rows.set(row, (rows.get(row) ?? 0) + 1);
      const opens = el.matches('[aria-haspopup]:not([aria-haspopup="false"]), [aria-expanded="false"], [role="tab"], summary');
      const word = /\b(new|add|create|edit|open|show|view|more|options|filter|settings|details|menu|manage)\b/i.test(name);
      const score = (opens ? 0 : word ? 1 : 3) + (rows.get(row) > 4 ? 4 : 0) + (near(el, "nav, header, footer") ? 1 : 0);
      out.push({ sig, name: name || "(no name)", ref: refOf(el), score });
    }
    return { list: out.sort((a, b) => a.score - b.score).slice(0, max), more: Math.max(0, out.length - max), skipped: [...skipped].slice(0, 20) };
  }
  const again = (sig) => { for (const el of walk(front() ?? document)) if (el.matches(CONTROL) && shown(el) && signature(el) === sig) return refOf(el); return null; };

  /** Where to click: the middle of the part that is really visible. */
  function point(ref) {
    const el = find(ref);
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const r = el.getBoundingClientRect();
    let [x, y] = [r.left + r.width / 2, r.top + Math.min(r.height / 2, 200)];
    let w = el.ownerDocument.defaultView;
    const hit = el.getRootNode().elementFromPoint?.(x, y);
    const covered = hit && hit !== el && !el.contains(hit) && !hit.contains(el) && !(el.labels && [...el.labels].some((l) => l.contains(hit)));
    while (w !== globalThis && w.frameElement) { const f = w.frameElement.getBoundingClientRect(); x += f.left; y += f.top; w = w.parent; }
    return { x, y, covered: covered ? nameOf(hit) || hit.localName : "", name: nameOf(el), risky: RISKY.test(nameOf(el)), href: el.localName === "a" ? el.href : "" };
  }

  // ---------- links, data and state ----------
  const links = () => {
    // A link should only show something, but some apps sign out or delete with one.
    const does = (a) => /^\s*(log ?-?out|log ?-?off|sign ?-?out|delete|remove|unsubscribe|deactivate|accept|decline|approve|reject|revoke|leave|disconnect|add to (cart|basket|bag))\b/i.test(nameOf(a));
    const at = (sel) => [...new Set([...walk(document)].filter((e) => e.matches(sel) && !does(e)).map((a) => a.href))];
    return { risky: [...new Set([...walk(document)].filter((e) => e.matches("a[href]") && does(e)).map(nameOf))].slice(0, 10), menu: at("header a[href], nav a[href], [role=navigation] a[href], aside a[href]"), all: at("a[href], area[href]").slice(0, 600) };
  };
  /** Data the server put into the page: framework state and structured data. */
  function data() {
    const out = [];
    for (const s of document.querySelectorAll('script[type="application/json"], script[type="application/ld+json"]')) {
      if (s.textContent.length > 4e6) continue;
      try { out.push({ from: s.id || s.type, value: JSON.parse(s.textContent) }); } catch {}
    }
    const flight = [...document.scripts].flatMap((s) => [...s.textContent.matchAll(/self\.__next_f\.push\((\[[^]*?\])\)\s*$/g)].map((m) => m[1])).flatMap((t) => { try { return [JSON.parse(t)[1] ?? ""]; } catch { return []; } }).join("");
    if (flight) out.push({ from: "flight", text: flight });
    for (const s of document.scripts) {
      const m = /^\s*(?:window\.)?(__[A-Z_]+__|__remixContext|__APOLLO_STATE__)\s*=\s*(\{[^]*\});?\s*$/.exec(s.textContent);
      if (m) try { out.push({ from: m[1], value: JSON.parse(m[2]) }); } catch {}
    }
    return out;
  }
  /** Tables on the page: often the only sign of the data behind a page that its server drew. */
  const tables = () => [...document.querySelectorAll("table, [role=table], [role=grid]")].filter(shown).slice(0, 6).map((t) => ({ title: clean(t.caption?.textContent) || clean(near(t, "section, main")?.querySelector("h1,h2,h3")?.textContent), columns: [...t.querySelectorAll("th, [role=columnheader]")].map((h) => clean(h.innerText)).filter(Boolean).slice(0, 30), rows: t.querySelectorAll("tr, [role=row]").length }));

  function wall() {
    const words = `${document.title} ${clean(document.body?.innerText).slice(0, 1500)}`;
    if (/just a moment|attention required|verify (that )?you are (a )?human|are you a robot|unusual traffic|checking your browser|press (and|&) hold/i.test(words) && document.querySelectorAll("a[href]").length < 15) return "robot check";
    return "";
  }
  const signInForm = () => forms().some((f) => f.fields.some((x) => x.type === "password") && f.fields.length <= 4);

  const state = () => {
    const l = layers();
    const box = l.at(-1);
    return { url: location.href, layers: l.length, kind: box ? (box.matches(DIALOG) ? "dialog" : box.getAttribute("role") || "popover") : "", title: box ? clean(box.getAttribute("aria-label")) || byIds(box, "aria-labelledby") || clean(box.querySelector("h1,h2,h3,[role=heading]")?.textContent) || nameOf(box).slice(0, 40) : "", size: document.body?.innerText.length ?? 0, mark: [...walk(document)].filter((e) => e.matches(`${CONTROL}, h1, h2, h3`) && shown(e)).slice(0, 400).map(signature).join("\n") };
  };
  const about = () => ({ url: location.href, title: document.title, heading: clean([...document.querySelectorAll("h1, h2")].find(shown)?.innerText).slice(0, 100), height: document.documentElement.scrollHeight, lang: document.documentElement.lang, wall: wall(), signIn: signInForm(), storage: { local: Object.keys(localStorage), session: Object.keys(sessionStorage) }, regions: [...walk(document)].filter((e) => e.matches("header, nav, main, aside, footer, section, form, table, dialog") && shown(e)).slice(0, 40).map((e) => `${e.localName}${nameOfRegion(e)}`) });
  const nameOfRegion = (e) => { const n = clean(e.getAttribute("aria-label")) || clean(e.querySelector("h1,h2,h3")?.textContent); return n ? `: ${n.slice(0, 60)}` : ""; };

  globalThis.KZA = { outline, forms, isMoney, fill, submitOf: (i) => { const b = formBoxes()[i] && submitOf(formBoxes()[i]); return b ? refOf(b) : null; }, complaints, candidates, again, point, find, put, links, data, tables, state, about, refOf, closeLayer: () => { document.activeElement?.blur?.(); } };
})();
