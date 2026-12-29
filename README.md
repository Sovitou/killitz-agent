# Killitz Agent

**Give your coding agent a link to a web app. Get back what it is made of.**

An [Agent Skill](https://skills.sh) for Claude Code, Codex, Cursor, OpenCode and other compatible agents, from [Killitz](https://killitz.com).
It studies a web app in a hidden Chrome and writes a package your agent can build from: screens, forms, API, data model, a
Postgres schema, types, flows, pictures and build steps.

The tool does the walking without any AI, so your agent spends tokens only on what is still unknown afterwards.

## Install

```bash
npx skills add https://github.com/Sovitou/killitz-agent --skill killitz-agent
```

You need Node.js 20 or later and Chrome, Edge, Brave or Chromium. There is no account, no API key and nothing else to install.

## Use

Say it to your agent in your own words:

```text
/killitz-agent https://app.example.com study this app and build me something like it, with my own brand
/killitz-agent https://app.example.com I have an account. What does its data model look like?
/killitz-agent check http://localhost:3000 against what we scanned
```

Or run it yourself:

```bash
node scripts/agent.mjs signin https://app.example.com    # once, in a normal Chrome window. Only when the app needs it
node scripts/agent.mjs scan https://app.example.com      # everything, without anyone clicking
node scripts/agent.mjs open https://app.example.com/new  # look closer: look, click, type, get, close
node scripts/agent.mjs verify http://localhost:3000 .killitz/app.example.com-app
```

## What you get

```text
.killitz/<site>-app/
  SKILL.md                 What was found, and which file answers what. The folder is a skill you can reuse
  BUILD.md                 The order to build in
  references/records.md    Records, fields and relations, and what each one rests on
  references/api.md        Operations: seen, stopped on the way out, or only in the app's code
  references/screens.md    Every screen, what opens on it, its forms and their rules
  references/flows.md      What leads where, and what each step asks of the server
  references/gaps.md       What is still unknown
  schema/                  schema.sql, openapi.json, types.ts, seed.json, model.json
  design/                  Exact colors, type, spacing and motion, from the Killitz engine
  screens/                 Pictures
```

## What it can't do

- Server code, access rules, jobs and data that no page shows never reach a browser, so they are not in the package. The schema
  is a design that fits the evidence, not the app's own database.
- It doesn't get around robot checks, paywalls or permissions. It stops and says so.
- Some sites forbid automated visits or copying in their terms. Check that for the site you study.

## Safe by design

- **It only reads.** Requests that could write are stopped inside Chrome, and what they would have sent is recorded. The one thing it
  can't see is an app that changes something when a page is merely opened.
- **Your sign-in stays yours.** You type the password into a normal Chrome window. The profile is in `~/.killitz` on your computer.
- **The guide and the schema hold kinds, not values.** `screens/`, `design/` and `raw/` can show private things, so git ignores them.

## In a container

```bash
cd skills/killitz-agent
docker build -t killitz-agent .
docker run --rm -v "$PWD/.killitz:/work/.killitz" -v killitz-home:/home/node/.killitz killitz-agent scan https://app.example.com
```

## License

[MIT](LICENSE). Third-party notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The names, logos, pictures and texts of
the apps you study belong to their makers: use your own before you publish.
