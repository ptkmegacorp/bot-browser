# Feature request: `browser_grab_context` — grab page text to a file

Status: proposal (not implemented)
Date: 2026-12-17
Origin: user request — *"if I ask an agent to 'grab the text from that web
page', or similar, the functionality is 'grabbing context' … to start this
can specifically live within bot-browser as a tool, and then the agent saves
it to a VM filesystem or something."*

## Summary

Add a bot-browser agent tool that extracts readable text from the bound task
tab and **saves it as a file on the agent's filesystem**, returning only the
file path, stats, and a short excerpt. This turns "grab the text from that
page" from a one-shot context dump into durable, re-readable context the
agent (or a later session) can search and quote without re-grabbing the page.

## Problem

Today the only way to get page text is `page_snapshot`
(`src/agent/tools.ts`), which:

- Returns `readableText` inline in the tool result (`page_text:` block).
- Is truncated at `MAX_OBSERVATION_BODY_CHARS = 32_000`
  (`src/browser/engine.ts:114`) — anything past ~32k chars simply doesn't
  reach the agent.
- Is ephemeral: the text lives only in the model's context for that turn.
  To reference it again, the agent must re-snapshot (and the page may have
  changed, or the tab moved on).
- Burns context window on every re-read, even when the agent only needed a
  paragraph from a long article.

There is also no filesystem access in the agent today: tools are
browser-only (`createBrowserTools` in `src/agent/tools.ts`) and the Pi
session runs in-memory (`SessionManager.inMemory()` in
`src/agent/session.ts`). Saving to disk alone doesn't help unless the agent
can read the file back — see "Companion read-back" below.

## User story

> User: "Grab the text from that web page."
>
> Agent: calls `browser_grab_context` → tool saves
> `…/state/context-grabs/2026-12-17T2210-example-com-article.md` and returns
> "saved 48,213 chars, 612 lines, excerpt: …"
>
> Later, possibly turns later: "What did that page say about pricing?"
> Agent reads/searches the saved file instead of re-grabbing.

## Proposal

### New tool: `browser_grab_context`

Lives in `src/agent/tools.ts` alongside the other `browser_*` tools, backed
by a method on `BrowserController` / the engine's existing text extraction
(the same `bodyText` the engines already produce, via
`document.body?.innerText` on the CDP path — but **without** the 32k
observation truncation when writing the file).

Parameters (MVP):

| Parameter | Type | Notes |
|---|---|---|
| `scope` | `"page" \| "viewport" \| "selection" \| "element"` | Default `"page"`. MVP implements `page` first; others phased (below). |
| `ref` | string | Required when `scope: "element"`; with `generation`, same contract as `browser_click`. |
| `generation` | number | Required with `ref`. |
| `format` | `"markdown" \| "text"` | Default `"markdown"` when the engine can supply it, else plain text. |

### Output

The tool writes one file and returns a compact result — **not** the full
text:

```text
saved: /home/bot/.local/share/bot-browser/state/context-grabs/2026-12-17T2210-example-com-the-article.md
url: https://example.com/the-article
title: The Article
chars: 48213  lines: 612  truncated: false
excerpt:
<first ~2000 chars of the grabbed text>
```

### File contents

Markdown/text body preceded by a provenance header (as a comment block or
front-matter), so anything quoting the file later knows where it came from:

```text
source_url: https://example.com/the-article
source_title: The Article
grabbed_at: 2026-12-17T22:10:04-06:00
generation: 42
scope: page
```

- Sensitive values masked with the existing machinery (`maskFieldValue` in
  `src/browser/safety.ts`, already used by `src/browser/snapshot.ts`).
  Password/token fields must never land in a grab file.
- File-size budget: a hard cap (proposed 2 MiB) — if exceeded, write what
  fits and report `truncated: true` with the byte count, rather than
  failing or silently dropping the tail.
- Permissions: owner-only (0600), matching the existing state-dir posture
  (the debug log deliberately keeps page text *out*; grabs are the opposite
  — explicit, user/agent-requested persistence — but they still belong to
  the same locked-down state area).

### Storage location

Under the existing state dir (`stateDir()` in `src/config.ts`,
`~/.local/share/bot-browser/state/`):

```text
state/context-grabs/<YYYY-MM-DDTHHMM>-<host>-<slug>.md
```

One file per grab; re-grabbing the same page later creates a new file
(we keep history rather than overwriting — generation changes are
meaningful). Optional: a session subdirectory if/when sessions become
persistent.

### Companion read-back (required for this to be useful)

Saving is only half the feature. The agent needs a way back in. Options, in
order of preference:

1. **`browser_read_context(path, offset?, limit?)`** — a small read-only
   bot-browser tool scoped strictly to the `context-grabs/` directory
   (reject `..`, absolute paths outside it). Returns a char/line range so
   the agent can page through a long grab without blowing context.
   Optionally a `query` parameter that returns matching excerpts with
   line numbers instead of a raw range.
2. Or: allow the standard Pi read tool but restrict its cwd to the grabs
   dir for this session. Simpler, but mixes filesystems into the tool
   surface; option 1 keeps the browser-only boundary intact.

Also consider including, in a later grab result, a one-line index of prior
grabs this session (`path — title — chars`) so the agent can find an
earlier grab without being told the filename.

### Interaction with `page_snapshot`

Unchanged. `page_snapshot` stays the tool for *acting* (refs + generation
for click/fill/select). `browser_grab_context` is for *keeping* text:
reading, quoting, comparing, handing to another session. The tool
description should say so explicitly so the model picks grab over snapshot
when the user asks to "grab/save/keep the text", and snapshot when it needs
to act.

## Phasing

- **MVP**: `scope: "page"` full-text grab to file (bypassing the 32k cap,
  with its own size cap), provenance header, masking, excerpt + stats
  return, `browser_read_context` range reads.
- **Phase 2**: `viewport` and `selection` scopes; `element` scope with
  ref+generation; scroll-and-stitch capture for lazy-loaded/long pages so
  "full page" means the whole page, not just what's currently rendered.
- **Phase 3**: link-aware markdown (preserve anchor URLs), per-session grab
  index, search across grabs (`query` over the whole directory).

## Non-goals

- No general-purpose filesystem/write tool for the agent.
- No grabbing from tabs other than the bound task tab; origin scope
  (`src/browser/origin-scope.ts`) still applies.
- No uploading grabs anywhere; they stay in the local VM filesystem.

## Acceptance criteria

1. On a page with >32k chars of text, `browser_grab_context` saves the full
   text (up to the size cap) to a file under `state/context-grabs/`, and the
   returned excerpt + stats fit comfortably in context.
2. The saved file starts with the provenance header (URL, title, timestamp,
   generation, scope) and contains no unmasked sensitive field values.
3. The agent can retrieve a later slice of a grab (e.g. "find 'pricing' in
   it") via `browser_read_context` without calling `page_snapshot` again.
4. Grabbing is read-only w.r.t. the page: no navigation, no clicks, no
   generation bump.
5. Debug logging (`debug.jsonl`) records the grab event (path, chars,
   scope) but not the grabbed text — preserving the current
   metadata-only logging policy.
6. Re-grabbing after navigation produces a second file; neither file is
   silently overwritten.

## Open questions

- Format default: markdown vs plain text when the active engine
  (Anchortree native vs Playwright MCP) only supplies `innerText`?
  Markdown-from-DOM may need engine work — decide per engine.
- Retention: keep grabs forever, cap count/size, or prune on session end?
  (Proposal: keep, they're small and in the state dir; revisit if they pile
  up.)
- Should `browser_read_context` support `query` (grep-like) in MVP, or is
  range-reading enough to start?
- Does the grab file need to survive/share with the session, or is
  per-grab-path returned to the user in chat sufficient provenance?
