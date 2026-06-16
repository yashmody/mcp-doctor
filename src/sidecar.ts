// ─────────────────────────────────────────────────────────
// mcp-doctor · sidecar.ts
// Pattern 1: A standalone MCP server that runs ALONGSIDE
// an existing MCP. Zero changes to the watched MCP.
// Register it in your MCP host config next to your MCP.
// ─────────────────────────────────────────────────────────

import { Server }     from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { healingLoop, runChecks, runFixes, runVerify } from './engine/index.js';
import { loadConfigRules } from './engine/config-loader.js';
import type { DoctorRule, DoctorOptions } from './types.js';

// ─────────────────────────────────────────────────────────

export async function runSidecar(opts: {
  name?: string;
  configPath?: string;     // path to a doctor.config.json
  rules?: DoctorRule[];    // or pass rules directly
  doctorOptions?: DoctorOptions;
}): Promise<void> {
  const { name = 'mcp-doctor-sidecar', configPath, rules: extraRules = [], doctorOptions = {} } = opts;

  // Load config-based rules if a config path is given
  let configRules: DoctorRule[] = [];
  let mcpName = name;
  let mcpVersion = '1.0.0';

  if (configPath) {
    const { config, rules } = await loadConfigRules(configPath, process.cwd());
    configRules = rules;
    mcpName = config.mcpName ?? name;
    mcpVersion = config.version ?? '1.0.0';
  }

  const allRules = [...configRules, ...extraRules];
  const finalOpts = {
    maxRetryDepth: 2,
    autoFixOnConnect: true,
    notifyAgent: true,
    silent: false,
    ...doctorOptions,
  };

  const server = new Server(
    { name: mcpName, version: mcpVersion },
    { capabilities: { tools: {} } }
  );

  // ── Expose the four doctor tools ─────────────────────
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'doctor_check',
        description: `[${mcpName}] Run environment health checks`,
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'doctor_fix',
        description: `[${mcpName}] Auto-fix environment issues`,
        inputSchema: {
          type: 'object',
          properties: {
            item_ids: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      {
        name: 'doctor_verify',
        description: `[${mcpName}] Re-verify after fixes`,
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'doctor_report',
        description: `[${mcpName}] Human-readable environment report`,
        inputSchema: { type: 'object', properties: {} },
      },
    ],
  }));

  let lastManifest = await runChecks(allRules, mcpName, mcpVersion);

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name: toolName, arguments: args } = req.params;

    switch (toolName) {
      case 'doctor_check': {
        lastManifest = await runChecks(allRules, mcpName, mcpVersion);
        return { content: [{ type: 'text', text: JSON.stringify(lastManifest, null, 2) }] };
      }
      case 'doctor_fix': {
        const itemIds = (args as any)?.item_ids as string[] | undefined;
        const fixes   = await runFixes(lastManifest, allRules, itemIds);
        lastManifest  = await runVerify(lastManifest, allRules, fixes);
        return { content: [{ type: 'text', text: JSON.stringify({ fixes, manifest: lastManifest }, null, 2) }] };
      }
      case 'doctor_verify': {
        lastManifest = await runChecks(allRules, mcpName, mcpVersion);
        return { content: [{ type: 'text', text: JSON.stringify(lastManifest, null, 2) }] };
      }
      case 'doctor_report': {
        const report = await healingLoop(allRules, mcpName, mcpVersion, finalOpts);
        return { content: [{ type: 'text', text: report.markdown }] };
      }
      default:
        throw new Error(`Unknown tool: ${toolName}`);
    }
  });

  // ── Run connect probe ─────────────────────────────────
  if (finalOpts.autoFixOnConnect) {
    const report = await healingLoop(allRules, mcpName, mcpVersion, finalOpts);
    lastManifest = report.manifest;
    if (!finalOpts.silent) {
      console.error(`[mcp-doctor sidecar] ${report.summary}`);
      if (report.humanActionItems.length > 0) {
        console.error(`\n⚠️  ACTION REQUIRED:\n`);
        report.humanActionItems.forEach((item, i) => {
          console.error(`  ${i + 1}. ${item.label} [${item.severity.toUpperCase()}]`);
          item.steps.forEach(s => console.error(`     → ${s}`));
        });
        console.error('');
      }
    }
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
