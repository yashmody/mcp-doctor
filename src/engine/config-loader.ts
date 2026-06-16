// ─────────────────────────────────────────────────────────
// mcp-doctor · engine/config-loader.ts
// Reads doctor.config.json and materialises DoctorRule[]
// This is what makes Pattern 3 (native/declarative) work.
// ─────────────────────────────────────────────────────────

import { readFile } from 'fs/promises';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import type { DoctorConfig, DoctorRule } from '../types.js';
import {
  envVarRule, nodeVersionRule, npmPackageRule,
  binaryRule, pathRule, networkRule, schemaVersionRule
} from '../rules/index.js';

export async function loadConfigRules(
  configPath?: string,
  cwd: string = process.cwd()
): Promise<{ config: DoctorConfig; rules: DoctorRule[] }> {
  const path = configPath ?? resolve(cwd, 'doctor.config.json');

  let raw: string;
  try {
    raw = await readFile(path, 'utf-8');
  } catch {
    throw new Error(`doctor.config.json not found at ${path}. Run: mcp-doctor init`);
  }

  const config: DoctorConfig = JSON.parse(raw);
  const rules: DoctorRule[] = [];

  // ── Env vars ──────────────────────────────────────────
  for (const spec of config.requiredEnvVars ?? []) {
    rules.push(envVarRule({
      name: spec.name,
      severity: spec.severity ?? 'error',
      defaultValue: spec.default,
      hint: spec.hint,
      docUrl: spec.docUrl,
      secret: spec.secret,
    }));
  }

  // ── Dependencies ──────────────────────────────────────
  for (const spec of config.requiredDeps ?? []) {
    switch (spec.type) {
      case 'node':
        rules.push(nodeVersionRule({ required: spec.version ?? '>=18', severity: spec.severity ?? 'error' }));
        break;
      case 'npm':
        rules.push(npmPackageRule({
          name: spec.name,
          version: spec.version,
          installCmd: spec.installCmd,
          severity: spec.severity ?? 'error',
        }));
        break;
      case 'binary':
      case 'python':
        rules.push(binaryRule({
          name: spec.type === 'python' ? (spec.name || 'python3') : spec.name,
          version: spec.version,
          severity: spec.severity ?? 'warn',
        }));
        break;
      case 'pip':
        rules.push(binaryRule({
          name: spec.name,
          installHint: `pip install ${spec.name}`,
          severity: spec.severity ?? 'warn',
        }));
        break;
    }
  }

  // ── Paths ─────────────────────────────────────────────
  for (const spec of config.requiredPaths ?? []) {
    rules.push(pathRule({
      path: resolve(cwd, spec.path),
      mode: spec.mode as 'r' | 'rw' | 'rwx',
      autoCreate: spec.autoCreate,
      severity: spec.severity ?? 'error',
    }));
  }

  // ── Network ───────────────────────────────────────────
  for (const spec of config.requiredNetwork ?? []) {
    rules.push(networkRule({
      host: spec.host,
      port: spec.port ?? 443,
      timeoutMs: spec.timeoutMs ?? 5000,
      severity: spec.severity ?? 'warn',
    }));
  }

  // ── Schema version ────────────────────────────────────
  if (config.schemaVersion) {
    const { current, migrationScript, severity } = config.schemaVersion;
    let runMigration: (() => Promise<void>) | undefined;

    if (migrationScript) {
      const scriptPath = resolve(cwd, migrationScript);
      runMigration = async () => {
        const mod = await import(scriptPath) as { default?: () => Promise<void>; migrate?: () => Promise<void> };
        const fn = mod.default ?? mod.migrate;
        if (typeof fn !== 'function') throw new Error(`Migration script must export a default function`);
        await fn();
      };
    }

    rules.push(schemaVersionRule({
      getCurrentVersion: async () => {
        // Default: read .schema-version file in cwd
        try {
          const ver = await readFile(resolve(cwd, '.schema-version'), 'utf-8');
          return parseInt(ver.trim(), 10);
        } catch { return 0; }
      },
      requiredVersion: current,
      runMigration,
      severity: severity ?? 'error',
    }));
  }

  // ── Custom check scripts ──────────────────────────────
  for (const spec of config.customChecks ?? []) {
    const scriptPath = resolve(cwd, spec.checkScript);
    try {
      const mod = await import(scriptPath) as { rule?: DoctorRule; check?: unknown; fix?: unknown };
      if (mod.rule) {
        rules.push(mod.rule);
      } else {
        // Legacy: script exports { check, fix } functions directly
        rules.push({
          id: spec.id,
          label: spec.description,
          severity: spec.severity ?? 'warn',
          autoFix: spec.autoFix ?? false,
          tags: ['custom'],
          check: mod.check as DoctorRule['check'],
          fix: mod.fix as DoctorRule['fix'],
        });
      }
    } catch (err: any) {
      console.warn(`[mcp-doctor] Could not load custom check ${spec.id}: ${err.message}`);
    }
  }

  return { config, rules };
}

// ── Generate a starter doctor.config.json ─────────────────
export function generateStarterConfig(mcpName: string): DoctorConfig {
  return {
    mcpName,
    version: '1.0.0',
    requiredEnvVars: [
      {
        name: `${mcpName.toUpperCase().replace(/-/g, '_')}_API_KEY`,
        severity: 'error',
        hint: 'Get this from your service dashboard',
      }
    ],
    requiredDeps: [
      { type: 'node', name: 'node', version: '>=18', severity: 'error' }
    ],
    requiredPaths: [
      { path: './tmp', mode: 'rw', autoCreate: true, severity: 'warn' }
    ],
    requiredNetwork: [],
    customChecks: [],
  };
}
