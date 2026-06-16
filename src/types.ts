// ─────────────────────────────────────────────────────────
// mcp-doctor · types.ts
// The complete type contract for rules, results, config, and reports
// ─────────────────────────────────────────────────────────

export type Severity = 'error' | 'warn' | 'info';
export type CheckStatus = 'pass' | 'warn' | 'fail' | 'skip';
export type FixResult = 'fixed' | 'needs_human' | 'skipped' | 'failed';

// ── Single check result ───────────────────────────────────
export interface CheckResult {
  id: string;
  status: CheckStatus;
  severity: Severity;
  label: string;           // human-readable name, e.g. "AVATAR_API_KEY env var"
  found?: string;          // what was actually found
  required?: string;       // what was expected
  message?: string;        // extra detail on failure
  autoFixable: boolean;
  humanSteps?: string[];   // ordered steps for the human when not auto-fixable
}

// ── Single fix result ─────────────────────────────────────
export interface FixAttempt {
  id: string;
  result: FixResult;
  action?: string;         // what was done: "Created directory ./tmp/sessions"
  humanSteps?: string[];   // ordered list of steps the human must take
}

// ── A pluggable rule ──────────────────────────────────────
export interface DoctorRule {
  id: string;
  label: string;
  severity: Severity;
  autoFix: boolean;
  tags?: string[];         // e.g. ['network', 'auth', 'filesystem']

  check(): Promise<CheckResult>;
  fix(): Promise<FixAttempt>;
}

// ── Full health manifest ──────────────────────────────────
export interface HealthManifest {
  mcpName: string;
  mcpVersion: string;
  timestamp: string;
  overallStatus: CheckStatus;
  items: CheckResult[];
}

// ── Report (human + machine) ──────────────────────────────
export interface DoctorReport {
  manifest: HealthManifest;
  fixes: FixAttempt[];
  postFixManifest?: HealthManifest;
  humanActionItems: HumanActionItem[];
  summary: string;         // one-line machine-readable summary for the agent
  markdown: string;        // full markdown for display to user
}

export interface HumanActionItem {
  ruleId: string;
  label: string;
  severity: Severity;
  steps: string[];
  docUrl?: string;
}

// ── doctor.config.json schema ─────────────────────────────
export interface DoctorConfig {
  mcpName: string;
  version?: string;

  requiredEnvVars?: EnvVarSpec[];
  requiredDeps?: DepSpec[];
  requiredPaths?: PathSpec[];
  requiredNetwork?: NetworkSpec[];
  schemaVersion?: SchemaVersionSpec;
  customChecks?: CustomCheckSpec[];
}

export interface EnvVarSpec {
  name: string;
  severity?: Severity;
  default?: string;        // auto-set this value if missing (autoFix)
  hint?: string;           // shown to human e.g. "Get from dashboard > API Keys"
  docUrl?: string;
  secret?: boolean;        // redact value in logs
}

export interface DepSpec {
  type: 'node' | 'python' | 'npm' | 'pip' | 'binary';
  name: string;            // e.g. "ws", "python3", "ffmpeg"
  version?: string;        // semver range e.g. ">=18"
  installCmd?: string;     // auto-run if autoFix; e.g. "npm install ws"
  severity?: Severity;
}

export interface PathSpec {
  path: string;
  mode: 'r' | 'rw' | 'rwx';
  autoCreate?: boolean;    // mkdir -p if missing
  severity?: Severity;
}

export interface NetworkSpec {
  host: string;
  port?: number;
  timeoutMs?: number;
  severity?: Severity;
}

export interface SchemaVersionSpec {
  current: number;
  migrationScript?: string;
  severity?: Severity;
}

export interface CustomCheckSpec {
  id: string;
  description: string;
  checkScript: string;     // path to a .js/.ts file exporting { check, fix }
  severity?: Severity;
  autoFix?: boolean;
}

// ── Runtime healing options ───────────────────────────────
export interface DoctorOptions {
  maxRetryDepth?: number;   // default: 2
  autoFixOnConnect?: boolean; // default: true
  notifyAgent?: boolean;    // send MCP notification on connect, default: true
  silent?: boolean;         // suppress console output, default: false
}
