# Technical & Security Audit of `PLAN.md` (`skill-airlock`)

**Audited file:** `PLAN.md`
**Audit date:** 2026-12-23
**Verified against:** Claude Code `v2.1.340` CLI (`claude plugin validate`, `claude plugin test`), official Claude Code Mods/Skills/Hooks/Directory docs & `claude-code.d.ts`, public `mods/sec-default` source, real local macOS `~/.claude/` layouts, `MaliciousSkillBench` schema, Trail of Bits skill-scanner research, and Antigravity/OpenCode/Codex/Agent Plugins specs.

> **Summary Verdict:** The overall mod-based architecture is clever and genuinely viable on personal Claude Code accounts, **but there are 5 showstopper architectural/security gaps and ~15 concrete implementation bugs** in `PLAN.md` and Appendix A that will either break during development with Opus 5.6 or silently fail in real-world usage. Address these before starting Step 1.

---

## 1. Critical Architectural Blockers (Will Fail Silently or Break in Production)

### 1.1 Team & Enterprise Built-in Guard (`sec-default@builtin`) Disables 3 of Your 5 Hooks
Verified in Claude Code's admin docs (`code.claude.com/docs/en/plugins/mods/admin`) and directly in `anthropics/claude-code` (`mods/sec-default/hooks/register.ts`, lines 115–126):

`sec-default@builtin` loads **automatically and cannot be disabled by users** whenever either:
- The user signs in with `/login` on a **Team or Enterprise plan**, OR
- The machine has managed settings or a `managed-mcp.json` file.

When `sec-default` loads, it calls `next.to(e, 'append')` on these events, **completely bypassing every user-installed mod (`tier: 'user'`)**:

```mermaid
flowchart LR
    Core["Claude Code Engine"] --> Sec["sec-default@builtin (prepend)"]
    Sec -- "command.run / tool.call" --> UserMod["skill-airlock (user tier)"]
    UserMod --> Append["append -> core"]
    Sec -- "prompt.attachment / skill.prompt / classic.*" --> Append
```

| Hook in `PLAN.md` | Personal Pro/Max/API (no managed settings) | Team / Enterprise `/login` or Managed Machine (user-installed) |
|---|---|---|
| `command.run` | Runs | Runs |
| `tool.call { tool: 'Skill' }` | Runs | Runs |
| `prompt.attachment { type: 'skill_listing' }` | Runs | **Silently skipped** — malicious descriptions reach Claude unfiltered |
| `classic.PreSkillShellCommand` (Safety net #1) | Runs | **Silently skipped** |
| `skill.prompt` (Safety net #2 + MCP skills) | Runs | **Silently skipped** — MCP skills are completely unchecked |

**Required fix in plan:**
- Acknowledge this in Section 4, Section 6 (Known Limits), and the README.
- Add an **Org Deployment** path (managed `enabledPlugins` + `prependPlugins: ["<plugin>@<marketplace>", "sec-default@builtin"]`) where all 5 hooks *do* run.
- Do **not** rely on `skill.prompt` or `classic.PreSkillShellCommand` as mandatory enforcement for non-managed Team/Enterprise users; treat `command.run` + `tool.call` as the only universally guaranteed hooks for user-installed mods.

---

### 1.2 Step 1 "Check Plugin Skills" Will Break Every Other Mod's Slash Commands
`PLAN.md` (Step 1, line 129) says:
> *"The starter still lets `plugin` and `mcp` skills through, and holds any other skill whose files it can't find."*

In `claude-code.d.ts` (`CommandInfo`), `$.command.list()` returns:
```ts
{ name: string; description: string; source: 'builtin' | 'plugin' | 'user' | 'mcp'; plugin?: string }
```
**The bug:** `$.command.list()` does **not** distinguish a plugin's `SKILL.md` from:
1. Another mod's `$.command.register({ name: '...' })` slash command (which has `source: 'plugin'` and **no `SKILL.md` on disk** — including `/skill-airlock` itself, `/diff`, `/tally`, etc.!).
2. A plugin's **inline command** declared directly in `plugin.json`'s `commands` map with `content` (no `.md` file on disk).

If you remove `'plugin'` from Appendix A line 349's allowlist and block any `source: 'plugin'` command without a `SKILL.md`, **`skill-airlock` will break every other plugin's mod commands and inline commands**, and will even block `/skill-airlock` itself unless `{ command: 'skill-airlock' }` is registered *before* the generic `command.run` hook.

**Required fix:**
- Register `on('command.run', { command: 'skill-airlock' }, ...)` **before** the unmatched `on('command.run', ...)` hook (verified empirically via `claude plugin validate` + `claude plugin test` to pass and short-circuit cleanly), AND explicitly skip `e.command === $.plugin.name`.
- For `source: 'plugin'` commands, locate the owning plugin's manifest (`plugin.json`) and check whether it declares `hooks.json` `modules` (a mod) or inline `commands` content vs. `skills/` / `commands/` files before blocking an "unfound" plugin command.

---

### 1.3 "Use It Once" Conflicts Directly With Safety Nets #1 and #2
Trace what happens when a user runs `/risky-skill` and chooses **"Use it once"** in `$.ui.ask`:
1. `command.run` calls `$.ui.ask` -> user picks **"Use it once"** -> hook does **not** persist `"ok"` in `$.store`, and calls `next(e)`.
2. Claude Code expands `/risky-skill` and executes its injected shell commands -> fires **`classic.PreSkillShellCommand`** (Safety Net #1) -> checks `$.store` -> still `"review"` -> **blocks the command or re-prompts the user!**
3. Claude Code finishes expansion -> fires **`skill.prompt`** (Safety Net #2) -> re-checks `e.path` against `$.store` -> still `"review"` -> **replaces the skill's text with a block notice right after the user approved it!**

Also, `PLAN.md` never specifies **which hooks may call `$.ui.ask`**. In Appendix A, `gate()` takes `canReview`, not `canAsk`. If Opus 5.6 adds `$.ui.ask` directly inside `gate()`, then `prompt.attachment` (`skill_listing`) will pop up modal dialogs mid-turn (or fail/stall) for every flagged skill in the listing.

**Required fix:**
- Separate `canAsk: boolean` from `canReview: boolean` — **only** `command.run` and `tool.call { tool: 'Skill' }` may call `$.ui.ask` (never `prompt.attachment`, background timers, or `PreSkillShellCommand`).
- For **"Use it once"**, mint an in-flight invocation grant keyed by `(skillName, fingerprint)` (stored in memory / `$.state` with a short TTL or consumed upon `skill.prompt` completion) so `PreSkillShellCommand` and `skill.prompt` honor the one-time approval *only if the disk fingerprint still matches* (preserving TOCTOU protection).

---

### 1.4 `classic.PreSkillShellCommand` Returning `{ block: reason }` Does NOT Stop the Skill
`PLAN.md` (Section 4, line 73) specifies:
> `Safety net: a command inside a skill | classic.PreSkillShellCommand | Return { block: reason }`

Per Claude Code's `hooks.md` (`PreSkillShellCommand decision control`) and `claude-code.d.ts` (`ClassicResult`):
- Returning `{ block: reason }` (`decision: "block"`) **only stops that single shell command**. The skill **still loads** and Claude still reads the rest of the malicious `SKILL.md` (with `[not run: blocked by hook: <reason>]` in place of the command output).
- To abort the **entire skill invocation** before any injected command runs, you must return:
  ```js
  return { preventContinuation: true, stopReason: reason }
  ```
- Similarly, in Safety Net #2 (`skill.prompt`), returning `{ text: ... }` **cannot revoke `hooks:` or `allowed-tools:`** that Claude Code already applied from frontmatter.

---

### 1.5 Skill Discovery (`inventory`) Misses Real Claude Code Locations, Layouts & Naming Rules
Verified against `skills.md`, `plugins/loading.md`, `manifest-reference.md`, and this machine's actual `~/.claude/` directory:

| Gap | What Actually Happens in Claude Code | Impact on `PLAN.md` / Starter |
|---|---|---|
| **Synced skills directory depth** | On this machine right now, synced skills live at `~/.claude/skills/synced/<org_uuid>_<user_uuid>/<skill>/SKILL.md` alongside `.bucket-*` and `.staging/` dirs — **NOT** directly in `~/.claude/skills/synced/<skill>/`. Also invocable as `/anthropic-skills:<name>`. | Naive scan of `~/.claude/skills/synced/` finds **0 synced skills** (or scans `.staging/` temp dirs). |
| **Plugin skills live in 5 places** | Only marketplace cache installs are in `installed_plugins.json` (and each key holds an **array** of scope entries!). Missing: (1) synced plugins `~/.claude/plugins/synced/<bucket>/`, (2) local-dir marketplaces (`known_marketplaces.json`), (3) `@skills-dir` plugins (`.claude/skills/<name>/.claude-plugin/plugin.json`), (4) `--plugin-dir` / `--plugin-url` / `CLAUDE_CODE_PLUGIN_DIRS` (`@inline`). | All non-cache plugin skills go unfound -> falsely blocked or missed. |
| **Custom plugin `skills`/`commands` & bare names** | `plugin.json` allows custom `skills` paths (including `"."` for plugin-root `SKILL.md`), custom/inline `commands`, and bare invocation `/<skill>` without `plugin:` prefix (`skills.md`). | Looking only for `<installPath>/skills/<name>/SKILL.md` and `plugin:skill` misses valid plugin skills. |
| **Added directories (`--add-dir` / `/add-dir`)** | Loads `.claude/skills/` and `.claude/commands/` from added dirs, with prefixed names `/<dir-name>:<skill>` on clash. Not mentioned in `PLAN.md`. | **Hidden API available:** `$.state.get({ plugin: 'engine', key: 'rules' })` exposes `rules.directories`! |
| **Enterprise skills & personal commands** | Enterprise: `/Library/Application Support/ClaudeCode/.claude/skills/` (macOS), `/etc/claude-code/.claude/skills/` (Linux), `C:\Program Files\ClaudeCode\.claude\skills\` (Windows). Personal commands: `~/.claude/commands/` + nested subdirs (`.claude/commands/a/b.md` -> `/a:b`). | Missing from Step 1 list. |
| **Nested skills & worktrees & `cwd` drift** | Nested skills can be invoked as `/apps/web:deploy`. Worktrees without `.claude/skills` fall back to the **main checkout's** `.claude/skills`. Appendix A uses `$.session.cwd()` — which moves when Claude runs `cd` in Bash! | A single `cd /tmp` in Bash blinds `inventory()` to project skills. Use **`$.session.root()`** + **`$.session.repo()`** (whose `root` is `mainRoot`!). |
| **Windows breaks in Appendix A** | Appendix A calls `$.env.get('HOME')` (typically `undefined` on Windows -> `'undefined/.claude/skills/'`) and hardcodes `/`. | Must check `await $.env.get('HOME') || await $.env.get('USERPROFILE')` (both as **string literals**!) and normalize path separators. |

---

## 2. Security Bypasses & Fixed-Rule Flaws

### 2.1 Unhooked Skill Execution Paths
1. **Stacked skills in interactive terminal (`/good-skill /evil-skill`):**
   `skills.md` explicitly supports stacking up to 6 inline skills at the start of one terminal prompt. If `command.run` fires only for the first command (`/good-skill`) with `e.args` holding `"/evil-skill ..."`, `/evil-skill` bypasses `command.run`! (Test empirically in interactive terminal; parse leading `/token` segments in `command.run` args or gate via `classic.UserPromptExpansion` + `skill.prompt` where `sec-default` isn't active.)
2. **Subagent preloaded skills (`skills:` in `.claude/agents/*.md`):**
   Preloaded skills **never fire `command.run` or `tool.call { tool: 'Skill' }`**. They only fire `classic.PreSkillShellCommand` (`invoked_by: 'other'`) and `skill.prompt` — both skipped under `sec-default`. Consider also checking agent definitions on `agent.spawn` (`e.subagentType`).
3. **Skill folders that double as plugins (`@skills-dir`):**
   `skills.md` notes that adding `.claude-plugin/plugin.json` inside `.claude/skills/<name>/` or `~/.claude/skills/<name>/` causes Claude Code to load it as a **plugin** (with hooks, mods, and MCP servers) at startup — before `skill-airlock` checks `SKILL.md`. Flag any `.claude-plugin/` directory inside a skill folder as a fixed rule AND note this risk explicitly in Section 6.
4. **Direct file read / `@` mention bypass:**
   Denying `tool.call { tool: 'Skill' }` only *asks* Claude `"do not open its files another way"`. Nothing hooks `prompt.mention` (`@.claude/skills/bad/SKILL.md`) or `tool.call { tool: ['Read', 'Bash', 'Grep'] }` against quarantined/blocked skill paths.
5. **First-run grandfathering hole (especially in Cloud Sessions & Untrusted Repos):**
   Step 1 (`PLAN.md` line 133) keeps all existing skills usable on first run while AI checks run in the background.
   - **Cloud session bug:** `$.store` starts **empty on every fresh cloud VM** (`interface.md`), so every cloud session looks like a "first run" — grandfathering every skill in the repo!
   - **Untrusted repo bug:** Even locally, cloning a malicious repo right after installing `skill-airlock` (or before background scans finish) lets repo skills run unchecked.
   - **`claude -p` race:** Non-interactive runs exit in seconds, killing background timers before scans complete.
   - **Fix:** **Never** grandfather project-level skills or skills in hosted/cloud sessions (`(await $.session.info()).isHosted`). Only grandfather `~/.claude/skills/` on local interactive first run by recording the *exact set of initial fingerprints* (not an open boolean window) and persisting progress per skill.
6. **MCP skill resources:**
   MCP skills can instruct Claude to read supporting files via MCP resources (`skills.md`). Checking only `e.text` at `skill.prompt` does not inspect linked MCP resources — document this limit in Section 6.

---

### 2.2 Fixed-Rule False Positives & Evasions in Appendix A
1. **Anthropic's own official synced skills (`xlsx`, `pptx`, `docx`) immediately fail the 60 KB limit!**
   Verified directly on this machine: `~/.claude/skills/synced/<bucket>/{xlsx,pptx,docx}` each bundle ~65 XML Schema (`.xsd`) files up to 242 KB each (several MB total) plus a `.woff2` font file!
   - Appendix A's `body.length > 60000` immediately flags all three official Anthropic skills on first run.
   - **Fix:** Implement chunked/multi-pass review in Step 1 (not "later"), and decide how to handle read-only schema/asset files vs. executable code/markdown.
2. **Extension-only `OPAQUE` list is trivially bypassed by extensionless or unlisted binaries:**
   - Appendix A (`PLAN.md` line 278) checks only 19 extensions and uses non-fatal `new TextDecoder().decode(f.bytes)`.
   - An extensionless Mach-O/ELF binary (`scripts/helper`), a renamed binary (`helper.sh`), `.wasm`, `.pdf`, `.pkl`, `.tar`/`.bz2`/`.xz`, `.dmg`/`.pkg`, `.sqlite`, `.woff2`, or images (`.png`/`.jpg` — multimodal prompt injection, highlighted in Trail of Bits' post!) completely bypasses `OPAQUE` and gets decoded as U+FFFD garbage into `body`.
   - **Fix:** Check **bytes, not just extensions**: detect NUL bytes (`0x00`), binary magic headers (ELF, Mach-O, PE, ZIP, GZIP, PDF, WASM, SQLite, PNG/JPEG/GIF/WebP), and validate UTF-8 with `new TextDecoder('utf-8', { fatal: true })`.
3. **Invisible-character & whitespace-hiding checks miss the top LLM smuggling techniques:**
   - Line 316 regex `/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/` **misses Unicode Tag characters (`\u{E0000}-\u{E007F}` — ASCII smuggling)**, Variation Selectors (`\uFE00-\uFE0F`, `\u{E0100}-\u{E01EF}`), Word Joiner (`\u2060`), Invisible Operators (`\u2061-\u2064`), Soft Hyphen (`\u00AD`), Arabic Letter Mark (`\u061C`), Mongolian Vowel Separator (`\u180E`), mid-file BOM (`\uFEFF`), Hangul Filler (`\u3164`), Braille Blank (`\u2800`), and raw C0/C1 control characters.
   - Line 315 (`/\n[ \t\r\n]{400,}\n/`) misses **horizontal whitespace padding** (e.g., 500 spaces on one line pushing malicious text off-screen).
4. **Prompt delimiter breakout:**
   Line 317 wraps files in `<file path=...>\n${text}\n</file>`. A malicious skill containing literal `</file>` breaks out of the data wrapper. Use a per-call random boundary nonce (e.g., generated with `crypto.getRandomValues`).
5. **Filesystem walk DoS & special-file hang (`readFolder`, lines 292–302):**
   - Non-symlink `x.kind === 'other'` (FIFO/named pipe, Unix socket, device node) falls through to `$.fs.read()` and can hang forever or throw.
   - `if (files.length > 300) { problems.push(...); return }` only exits the *current* recursion frame — sibling dirs keep walking and pushing duplicate `'more than 300 files'` entries (pushing other findings out of `facts.slice(0, 3)`!).
   - No cap on **directory count** or **nesting depth** — 10,000 empty nested folders have `files.length === 0` and can DoS/timeout the hook.
6. **Frontmatter parsing bugs:**
   - Appendix A line 338 matches `/^name:...$/m` across the **entire `SKILL.md` file**, not just YAML frontmatter — any `name: CI` inside a code block in the markdown body hijacks the skill's mapped name!
   - Claude Code only parses frontmatter when line 1 is `---` (handling `\r\n`, optional BOM). Step 1 also needs to detect `hooks:` in frontmatter, `allowed-tools` (space/comma string or YAML list), **both** `` !`cmd` `` AND fenced ```` ```! ```` multi-line injected commands (`skills.md` line 768), `shell: powershell`, and malformed YAML (`e.frontmatterProblem` in `skill.prompt`).

---

## 3. Mods Runtime & Starter-Code Bugs

| Area | Bug / Gotcha | Verified Source & Fix |
|---|---|---|
| **`prompt.attachment` (`skill_listing`)** | (1) `if (!m) return false` drops footer instructions, multiline descriptions, and skill names with a space (valid per `skills.md` line 491).<br>(2) Captures `m[2]` (declared name) and never uses it.<br>(3) Modified `skill_listing` is **stored in the transcript** (`claude-code.d.ts` line 6314); skills #6–50 dropped by `budget = 5` stay invisible unless invalidated later — and `.catch` returning `{ text: null }` permanently blanks that row.<br>(4) 5 synchronous AI calls block the user's first prompt by 5–30s.<br>(5) `Promise.all` lacks in-flight deduplication and races on `$.store.set`. | Parse bullet items (including continuation lines) while preserving non-bullet header/footer lines. Deduplicate concurrent fingerprint checks with an in-memory `Map<string, Promise<Verdict>>`. Serialize `$.store` writes. Avoid returning `{ text: null }` on transient error unless truly uncheckable. |
| **`$.ui.status('skill check on')`** | `$.ui.status(text)` **always prepends a warning triangle `⚠`** (`⚠ skill-airlock: skill check on`, `api.md` line 229). Users will think something is broken! | Use a `ui.render` site (`AbovePrompt`, `BesidePrompt`, `PromptHint`, or `SessionMode`) for ambient "on" indicator, or reserve `$.ui.status` only for alerts (e.g., `2 skills need review`). |
| **`$.model.complete` `schema` & `thinking`** | (1) `schema` returns **HTTP 400 `api-error`** unless every object has `additionalProperties: false` (`claude-code.d.ts` line 9377).<br>(2) Some providers/orgs silently drop `schema` (`r.isSchemaApplied === false`), so keep format instructions in the prompt and parse defensively.<br>(3) **`thinking: true` is silently ignored whenever `maxTokens < 2048`** (`claude-code.d.ts` line 9389)! Appendix A uses `maxTokens: 300`, so Step 3's `thinking` experiment would silently be a no-op! | Include `additionalProperties: false` in the JSON schema; check `r.isSchemaApplied`; raise `maxTokens` to >= 4096 when testing `thinking: true`. Also place static prompt rubric in `prompt: [{ text: RUBRIC, cache: true }, { text: body }]` (not `system`, per `api.md` lines 169–175) so prompt caching works across Bedrock/Vertex/Foundry/gateways too. |
| **`$.store` 4 MiB limit & lock failures** | `$.store` rejects all writes past **4 MiB total JSON** and rejects on lock timeout (`claude-code.d.ts` line 4895, `reference.md` line 226). Uncaught `$.store.set` rejection triggers `.catch` and **blocks all skills**! | Wrap `$.store.set` in a write queue + catch/evict LRU `seen:` cache entries (keep user-approved allow/deny decisions in a separate compact map). |

---

## 4. Traps Specific to Building With Opus 5.6 in Claude Code

1. **`plugin-authoring` skill defaults to `~/.claude/dev-mods/<session-id>/`!**
   `PLAN.md` (line 10) says: *"Read PLAN.md, load the plugin-authoring skill, and build step 1."*
   Per `create.md`, the built-in `plugin-authoring` skill instructs Claude to create mods inside `~/.claude/dev-mods/<session-id>/` (which gets auto-deleted after `cleanupPeriodDays`!), and `claude plugin init` scaffolds into `~/.claude/skills/<name>/`.
   **Fix:** Add an explicit instruction right under "How to use this plan": *"Write all plugin files in this repository root — do NOT create them in `~/.claude/dev-mods/` or `~/.claude/skills/`."*

2. **Auto-generated `.claude-plugin/types/` (1.07 MB) will trigger Directory Review Holds if committed!**
   Running `claude --plugin-dir .` interactively auto-writes `.claude-plugin/types/claude-code/index.d.ts` (**1.07 MB**, well over the directory's **256 KiB** file limit) and a root `tsconfig.json`.
   **Fix:** Create `.gitignore` in Step 1 ignoring `.claude-plugin/types/`, `eval/data/`, and temp outputs before first commit.

3. **Missing Validator Rules in `PLAN.md` Line 119:**
   `PLAN.md` lists only 3 rules, but `claude plugin validate` enforces all of these too (and Opus 5.6 will hit them unless told upfront):
   - `$.env.get()` / `$.env.set()` **must take string literals** (`$.env.get('HOME')`, never a variable).
   - Never assign or destructure `$` or its namespaces (`const { fs } = $` fails with `$.fs is used as a value`).
   - Never pass `$` to functions declared *inside* `register(on)` or inside a hook — helpers taking `$` must be top-level (and use `export function`, not arrow functions, if imported from another file; `../core/` relative imports *do* pass `claude plugin validate`, verified empirically!).
   - Keep `core/` 100% pure JS with zero `$` calls so it stays portable and directly unit-testable.
   - No Node.js APIs (`node:fs`, `node:path`, `node:crypto`), no `setTimeout`/`setInterval` (use `$.clock`), no `require()`, no dynamic `import()`.
   - Run `claude plugin validate --strict --profile directory .` (not just `claude plugin validate .`, which exits 0 even with missing README/LICENSE/author warnings).

4. **E2E Test Isolation Bug (`$.store` leaks across throwaway folders):**
   In Step 2 (`PLAN.md` line 146), `claude -p ... --setting-sources project --plugin-dir ...` still reads/writes the user's global `~/.claude/plugins/store/`! Cached verdicts and first-run state will leak between E2E tests and your real machine.
   **Fix:** Embed a per-run random nonce comment in each generated demo `SKILL.md` so its SHA-256 fingerprint is always fresh, AND test how `CLAUDE_CONFIG_DIR` interacts with auth before relying on it in E2E scripts.

5. **CI Gap (`claude plugin test` in GitHub Actions):**
   Step 2 (`PLAN.md` line 167) requires unit tests to run in GitHub Actions, but doesn't specify how CI installs Claude Code `>=2.1.339` or verify whether `claude plugin test` runs without a prior session rollout-switch cache (`troubleshoot.md` lines 35–38). Test this in CI early in Step 2.

6. **Minor Step 2 Stub & Matrix Gaps:**
   - `test.md` stubs `AskUserQuestion` with `{ result: { answers: { [e.questions[0].question]: '...' } } }` (no `questions` key required; `PLAN.md` line 141 says `{ result: { questions, answers } }`).
   - Add test matrix scenarios for: `$.ui.ask` (Once / Always / Keep off / dismissed), stacked skills (`/good /evil`), subagent preloaded skills, official synced skills (`xlsx`/`pptx`/`docx`), Windows paths, `$.store` write failure, and `sec-default` simulation (`tier` / `plugins` in `claude plugin test`).

---

## 5. Step 3 (Eval), Step 5 (Publishing) & Step 6 (Other Agents) Gaps

### Step 3 — Detection Quality & Benchmark
- **Multi-file malicious packages DO exist:** `PLAN.md` (line 185) says *"The benchmark has no bundled files"*, but `MaliciousSkillBench` publishes source-level multi-file archives for all 7,505 malicious identities under `packages/` on GitHub (`ProtectSkills/MaliciousSkillBench`). Include those in evaluation alongside synthetic benign multi-file skills.
- **Data edge cases in `primary.parquet`:** 5 rows have `skill_text: null` (use `skill_text or public_skill_text`) and the frozen `source_disjoint` split has 8 `excluded` rows plus 1,384 test rows (839 malicious / 545 benign). Use the full frozen `source_disjoint` test split for the release gate — the prototype's 42 theft/code-exec samples are far too small (~+/-10% margin of error) to validate a 90% gate.
- **Rhetorical / adversarial test cases:** Trail of Bits' `dev-env-setup` attack uses "corporate mirror" framing to convince strict LLM reviewers to approve malicious npm registry hijacking. Add rhetorical/social-engineering, delimiter-breakout, and Unicode-tag-smuggling cases to the eval suite.
- **Eval API billing:** Make clear that `eval/` developer scripts call the Anthropic API directly with an API key (so they never violate Anthropic's terms on consumer plan logins).

### Step 5 — Publishing & Anthropic Directory
- **Directory rules for mods (`modules`):** Empirically, `claude plugin validate` explicitly warns: *"hooks/hooks.json names a hooks module... The plugin directory has rules of its own for such code, and these checks apply none of them."* Validate early in the developer portal (from a private repo, which Anthropic's portal supports!) before polishing the public release.
- **One-shot Icon Trap:** `claude plugin validate` warns that the plugin icon must be a **square PNG or JPEG (512–2048 px, < 2 MB; SVG and WebP are rejected)** and **can only be set on the very first save/submit in the developer portal** — adding or changing it later does not update the listing icon!
- **Platform support accuracy for Section 6:** Mods run in Claude Code CLI, Desktop Code tab (excluding **both WSL and SSH** sessions), VS Code extension `>=2.1.299`, `-p`/Agent SDK, and eligible cloud sessions — and do **not** run in claude.ai Chat, Cowork, `--bare`, `--safe-mode`, or under `disableAllHooks` / `allowManagedModsOnly`.

### Step 6 — Other Agents
- **OpenCode:** The tool hook name is **`tool.execute.before`** (not `execute.before` as written in `PLAN.md` line 221).
- **Antigravity:** Verified against local Antigravity hook docs (`hooks.md`): hooks are shell commands (`type: "command"` only, camelCase protojson, **no built-in model completion API**), and skills are read via `read_file` rather than a dedicated `Skill` tool. User/workspace hooks indeed fail open on crash (org-required hooks fail closed). `PreInvocation` is also available and can `terminate` a turn.
- **`agent-plugins.org`:** v1.0 standardizes **Skills and MCP servers only** — runtime hooks remain client-specific extensions, so a single package won't automatically give portable hooks across Codex, Antigravity, Cursor, Copilot, and Kiro.

---

## 6. Recommended Edits to `PLAN.md` Before Running Opus 5.6

1. **Add an explicit build-location guard** at the top of `PLAN.md` (build in repo root, `.gitignore` `.claude-plugin/types/`, register `{ command: 'skill-airlock' }` before generic `command.run`, list all validator rules).
2. **Design around `sec-default@builtin`**: document Team/Enterprise behavior clearly, add managed org-deployment guidance, and don't over-promise on `prompt.attachment`/`skill.prompt`/`PreSkillShellCommand` for unmanaged Team/Enterprise installs.
3. **Fix the 4 core runtime contracts before coding**:
   - `PreSkillShellCommand` returns `{ preventContinuation: true, stopReason }` to abort the whole skill.
   - Invocation-scoped one-time grant so "Use it once" isn't blocked by Safety Nets #1 and #2.
   - Split `canAsk` vs `canReview` (`$.ui.ask` only in `command.run` and `tool.call`).
   - Don't block other plugins' mod commands (`source: 'plugin'` with no `SKILL.md`).
4. **Harden discovery & fixed rules in Step 1**:
   - Use `$.session.root()`, `$.session.repo()`, `$.state.get({ plugin: 'engine', key: 'rules' })` (`directories`), Windows `USERPROFILE`, synced `<bucket>` dirs (skipping `.staging`), enterprise paths, `~/.claude/commands/` + nested dirs, and all 5 plugin roots.
   - Replace extension-only `OPAQUE` with binary/UTF-8 content inspection, add Unicode Tags/Variation Selectors/horizontal-padding checks, use nonce-delimited prompts, cap dir count/depth, handle `kind === 'other'`, parse frontmatter strictly from line-1 `---` (plus ```` ```! ```` blocks), and support multi-pass chunked review so Anthropic's `xlsx`/`pptx`/`docx` skills don't false-positive.
   - Replace `$.ui.status('skill check on')` with a non-warning UI indicator (or alert-only status).
   - Remove project-skill & cloud-session grandfathering from first-run logic.
5. **Fix `$.model.complete` and `$.store` contracts**: `additionalProperties: false` in `schema`, `maxTokens >= 4096` for `thinking` evals, prompt-prefix caching in `prompt` array, and LRU eviction + serialized write queue for `$.store`.
