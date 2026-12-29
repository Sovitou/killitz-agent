// Writes the model as things you can use: a Postgres schema, OpenAPI, TypeScript types and invented data.
// Pure: a model goes in, text comes out.
import { plural, snake } from "./model.mjs";

const RESERVED = new Set("all analyse analyze and any array as asc asymmetric both case cast check collate column constraint create current_date current_role current_time current_user default deferrable desc distinct do else end except false fetch for foreign from grant group having in initially intersect into lateral leading limit localtime not null offset on only or order placing primary references returning select session_user some symmetric table then to trailing true union unique user using variadic when where window with".split(" "));
const q = (name) => (RESERVED.has(name) || !/^[a-z_][a-z0-9_]*$/.test(name) ? `"${name.replace(/["\u0000-\u001f]/g, "")}"` : name);
/** One line, so that nothing after it leaves the comment. */
const line = (s) => String(s).replace(/\s+/g, " ");
const text = (s) => `'${String(s).replace(/'/g, "''")}'`;
const pascal = (s) => snake(s).split("_").map((w) => w[0].toUpperCase() + w.slice(1)).join("");
const NATURAL = /^(slug|username|handle|key|code)$/;

const SQL = { uuid: "uuid", int: "integer", float: "numeric", decimal: "numeric", boolean: "boolean", datetime: "timestamptz", date: "date", time: "time", "epoch-ms": "timestamptz", "epoch-s": "timestamptz", object: "jsonb", mixed: "jsonb", null: "text", unknown: "text", array: "jsonb" };
const sqlType = (t) => { const list = /^list of (.*)$/.exec(t); return list ? `${SQL[list[1]] && SQL[list[1]] !== "jsonb" ? SQL[list[1]] : list[1] === "object" ? "jsonb" : "text"}[]` : SQL[t] ?? "text"; };

/** How the tables fit together. The SQL and the invented data both follow it. */
export function tables(model) {
  const byName = new Map(model.entities.map((e) => [e.name, e]));
  const tableOf = (e) => snake(plural(e.name));
  const keyOf = (e) => {
    const f = e.fields.find((x) => x.name === e.id);
    // A name people can read is unique, but it can change. It gets a real key beside it.
    if (!f || NATURAL.test(f.name)) return { column: "id", type: "bigint", made: true };
    return { column: snake(f.name), type: /int|digits/.test(f.type) ? "bigint" : f.type === "uuid" ? "uuid" : "text", made: false };
  };
  const person = byName.get("user") ?? byName.get("account") ?? byName.get("member") ?? byName.get("profile") ?? model.entities.find((e) => e.fields.some((f) => /^(email|username)$/.test(f.name)));
  const linked = new Map(model.links.map((l) => [`${l.entity}.${l.name}`, l]));
  const out = [];
  const joins = new Map();
  const parents = new Map(); // child → who holds it

  for (const e of model.entities) {
    if (e.embedded) continue;
    const key = keyOf(e);
    const t = { name: tableOf(e), entity: e.name, key, columns: [], notes: [], basis: e.basis ?? "seen", seen: e.seen };
    const have = new Set([key.column]);
    const add = (c) => { if (!have.has(c.name)) { have.add(c.name); t.columns.push(c); } };
    if (key.made && e.id) add({ name: snake(e.id), type: "text", notNull: true, unique: true, field: e.id, why: "how the app finds it" });
    for (const f of e.fields) {
      const col = snake(f.name);
      if (f.name === e.id) continue;
      // "favorited" is about the person who looks, and lives in the table that links them.
      const link = [...linked.values()].find((l) => l.entity === e.name && new RegExp(`^(is_?|has_?|viewer_?(has_?)?)?${l.name.replace(/e?$/, "")}(e?d|ing)$`, "i").test(snake(f.name)));
      if (link) { t.notes.push(`${f.name}: not a column. It says whether the viewer is in ${snake(`${person?.name ?? "user"}_${plural(link.name)}`)}`); continue; }
      if (f.computed && !f.set) { t.notes.push(`${f.name}: probably worked out, not stored (${f.computed})`); continue; }
      const need = f.mustFill;
      const why = need ? "a form requires it" : f.nullable ? "was empty at least once" : /form/.test(f.required) ? "from a form" : f.optional ? "not always sent" : e.seen ? `never empty in ${e.seen}` : "from a form";
      const r = f.relation;
      if (r) {
        const other = byName.get(r.entity);
        if (!other || other.embedded) { add({ name: col, type: "jsonb", field: f.name, why: `holds ${other ? other.fields.map((x) => x.name).join(", ") : r.entity}` }); continue; }
        if (!r.many) {
          const base = r.by === "id" ? col.replace(/_(uuid|slug)$/, "_id") : `${col}_id`;
          add({ name: base === `${col}_id` && have.has(base) ? base : base, type: keyOf(other).type, references: tableOf(other), to: keyOf(other).column, notNull: !!need, field: f.name, basis: r.basis, why });
          continue;
        }
        // A list. When the other side points back it is one-to-many already.
        if (other.fields.some((x) => x.relation?.entity === e.name && !x.relation.many)) { t.notes.push(`${f.name}: the ${tableOf(other)} that point here`); continue; }
        if (other.fields.some((x) => x.relation?.entity === e.name && x.relation.many) || other.seen > other.records * 1.3 || r.by === "id") {
          const pair = [t.name, tableOf(other)].sort();
          joins.set(pair.join("|"), { name: snake(`${e.name}_${tableOf(other)}`), a: e, b: other, basis: "inferred", why: `${e.name}.${f.name} is a list, and the same ${other.name} turns up on several` });
          t.notes.push(`${f.name}: through ${snake(`${e.name}_${tableOf(other)}`)}`);
        } else {
          (parents.get(other.name) ?? parents.set(other.name, new Set()).get(other.name)).add(e.name);
          t.notes.push(`${f.name}: the ${tableOf(other)} that point here`);
        }
        continue;
      }
      if (f.points) t.notes.push(`${f.name}: looks like the id of a ${f.points}, which was never seen`);
      add({ name: col, type: f.limit ? `varchar(${f.limit})` : sqlType(f.type), choices: f.choices, notNull: !!need || f.type === "boolean" && !f.nullable && !f.optional, field: f.name, why, ...(NATURAL.test(col) || (col === "email" && e === person) ? { unique: true } : {}), ...(/^created_?at$/.test(col) ? { now: true } : {}) });
    }
    if (e.password) add({ name: "password_hash", type: "text", why: "the sign-up form sends a password. Never store it as it is" });
    out.push(t);
  }
  for (const e of model.entities) for (const b of e.belongs ?? []) (parents.get(e.name) ?? parents.set(e.name, new Set()).get(e.name)).add(b.entity);
  for (const [child, set] of parents) {
    const t = out.find((x) => x.entity === child);
    for (const p of set) { const other = byName.get(p); const name = `${snake(p)}_id`; if (t && !t.columns.some((c) => c.name === name)) t.columns.push({ name, type: keyOf(other).type, references: tableOf(other), to: keyOf(other).column, field: null, basis: "inferred", why: `it is always shown inside its ${p}` }); }
  }
  for (const j of joins.values()) out.push({ name: j.name, join: true, basis: j.basis, notes: [j.why], sides: [j.a, j.b].map((e) => ({ name: `${snake(e.name)}_id`, type: keyOf(e).type, references: tableOf(e), to: keyOf(e).column })) });
  for (const l of model.links) {
    const other = byName.get(l.entity);
    if (!person || !other || other.embedded) continue;
    const self = other === person;
    out.push({ name: snake(`${person.name}_${plural(l.name)}`), join: true, basis: l.basis, notes: [`from ${l.operation}`], sides: [{ name: self ? `${snake(l.name)}er_id`.replace("eer_", "er_") : `${snake(person.name)}_id`, type: keyOf(person).type, references: tableOf(person), to: keyOf(person).column }, { name: `${snake(other.name)}_id`, type: keyOf(other).type, references: tableOf(other), to: keyOf(other).column }] });
  }
  return out;
}

export function toSql(model, site) {
  const all = tables(model);
  const lines = [`-- A Postgres schema for an app like ${site}, worked out from what its pages show and send.`, "-- It is a design that fits the evidence, not a copy of their database. The notes say what each part rests on.", ""];
  const later = [];
  for (const t of all) {
    lines.push(t.join ? `-- ${t.basis}: ${line(t.notes.join("; "))}` : `-- ${t.entity}: ${t.seen ? `seen ${t.seen} times` : "only known from a form"}`);
    if (!t.join) for (const n of t.notes) lines.push(`--   ${line(n)}`);
    const rows = [];
    if (t.join) {
      for (const s of t.sides) { rows.push([`${q(s.name)} ${s.type} not null`, ""]); later.push(`alter table ${q(t.name)} add foreign key (${q(s.name)}) references ${q(s.references)} (${q(s.to)}) on delete cascade;`); }
      rows.push(["created_at timestamptz not null default now()", ""], [`primary key (${t.sides.map((s) => q(s.name)).join(", ")})`, ""]);
    } else {
      const k = t.key;
      rows.push([`${q(k.column)} ${k.type}${k.type === "bigint" ? " generated by default as identity" : k.type === "uuid" ? " default gen_random_uuid()" : ""} primary key`, k.made ? "added: the app never shows a stored id" : ""]);
      for (const c of t.columns) {
        const check = c.choices?.length > 1 ? ` check (${q(c.name)} in (${c.choices.map(text).join(", ")}))` : "";
        rows.push([`${q(c.name)} ${c.type}${c.notNull ? " not null" : ""}${c.unique ? " unique" : ""}${c.now ? " default now()" : ""}${check}`, `${c.why ?? ""}${c.basis && c.basis !== "seen" ? `, ${c.basis}` : ""}${c.choices ? (c.choices.length > 1 ? ". There may be more choices" : `. Only ${c.choices[0]} was seen`) : ""}`]);
        if (c.references) later.push(`alter table ${q(t.name)} add foreign key (${q(c.name)}) references ${q(c.references)} (${q(c.to)});`, `create index on ${q(t.name)} (${q(c.name)});`);
      }
    }
    lines.push(`create table ${q(t.name)} (`, ...rows.map(([sql, note], i) => `  ${sql}${i < rows.length - 1 ? "," : ""}${note ? `  -- ${line(note)}` : ""}`), ");", "");
  }
  if (later.length) lines.push("-- How they belong together", ...later, "");
  return lines.join("\n");
}

// ---------- types ----------
const TS = { int: "number", float: "number", "epoch-ms": "number", "epoch-s": "number", boolean: "boolean", object: "Record<string, unknown>", mixed: "unknown", unknown: "unknown", null: "null", array: "unknown[]" };
const propName = (n) => (/^[A-Za-z_$][\w$]*$/.test(n) ? n : JSON.stringify(n));
export function toTypes(model, site) {
  const lines = [`// What the server of ${site} answers with, as it was seen. "?" means it wasn't always there.`, ""];
  for (const e of model.entities) {
    lines.push(`export interface ${pascal(e.name)} {`);
    for (const f of e.fields) {
      const list = /^list of (.*)$/.exec(f.type);
      let t = f.relation && f.relation.by !== "id" ? pascal(f.relation.entity) + (f.relation.many ? "[]" : "") : f.choices ? f.choices.map((c) => JSON.stringify(c)).join(" | ") : list ? `${TS[list[1]] ?? "string"}[]` : TS[f.type] ?? "string";
      if (f.nullable) t += " | null";
      const note = { uuid: "uuid", datetime: "ISO date and time", date: "ISO date", email: "email", url: "link", image: "link to a picture", slug: "", "epoch-ms": "milliseconds since 1970", "epoch-s": "seconds since 1970", decimal: "a number as text" }[f.type];
      lines.push(`  ${propName(f.name)}${f.optional ? "?" : ""}: ${t};${note ? ` // ${note}` : ""}`);
    }
    lines.push("}", "");
  }
  return lines.join("\n");
}

// ---------- OpenAPI ----------
const FORMAT = { uuid: { format: "uuid" }, datetime: { format: "date-time" }, date: { format: "date" }, email: { format: "email" }, url: { format: "uri" }, image: { format: "uri" }, secret: { format: "password" } };
function apiType(t) {
  const list = /^list of (.*)$/.exec(t);
  if (list) return { type: "array", items: apiType(list[1]) };
  if (/ or /.test(t)) return { anyOf: t.split(" or ").map(apiType) };
  return { int: { type: "integer" }, "epoch-ms": { type: "integer" }, "epoch-s": { type: "integer" }, float: { type: "number" }, boolean: { type: "boolean" }, object: { type: "object" }, array: { type: "array", items: {} }, null: { type: "null" }, mixed: {}, unknown: {} }[t] ?? { type: "string", ...FORMAT[t] };
}
export function toOpenApi(model, site) {
  const ops = model.operations.filter((o) => o.kind === "api");
  const origins = [...new Set(ops.map((o) => o.origin).filter(Boolean))];
  const ref = (n) => ({ $ref: `#/components/schemas/${pascal(n)}` });
  const doc = {
    openapi: "3.1.0",
    info: { title: `API of ${site}, as it was seen`, version: "1", description: "Worked out from the traffic and the code of the app. x-source says how each operation is known: seen (used while we watched), stopped (a form tried to send it and it was kept back) or code (only found in the app's scripts)." },
    servers: origins.map((url) => ({ url })),
    paths: {},
    components: { schemas: {} },
  };
  for (const e of model.entities)
    doc.components.schemas[pascal(e.name)] = {
      type: "object",
      required: e.fields.filter((f) => !f.optional).map((f) => f.name),
      properties: Object.fromEntries(e.fields.map((f) => {
        let t = f.relation && f.relation.by !== "id" ? (f.relation.many ? { type: "array", items: ref(f.relation.entity) } : ref(f.relation.entity)) : { ...apiType(f.type), ...(f.choices ? { enum: f.nullable ? [...f.choices, null] : f.choices } : {}) };
        if (f.nullable) t = t.$ref ? { anyOf: [t, { type: "null" }] } : { ...t, type: [t.type, "null"].flat().filter(Boolean) };
        return [f.name, t];
      })),
    };
  for (const o of ops) {
    const body = Object.entries(o.body);
    const bodySchema = { type: "object", properties: Object.fromEntries(body.map(([k, v]) => [k, v.fields ? { type: "object", properties: Object.fromEntries(Object.entries(v.fields).map(([n, t]) => [n, apiType(t)])) } : { ...apiType(v.type), ...(v.choices ? { examples: v.choices } : {}) }])) };
    const ok = o.statuses.filter((s) => s < 400);
    const answer = o.entity && o.source === "seen" ? { "application/json": { schema: o.list ? { description: "The list may sit inside a wrapper with paging details.", type: "array", items: ref(o.entity) } : ref(o.entity) } } : null;
    const responses = Object.fromEntries((ok.length ? ok : ["default"]).map((s) => [String(s), { description: o.source === "seen" ? "As it was seen" : "Not seen", ...(answer ? { content: answer } : {}) }]));
    for (const s of o.statuses.filter((x) => x >= 400)) responses[s] = { description: { 401: "Not signed in", 403: "Not allowed", 404: "Not found", 422: "Not valid" }[s] ?? "Error" };
    (doc.paths[o.path] ??= {})[o.method.toLowerCase()] = {
      operationId: snake(`${o.method}_${o.path}`),
      "x-source": o.source,
      parameters: [...[...o.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } })), ...Object.entries(o.query).map(([name, t]) => ({ name, in: "query", schema: apiType(t) }))],
      ...(body.length ? { requestBody: { content: { "application/json": { schema: bodySchema } } } } : {}),
      responses,
    };
  }
  return doc;
}

// ---------- invented data ----------
const WORDS = ["Amber", "Birch", "Cedar", "Delta", "Ember", "Fjord"];
export function toSeed(model, count = 6) {
  const out = {};
  const live = model.entities.filter((e) => !e.embedded);
  const rowsOf = (e) => (e.links ?? count);
  const idFor = (e, i) => {
    const f = e.fields.find((x) => x.name === e.id);
    if (!f) return i + 1;
    if (f.type === "uuid") { const n = live.indexOf(e) + 1; return `${String(n).padStart(8, "0")}-0000-4000-8000-${String(i + 1).padStart(12, "0")}`; }
    if (/int|digits/.test(f.type)) return i + 1;
    return `${f.name === "username" ? "person" : e.name.replace(/_/g, "-")}-${WORDS[i % 6].toLowerCase()}`;
  };
  const value = (e, f, i) => {
    if (f.name === e.id) return idFor(e, i);
    if (f.nullable && i % 4 === 3) return null;
    if (f.choices) return f.choices[i % f.choices.length];
    if (f.relation) {
      const other = model.entities.find((x) => x.name === f.relation.entity);
      if (!other) return null;
      const make = (n) => (other.embedded ? Object.fromEntries(other.fields.filter((x) => !x.relation).map((x) => [x.name, value(other, x, n)])) : idFor(other, n % count));
      return f.relation.many ? [make(i), ...(i % 2 ? [make(i + 1)] : [])] : make(i);
    }
    const n = f.name.toLowerCase();
    const t = f.type.replace(/^list of /, "");
    const one = () => {
      if (t === "boolean") return i % 3 === 0;
      if (t === "int") return /price|amount|total|cost/.test(n) ? (i + 1) * 1250 : (i + 1) * 3;
      if (t === "float" || t === "decimal") return t === "decimal" ? `${(i + 1) * 12}.50` : (i + 1) * 12.5;
      if (t === "datetime") return new Date(Date.UTC(2030, 0, i + 1, 9)).toISOString();
      if (t === "date") return `2030-01-${String(i + 1).padStart(2, "0")}`;
      if (t === "time") return "09:00";
      if (/epoch/.test(t)) return Date.UTC(2030, 0, i + 1) / (t === "epoch-s" ? 1000 : 1);
      if (t === "email") return `${WORDS[i % 6].toLowerCase()}@example.com`;
      if (t === "image") return `https://picsum.photos/seed/${e.name}${i}/400/300`;
      if (t === "url") return `https://example.com/${e.name}/${i + 1}`;
      if (t === "color") return ["#2563eb", "#16a34a", "#dc2626", "#9333ea", "#ea580c", "#0891b2"][i % 6];
      if (t === "uuid") return idFor({ ...e, fields: [{ name: "id", type: "uuid" }], id: "id" }, i);
      if (t === "html") return `<p>Sample text for ${WORDS[i % 6]}.</p>`;
      if (/body|description|content|text|bio|summary|note/.test(n) || f.longest > 80) return `Sample text about ${WORDS[i % 6].toLowerCase()}. Replace it with your own.`;
      if (e.fields.some((x) => /email|username/i.test(x.name)) && /name/.test(n)) return `${WORDS[i % 6]} Sample`;
      return `${WORDS[i % 6]} ${f.name.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()}`;
    };
    return f.type.startsWith("list of") ? [one()] : one();
  };
  for (const e of live) out[e.name] = Array.from({ length: rowsOf(e) }, (_, i) => Object.fromEntries(e.fields.filter((f) => !f.computed || f.type !== "record").map((f) => [f.name, value(e, f, i)])));
  return out;
}
export { pascal };
