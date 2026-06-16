#!/usr/bin/env node
// ─────────────────────────────────────────────────────────
// mcp-doctor · cli/index.ts
// CLI: mcp-doctor init | check | fix | report | sidecar
// ─────────────────────────────────────────────────────────

import { writeFile, access } from 'fs/promises';
import { resolve } from 'path';
import { loadConfigRules, generateStarterConfig } from '../engine/config-loader.js';
import { healingLoop, runChecks, runFixes } from '../engine/index.js';
import { runSidecar } from '../sidecar.js';

const [,, cmd, ...argv] = process.argv;
const cwd = process.cwd();

// ── Tiny arg parser ───────────────────────────────────────
function flag(name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 ? argv[i + 1] : undefined;
}
function hasFlag(name: string): boolean {
  return argv.includes(`--${name}`);
}

// ── Helpers ───────────────────────────────────────────────
function green(s: string)  { return `\x1b[32m${s}\x1b[0m`; }
function yellow(s: string) { return `\x1b[33m${s}\x1b[0m`; }
function red(s: string)    { return `\x1b[31m${s}\x1b[0m`; }
function bold(s: string)   { return `\x1b[1m${s}\x1b[0m`; }
function dim(s: string)    { return `\x1b[2m${s}\x1b[0m`; }

function statusIcon(s: string) {
  return { pass: green('✓'), warn: yellow('⚠'), fail: red('✗'), skip: dim('–') }[s] ?? '?';
}

// ── Commands ──────────────────────────────────────────────

async function cmdInit() {
  const mcpName = flag('name') ?? 'my-mcp';
  const outPath = resolve(cwd, 'doctor.config.json');

  try {
    await access(outPath);
    console.log(yellow(`doctor.config.json already exists at ${outPath}`));
    console.log(`Edit it directly, or delete it and re-run: mcp-doctor init --name ${mcpName}`);
    return;
  } catch { /* doesn't exist, create it */ }

  const config = generateStarterConfig(mcpName);
  await writeFile(outPath, JSON.stringify(config, null, 2) + '\n');
  console.log(green(`✓ Created doctor.config.json`));
  console.log(dim(`\nNext steps:`));
  console.log(`  1. Edit doctor.config.json to match your MCP's requirements`);
  console.log(`  2. Run ${bold('mcp-doctor check')} to see current health`);
  console.log(`  3. In your MCP server, add:\n`);
  console.log(`     import { DoctorMcpServer } from '@yashmody/mcp-doctor';`);
  console.log(`     export const server = new DoctorMcpServer(...);`);
  console.log(`     await server.loadConfig();`);
  console.log(`     await server.start();\n`);
}

async function cmdCheck() {
  const configPath = flag('config');
  console.log(dim(`Loading config…`));
  const { config, rules } = await loadConfigRules(configPath);
  const manifest = await runChecks(rules, config.mcpName, config.version ?? '1.0.0');

  console.log(`\n${bold(`mcp-doctor · ${config.mcpName}`)}\n`);
  manifest.items.forEach(item => {
    const icon = statusIcon(item.status);
    const sev  = item.severity === 'error' ? red(`[${item.severity}]`) : yellow(`[${item.severity}]`);
    const line = `  ${icon}  ${item.label}`;
    const detail = item.found ? ` ${dim(`(found: ${item.found})`)}` : '';
    console.log(`${line}${detail}${item.status !== 'pass' ? ' ' + sev : ''}`);
    if (item.message && item.status !== 'pass') {
      console.log(`      ${dim(item.message)}`);
    }
  });

  const total  = manifest.items.length;
  const passed = manifest.items.filter(i => i.status === 'pass').length;
  const failed = manifest.items.filter(i => i.status === 'fail').length;
  const warned = manifest.items.filter(i => i.status === 'warn').length;

  console.log(`\n  ${passed}/${total} passed` +
    (failed > 0 ? `  ${red(`${failed} error(s)`)}` : '') +
    (warned > 0 ? `  ${yellow(`${warned} warning(s)`)}` : '') +
    '\n'
  );

  process.exit(failed > 0 ? 1 : 0);
}

async function cmdFix() {
  const configPath = flag('config');
  const autoOnly   = !hasFlag('dry-run');

  console.log(dim(`Running healing loop…\n`));
  const { config, rules } = await loadConfigRules(configPath);
  const report = await healingLoop(rules, config.mcpName, config.version ?? '1.0.0', {
    maxRetryDepth: 2,
    autoFixOnConnect: true,
    silent: true,
  });

  console.log(`${bold(`mcp-doctor fix · ${config.mcpName}`)}\n`);

  if (report.fixes.length === 0) {
    console.log(`  ${dim('No auto-fixes were applicable.')}`);
  } else {
    console.log(`  Auto-fixes applied:\n`);
    report.fixes.forEach(f => {
      const icon = f.result === 'fixed' ? green('🔧') : yellow('⚠');
      console.log(`  ${icon}  ${f.id} — ${f.action ?? f.result}`);
    });
  }

  if (report.humanActionItems.length > 0) {
    console.log(`\n${bold(yellow('  Action required from you:'))}\n`);
    report.humanActionItems.forEach((item, i) => {
      const sev = item.severity === 'error' ? red(`[${item.severity.toUpperCase()}]`) : yellow(`[${item.severity.toUpperCase()}]`);
      console.log(`  ${i + 1}. ${bold(item.label)} ${sev}`);
      item.steps.forEach(step => console.log(`     → ${step}`));
      if (item.docUrl) console.log(`     📖 ${dim(item.docUrl)}`);
      console.log('');
    });
  } else {
    console.log(`\n  ${green('✓')} ${report.summary}\n`);
  }

  const stillFailing = report.manifest.items.filter(i => i.status === 'fail').length;
  process.exit(stillFailing > 0 ? 1 : 0);
}

async function cmdReport() {
  const configPath = flag('config');
  const fmt = flag('format') ?? 'markdown';

  const { config, rules } = await loadConfigRules(configPath);
  const report = await healingLoop(rules, config.mcpName, config.version ?? '1.0.0', { silent: true });

  if (fmt === 'json') {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(report.markdown);
  }
}

async function cmdSidecar() {
  const configPath = flag('config') ?? resolve(cwd, 'doctor.config.json');
  console.error(`[mcp-doctor] Starting sidecar mode from ${configPath}`);
  await runSidecar({ configPath });
}

// ── Help ──────────────────────────────────────────────────
function printHelp() {
  console.log(`
${bold('mcp-doctor')} — self-healing environment diagnostics for MCP servers

${bold('Usage:')}
  mcp-doctor init [--name <mcp-name>]       Create a starter doctor.config.json
  mcp-doctor check [--config <path>]        Run all checks and print results
  mcp-doctor fix   [--config <path>]        Auto-fix issues + print human steps
  mcp-doctor report [--config <path>]       Full markdown report
            [--format json]                 Machine-readable JSON output
  mcp-doctor sidecar [--config <path>]      Run as a standalone MCP sidecar server

${bold('Examples:')}
  mcp-doctor init --name avatar-mcp
  mcp-doctor check
  mcp-doctor fix
  mcp-doctor sidecar --config ./doctor.config.json
`);
}

// ── Router ────────────────────────────────────────────────
const commands: Record<string, () => Promise<void>> = {
  init:    cmdInit,
  check:   cmdCheck,
  fix:     cmdFix,
  report:  cmdReport,
  sidecar: cmdSidecar,
};

if (!cmd || cmd === 'help' || cmd === '--help') {
  printHelp();
} else if (commands[cmd]) {
  commands[cmd]().catch(err => {
    console.error(red(`\nError: ${err.message}\n`));
    process.exit(1);
  });
} else {
  console.error(red(`Unknown command: ${cmd}`));
  printHelp();
  process.exit(1);
}
