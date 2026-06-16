// ─────────────────────────────────────────────────────────
// mcp-doctor · rules/index.ts
// Built-in rule factories. Each returns a DoctorRule.
// MCP authors call these to build their rule list,
// or they're auto-generated from doctor.config.json.
// ─────────────────────────────────────────────────────────

import { createRequire } from 'module';
import { access, mkdir, constants } from 'fs/promises';
import { execFile } from 'child_process';
import { promisify } from 'util';
import net from 'net';
import semver from 'semver';
import type { DoctorRule, CheckResult, FixAttempt, Severity } from '../types.js';

const exec = promisify(execFile);

// ── 1. Environment variable ───────────────────────────────
export function envVarRule(opts: {
  name: string;
  severity?: Severity;
  defaultValue?: string;
  hint?: string;
  docUrl?: string;
  secret?: boolean;
}): DoctorRule {
  const { name, severity = 'error', defaultValue, hint, docUrl, secret } = opts;

  return {
    id: `env:${name}`,
    label: `Env var ${name}`,
    severity,
    autoFix: defaultValue !== undefined,
    tags: ['env'],

    async check(): Promise<CheckResult> {
      const val = process.env[name];
      const found = val ? (secret ? '[set]' : val) : undefined;
      if (val) {
        return { id: this.id, status: 'pass', severity, label: this.label, found, autoFixable: false };
      }
      const steps: string[] = [];
      if (defaultValue) {
        steps.push(`Will be auto-set to default value "${defaultValue}"`);
      } else {
        steps.push(`Set the environment variable: export ${name}="<your-value>"`);
        if (hint) steps.push(hint);
        if (docUrl) steps.push(`See: ${docUrl}`);
      }
      return {
        id: this.id, status: severity === 'error' ? 'fail' : 'warn',
        severity, label: this.label,
        message: `${name} is not set`,
        autoFixable: defaultValue !== undefined,
        humanSteps: steps,
      };
    },

    async fix(): Promise<FixAttempt> {
      if (defaultValue !== undefined) {
        process.env[name] = defaultValue;
        return { id: this.id, result: 'fixed', action: `Set ${name}="${defaultValue}" (default)` };
      }
      return {
        id: this.id, result: 'needs_human',
        humanSteps: [
          `Set the environment variable before starting the MCP:`,
          `  export ${name}="<your-value>"`,
          ...(hint ? [hint] : []),
          ...(docUrl ? [`Documentation: ${docUrl}`] : []),
        ],
      };
    },
  };
}

// ── 2. Node.js version ────────────────────────────────────
export function nodeVersionRule(opts: { required: string; severity?: Severity }): DoctorRule {
  const { required, severity = 'error' } = opts;

  return {
    id: 'dep:node',
    label: `Node.js version`,
    severity,
    autoFix: false,
    tags: ['deps', 'runtime'],

    async check(): Promise<CheckResult> {
      const found = process.version; // e.g. "v22.1.0"
      const clean = found.replace(/^v/, '');
      const ok = semver.satisfies(clean, required);
      return {
        id: this.id, status: ok ? 'pass' : 'fail', severity,
        label: this.label, found, required,
        message: ok ? undefined : `Node ${found} does not satisfy ${required}`,
        autoFixable: false,
        humanSteps: ok ? undefined : [
          `Install Node.js ${required}`,
          `Using nvm: nvm install ${required.replace(/[^0-9.]/g, '')} && nvm use ${required.replace(/[^0-9.]/g, '')}`,
          `Or download from: https://nodejs.org`,
        ],
      };
    },

    async fix(): Promise<FixAttempt> {
      return {
        id: this.id, result: 'needs_human',
        humanSteps: [
          `Install Node.js ${required}`,
          `nvm install ${required.replace(/[^0-9.]/g, '')}`,
          `nvm use ${required.replace(/[^0-9.]/g, '')}`,
        ],
      };
    },
  };
}

// ── 3. npm package installed ──────────────────────────────
export function npmPackageRule(opts: {
  name: string;
  version?: string;
  installCmd?: string;
  severity?: Severity;
}): DoctorRule {
  const { name, version, installCmd = `npm install ${name}`, severity = 'error' } = opts;

  return {
    id: `dep:npm:${name}`,
    label: `npm package ${name}`,
    severity,
    autoFix: true,
    tags: ['deps', 'npm'],

    async check(): Promise<CheckResult> {
      try {
        const req = createRequire(import.meta.url);
        const pkgPath = req.resolve(`${name}/package.json`);
        const pkg = req(pkgPath) as { version: string };
        const found = pkg.version;
        const ok = version ? semver.satisfies(found, version) : true;
        return {
          id: this.id, status: ok ? 'pass' : 'warn', severity,
          label: this.label, found, required: version,
          message: ok ? undefined : `${name}@${found} does not satisfy ${version}`,
          autoFixable: true,
        };
      } catch {
        return {
          id: this.id, status: 'fail', severity, label: this.label,
          message: `${name} is not installed`,
          autoFixable: true,
          humanSteps: [`Run: ${installCmd}`],
        };
      }
    },

    async fix(): Promise<FixAttempt> {
      try {
        await exec('npm', ['install', name], { cwd: process.cwd() });
        return { id: this.id, result: 'fixed', action: `Ran: npm install ${name}` };
      } catch (err: any) {
        return {
          id: this.id, result: 'needs_human',
          humanSteps: [`Run manually: ${installCmd}`, err?.message],
        };
      }
    },
  };
}

// ── 4. Binary available on PATH ───────────────────────────
export function binaryRule(opts: {
  name: string;
  versionFlag?: string;    // e.g. "--version"
  version?: string;        // semver range
  installHint?: string;
  severity?: Severity;
}): DoctorRule {
  const { name, versionFlag = '--version', version, installHint, severity = 'warn' } = opts;

  return {
    id: `dep:bin:${name}`,
    label: `Binary ${name}`,
    severity,
    autoFix: false,
    tags: ['deps', 'binary'],

    async check(): Promise<CheckResult> {
      try {
        const { stdout } = await exec(name, [versionFlag]);
        const match = stdout.trim().match(/[\d]+\.[\d]+\.?[\d]*/);
        const found = match ? match[0] : stdout.trim().slice(0, 20);
        const ok = version ? semver.satisfies(found, version) : true;
        return {
          id: this.id, status: ok ? 'pass' : 'warn', severity,
          label: this.label, found, required: version,
          autoFixable: false,
        };
      } catch {
        return {
          id: this.id, status: severity === 'error' ? 'fail' : 'warn', severity,
          label: this.label,
          message: `${name} not found on PATH`,
          autoFixable: false,
          humanSteps: installHint ? [installHint] : [`Install ${name} and ensure it is on your PATH`],
        };
      }
    },

    async fix(): Promise<FixAttempt> {
      return {
        id: this.id, result: 'needs_human',
        humanSteps: installHint
          ? [installHint]
          : [`Install ${name} and add it to your PATH`],
      };
    },
  };
}

// ── 5. Filesystem path with permissions ───────────────────
export function pathRule(opts: {
  path: string;
  mode?: 'r' | 'rw' | 'rwx';
  autoCreate?: boolean;
  severity?: Severity;
}): DoctorRule {
  const { path: p, mode = 'rw', autoCreate = false, severity = 'error' } = opts;
  const flag = mode === 'r' ? constants.R_OK
    : mode === 'rwx' ? constants.R_OK | constants.W_OK | constants.X_OK
    : constants.R_OK | constants.W_OK;

  return {
    id: `path:${p}`,
    label: `Path ${p} (${mode})`,
    severity,
    autoFix: autoCreate,
    tags: ['filesystem'],

    async check(): Promise<CheckResult> {
      try {
        await access(p, flag);
        return { id: this.id, status: 'pass', severity, label: this.label, found: p, autoFixable: false };
      } catch (err: any) {
        const isNotFound = err.code === 'ENOENT';
        const isDenied   = err.code === 'EACCES';
        return {
          id: this.id,
          status: severity === 'error' ? 'fail' : 'warn',
          severity, label: this.label,
          message: isNotFound ? `Path does not exist: ${p}` : `Permission denied: ${p}`,
          autoFixable: isNotFound && autoCreate,
          humanSteps: isNotFound && autoCreate
            ? undefined
            : isDenied
              ? [`Run: chmod ${mode === 'r' ? '644' : '755'} ${p}`]
              : [`Create the directory: mkdir -p ${p}`],
        };
      }
    },

    async fix(): Promise<FixAttempt> {
      if (!autoCreate) {
        return { id: this.id, result: 'needs_human', humanSteps: [`Create path: mkdir -p ${p}`] };
      }
      try {
        await mkdir(p, { recursive: true });
        return { id: this.id, result: 'fixed', action: `Created directory: ${p}` };
      } catch (err: any) {
        return { id: this.id, result: 'failed', action: err.message };
      }
    },
  };
}

// ── 6. Network reachability ───────────────────────────────
export function networkRule(opts: {
  host: string;
  port?: number;
  timeoutMs?: number;
  severity?: Severity;
}): DoctorRule {
  const { host, port = 443, timeoutMs = 5000, severity = 'warn' } = opts;

  return {
    id: `network:${host}:${port}`,
    label: `Network ${host}:${port}`,
    severity,
    autoFix: false,
    tags: ['network'],

    async check(): Promise<CheckResult> {
      return new Promise(resolve => {
        const socket = new net.Socket();
        const onError = (msg: string) => {
          socket.destroy();
          resolve({
            id: this.id,
            status: severity === 'error' ? 'fail' : 'warn',
            severity, label: this.label,
            message: `Cannot reach ${host}:${port} — ${msg}`,
            autoFixable: false,
            humanSteps: [
              `Check your network connection`,
              `Verify firewall rules allow outbound TCP to ${host}:${port}`,
              `Test manually: curl -v https://${host}`,
            ],
          });
        };
        socket.setTimeout(timeoutMs);
        socket.on('error',   () => onError('connection refused or DNS failure'));
        socket.on('timeout', () => onError('timed out'));
        socket.on('connect', () => {
          socket.destroy();
          resolve({ id: this.id, status: 'pass', severity, label: this.label, found: `${host}:${port}`, autoFixable: false });
        });
        socket.connect(port, host);
      });
    },

    async fix(): Promise<FixAttempt> {
      return {
        id: this.id, result: 'needs_human',
        humanSteps: [
          `Ensure outbound TCP access to ${host}:${port}`,
          `Check VPN, proxy, or firewall settings`,
        ],
      };
    },
  };
}

// ── 7. Schema / migration version ────────────────────────
export function schemaVersionRule(opts: {
  id?: string;
  getCurrentVersion: () => Promise<number>;
  requiredVersion: number;
  runMigration?: () => Promise<void>;
  severity?: Severity;
}): DoctorRule {
  const { id = 'schema:version', getCurrentVersion, requiredVersion, runMigration, severity = 'error' } = opts;

  return {
    id,
    label: `Schema version`,
    severity,
    autoFix: runMigration !== undefined,
    tags: ['schema'],

    async check(): Promise<CheckResult> {
      const current = await getCurrentVersion().catch(() => -1);
      const ok = current >= requiredVersion;
      return {
        id: this.id,
        status: ok ? 'pass' : (severity === 'error' ? 'fail' : 'warn'),
        severity, label: this.label,
        found: String(current),
        required: String(requiredVersion),
        message: ok ? undefined : `Schema at v${current}, needs v${requiredVersion}`,
        autoFixable: runMigration !== undefined,
        humanSteps: ok ? undefined : [`Run the migration script to upgrade schema from v${current} to v${requiredVersion}`],
      };
    },

    async fix(): Promise<FixAttempt> {
      if (!runMigration) return { id: this.id, result: 'needs_human', humanSteps: ['Run migration manually'] };
      try {
        await runMigration();
        return { id: this.id, result: 'fixed', action: `Schema migrated to v${requiredVersion}` };
      } catch (err: any) {
        return { id: this.id, result: 'failed', action: err.message };
      }
    },
  };
}
