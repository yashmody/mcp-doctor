# mcp-doctor — Claude Code Context

## Project
npm package `@yashmody/mcp-doctor` — self-healing environment diagnostics for any MCP server.
GitHub: https://github.com/yashmody/mcp-doctor
npm: https://www.npmjs.com/package/@yashmody/mcp-doctor

## What it does
Exposes four MCP tools (`doctor_check`, `doctor_fix`, `doctor_verify`, `doctor_report`) that run
a structured healing loop: check → fix → verify. Fires automatically on MCP connect via
`on-connect probe`. Runtime errors in tool handlers auto-trigger a heal+retry via `withHealing()`.

## Three adoption patterns
- **Pattern 1 — Sidecar**: Zero code changes. Run as separate MCP alongside existing one via `runSidecar()` or `npx mcp-doctor sidecar --config doctor.config.json`
- **Pattern 2 — Base class**: Extend `DoctorMcpServer` instead of MCP `Server`. Call `registerRules([...])`, then `await server.start()`
- **Pattern 3 — Declarative**: Drop `doctor.config.json` in project root. Call `await server.loadConfig()`. No per-rule code needed for env/dep/path/network checks.

## File structure
```
src/
  types.ts                — all interfaces: DoctorRule, CheckResult, FixAttempt,
                            HealthManifest, DoctorReport, DoctorConfig, DoctorOptions
  index.ts                — barrel export (public API)
  DoctorMcpServer.ts      — base class: injects doctor_* tools, on-connect probe, withHealing()
  sidecar.ts              — runSidecar(): standalone MCP server (Pattern 1)
  engine/
    index.ts              — pure logic: runChecks(), runFixes(), runVerify(), healingLoop(), isEnvironmentError()
    config-loader.ts      — loadConfigRules(): reads doctor.config.json → DoctorRule[]
                            generateStarterConfig(): scaffolds doctor.config.json
  rules/
    index.ts              — built-in factories: envVarRule, nodeVersionRule, npmPackageRule,
                            binaryRule, pathRule, networkRule, schemaVersionRule
  cli/
    index.ts              — CLI: init | check | fix | report | sidecar
examples/
  avatar-mcp/
    server.ts             — Pattern 2+3: extends DoctorMcpServer + loadConfig() + custom rules
    doctor.config.json    — declarative config for avatar-mcp
  vellum-mcp/
    doctor-sidecar.ts     — Pattern 1: runSidecar() with inline rules
  mcp-host-config.json    — Claude Desktop / Claude Code config examples for all 3 patterns
```

## Key types (src/types.ts)

```ts
type Severity    = 'error' | 'warn' | 'info'
type CheckStatus = 'pass' | 'warn' | 'fail' | 'skip'
type FixResult   = 'fixed' | 'needs_human' | 'skipped' | 'failed'

interface DoctorRule {
  id: string; label: string; severity: Severity; autoFix: boolean; tags?: string[]
  check(): Promise<CheckResult>
  fix(): Promise<FixAttempt>
}

interface CheckResult {
  id: string; status: CheckStatus; severity: Severity; label: string
  found?: string; required?: string; message?: string
  autoFixable: boolean; humanSteps?: string[]
}

interface FixAttempt {
  id: string; result: FixResult; action?: string; humanSteps?: string[]
}

interface HealthManifest {
  mcpName: string; mcpVersion: string; timestamp: string
  overallStatus: CheckStatus; items: CheckResult[]
}

interface DoctorReport {
  manifest: HealthManifest; fixes: FixAttempt[]; postFixManifest?: HealthManifest
  humanActionItems: HumanActionItem[]; summary: string; markdown: string
}

interface DoctorOptions {
  maxRetryDepth?: number        // default: 2
  autoFixOnConnect?: boolean    // default: true
  notifyAgent?: boolean         // default: true
  silent?: boolean              // default: false
}
```

## DoctorMcpServer public API (src/DoctorMcpServer.ts)

```ts
class DoctorMcpServer extends Server {
  constructor(info: Implementation, options?: ServerOptions & { doctor?: DoctorOptions })
  registerRule(rule: DoctorRule): this
  registerRules(rules: DoctorRule[]): this
  registerTool(tool: Tool, handler: ToolHandler, opts?: { heal?: boolean }): this
  async loadConfig(configPath?: string): Promise<this>   // reads doctor.config.json
  async start(): Promise<void>                           // fires on-connect probe
  withHealing<T>(toolName: string, fn: () => Promise<T>): () => Promise<T>
}
```

`_injectDoctorTools()` is called in constructor — registers a single ListTools/CallTool pair
that serves doctor_check / doctor_fix / doctor_verify / doctor_report AND merges in any tools
added via `registerTool()`. Authors must use `registerTool()` (not `setRequestHandler()`, which
would overwrite these handlers). Each `registerTool` handler auto-wraps in `withHealing()` by
default (opt out with `{ heal: false }`) and may return a raw value or a full CallToolResult.

`_runConnectProbe()` is called by `start()` — runs healingLoop, logs to stderr, optionally
sends `notifications/doctor/health` MCP notification to the agent.

## Engine primitives (src/engine/index.ts)

```ts
runChecks(rules, mcpName, mcpVersion): Promise<HealthManifest>
runFixes(manifest, rules, itemIds?): Promise<FixAttempt[]>   // only fixes autoFix:true items
runVerify(prevManifest, rules, fixes): Promise<HealthManifest>
healingLoop(rules, mcpName, mcpVersion, opts?): Promise<DoctorReport>
isEnvironmentError(err): boolean   // ENOENT, EACCES, ENOTFOUND, MODULE_NOT_FOUND, ECONNREFUSED
```

`healingLoop` = runChecks → while(failing && depth < maxRetryDepth) { runFixes → runVerify }
then builds DoctorReport with .summary (one-line) and .markdown (full human-readable).

## Built-in rule factories (src/rules/index.ts)

```ts
envVarRule({ name, severity?, defaultValue?, hint?, docUrl?, secret? })
  // autoFix: true only if defaultValue provided (sets process.env[name])

nodeVersionRule({ required, severity? })
  // autoFix: false — can't swap Node runtime programmatically

npmPackageRule({ name, version?, installCmd?, severity? })
  // autoFix: true — runs npm install <name>

binaryRule({ name, versionFlag?, version?, installHint?, severity? })
  // autoFix: false

pathRule({ path, mode?, autoCreate?, severity? })
  // autoFix: true only if autoCreate:true — runs mkdir -p

networkRule({ host, port?, timeoutMs?, severity? })
  // autoFix: false — TCP socket probe, infrastructure issue

schemaVersionRule({ id?, getCurrentVersion, requiredVersion, runMigration?, severity? })
  // autoFix: true only if runMigration provided
```

## Config loader (src/engine/config-loader.ts)

`loadConfigRules(configPath?, cwd?)` reads `doctor.config.json`, creates DoctorRule[] from:
- `requiredEnvVars[]` → envVarRule
- `requiredDeps[]`    → nodeVersionRule | npmPackageRule | binaryRule (by .type field)
- `requiredPaths[]`   → pathRule
- `requiredNetwork[]` → networkRule
- `schemaVersion`     → schemaVersionRule (reads `.schema-version` file by default)
- `customChecks[]`    → dynamic import of .checkScript, expects `export const rule: DoctorRule`

`generateStarterConfig(mcpName)` → starter DoctorConfig object for `mcp-doctor init`.

## CLI (src/cli/index.ts)

```
mcp-doctor init [--name <name>]         writes doctor.config.json
mcp-doctor check [--config <path>]      runChecks → colourised terminal output, exit 1 if errors
mcp-doctor fix [--config <path>]        healingLoop → shows fixes applied + human action items
mcp-doctor report [--config <path>]     healingLoop → markdown or --format json
mcp-doctor sidecar [--config <path>]    runSidecar() → stdio MCP server
```

## Sidecar (src/sidecar.ts)

`runSidecar({ name?, configPath?, rules?, doctorOptions? })`:
1. Optionally loads doctor.config.json via `loadConfigRules`
2. Merges with any inline `rules` array
3. Creates plain `Server` (not DoctorMcpServer) — exposes 4 doctor tools
4. Runs connect probe if `autoFixOnConnect: true`
5. Connects to `StdioServerTransport`

## Known issues / TODO
- `notifications/doctor/health` notification is cast with `as any` — MCP SDK doesn't type
  custom notification methods. Could define a typed extension.
- No test suite yet. Engine functions (runChecks, runFixes, runVerify) are pure and easily
  unit-testable; the `test` script still points at jest, which isn't installed.

### Resolved
- Tool merging — authors call `registerTool()` and the base class merges author tools with the
  doctor tools in one ListTools/CallTool pair (no more clobbering); reserved doctor_* names rejected.
- `withHealing()` is now public; `registerTool()` auto-wraps handlers in it by default.
- `chalk` removed — the CLI uses raw ANSI escape codes.

## Build
```bash
npm install
npm run build    # tsc → dist/
```
Build output: `dist/` mirrors `src/` with .js + .d.ts + .map for each file.
Package type is `"module"` (ESM). All imports use `.js` extensions.

## Publish
```bash
npm publish --access public   # scoped package requires --access public
```

## Git state
3 commits on `main`:
1. `e1b105c` feat: initial release of mcp-doctor v1.0.0
2. `b62ccca` fix: resolve TypeScript build errors
3. `f4f30f7` chore: scope package to @yashmody/mcp-doctor

Remote: https://github.com/yashmody/mcp-doctor.git
