// Studies your version the same way and says what is missing or different. Pure comparison; the scan happens in agent.mjs.
const words = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const plain = (s) => words(s).replace(/ /g, "");
const same = (a, b) => { const [x, y] = [a.split("/"), b.split("/")]; return x.length === y.length && x.every((p, i) => p === y[i] || (p.startsWith("{") && y[i].startsWith("{"))); };
const LIKE = { slug: "string", url: "string", image: "string", email: "string", uuid: "id", objectid: "id", ulid: "id", cuid: "id", "prefixed-id": "id", digits: "id", int: "number", float: "number", decimal: "number", datetime: "time", date: "time", "epoch-ms": "time", "epoch-s": "time", html: "string", color: "string" };
const like = (f) => (f.relation ? "record" : /^list/.test(f.type) ? "list" : f.choices ? "string" : LIKE[f.type] ?? f.type);
const fits = (a, b) => a === b || [a, b].includes("unknown") || (/^(id|number|string)$/.test(a) && /^(id|number|string)$/.test(b) && [a, b].includes("id"));

export function compare(theirs, mine) {
  const out = { screens: [], forms: [], records: [], operations: [] };
  const paths = (screens) => [...new Set(screens.filter((s) => !s.opened).map((s) => s.path))];
  const myPaths = paths(mine.screens);
  for (const p of paths(theirs.screens)) out.screens.push({ name: p, ok: myPaths.some((x) => same(x, p)), why: "no such screen was found" });

  const forms = (screens) => { const seen = new Map(); for (const s of screens) for (const f of s.forms) { const k = f.fields.map((x) => plain(x.label || x.name)).join(); if (k && !seen.has(k)) seen.set(k, { ...f, where: s.path }); } return [...seen.values()]; };
  const myForms = forms(mine.screens);
  const has = (f, x) => f.fields.find((y) => [plain(y.label), plain(y.name)].some((n) => n && [plain(x.label), plain(x.name)].includes(n)));
  for (const f of forms(theirs.screens)) {
    const best = myForms.map((m) => ({ m, n: f.fields.filter((x) => has(m, x)).length })).sort((a, b) => b.n - a.n)[0];
    if (!best || best.n < Math.max(1, f.fields.length / 2)) { out.forms.push({ name: `"${f.title || f.submit}" on ${f.where}`, ok: false, why: "no form with these fields" }); continue; }
    const wrong = f.fields.flatMap((x) => { const y = has(best.m, x); return !y ? [`no field "${x.label || x.name}"`] : [x.required && !y.required ? `"${x.label || x.name}" should be required` : "", x.type !== y.type && !(/text|search/.test(x.type) && /text|search/.test(y.type)) ? `"${x.label || x.name}" is ${y.type}, was ${x.type}` : ""].filter(Boolean); });
    out.forms.push({ name: `"${f.title || f.submit}" on ${f.where}`, ok: !wrong.length, why: wrong.join("; ") });
  }

  for (const e of theirs.model.entities.filter((x) => !x.embedded && x.seen)) {
    const fields = new Set(e.fields.map((f) => plain(f.name)));
    const best = mine.model.entities.map((m) => ({ m, n: m.fields.filter((f) => fields.has(plain(f.name))).length + ([m.name, ...m.also].some((n) => n === e.name || e.also.includes(n)) ? 3 : 0) })).sort((a, b) => b.n - a.n)[0];
    if (!best || best.n < 2) { out.records.push({ name: e.name, ok: false, why: "no such record was found" }); continue; }
    const wrong = e.fields.filter((f) => !/form sends/.test(f.required)).flatMap((f) => { const g = best.m.fields.find((x) => plain(x.name) === plain(f.name)); return !g ? [`no ${f.name}`] : fits(like(f), like(g)) ? [] : [`${f.name} is ${g.type}, was ${f.type}`]; });
    out.records.push({ name: e.name, ok: !wrong.length, why: wrong.join("; ") });
  }
  for (const o of theirs.model.operations.filter((x) => x.kind === "api" && x.source !== "code")) out.operations.push({ name: o.id, ok: mine.model.operations.some((m) => m.method === o.method && same(m.path, o.path)), why: "not used by your version. Fine when you do it another way" });
  return out;
}

export function report(result, { site, mine, design = [] }) {
  const section = (title, list, note = "") => (list.length ? [`## ${title}: ${list.filter((x) => x.ok).length} of ${list.length}`, "", ...(note ? [note, ""] : []), ...list.map((x) => `- ${x.ok ? "✓" : "✗"} ${x.name}${x.ok ? "" : `: ${x.why}`}`), ""] : []);
  return ["# Your version beside the original", "", `${mine}, compared with what was found on ${site}.`, "", ...section("Screens", result.screens), ...section("Forms", result.forms), ...section("Records", result.records), ...section("Operations", result.operations, "Your API may be different. This list only matters when you want the same one."), ...(design.length ? ["## Look", "", ...design.map((d) => `- ${d}`), ""] : [])].join("\n");
}
