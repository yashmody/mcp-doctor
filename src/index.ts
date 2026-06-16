// ─────────────────────────────────────────────────────────
// mcp-doctor · index.ts
// Public API — everything an MCP author needs to import
// ─────────────────────────────────────────────────────────

// Core class (Pattern 2 + 3)
export { DoctorMcpServer } from './DoctorMcpServer.js';
export type { ToolHandler } from './DoctorMcpServer.js';

// Sidecar runner (Pattern 1)
export { runSidecar } from './sidecar.js';

// Rule factories — build your rule list from these
export {
  envVarRule,
  nodeVersionRule,
  npmPackageRule,
  binaryRule,
  pathRule,
  networkRule,
  schemaVersionRule,
} from './rules/index.js';

// Config loader (Pattern 3 — declarative)
export { loadConfigRules, generateStarterConfig } from './engine/config-loader.js';

// Engine primitives (advanced use)
export { runChecks, runFixes, runVerify, healingLoop, isEnvironmentError } from './engine/index.js';

// All types
export type {
  DoctorRule,
  DoctorOptions,
  DoctorReport,
  HealthManifest,
  CheckResult,
  FixAttempt,
  HumanActionItem,
  DoctorConfig,
  Severity,
  CheckStatus,
  FixResult,
  EnvVarSpec,
  DepSpec,
  PathSpec,
  NetworkSpec,
  SchemaVersionSpec,
  CustomCheckSpec,
} from './types.js';
