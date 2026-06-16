// ─────────────────────────────────────────────────────────
// mcp-doctor · DoctorMcpServer.ts
// The base class any MCP extends to become doctor-enabled.
// Handles: on-connect probe, doctor_* tools, runtime healing.
// ─────────────────────────────────────────────────────────

import { Server, type ServerOptions } from '@modelcontextprotocol/sdk/server/index.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  type Implementation,
  type Tool,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { healingLoop, runChecks, runFixes, runVerify, isEnvironmentError } from './engine/index.js';
import { loadConfigRules } from './engine/config-loader.js';
import type { DoctorRule, DoctorOptions, DoctorReport, HealthManifest } from './types.js';

/**
 * Handler for a tool registered via {@link DoctorMcpServer.registerTool}.
 * Return a full `CallToolResult` (`{ content: [...] }`) or any raw value —
 * raw values are wrapped as JSON text automatically.
 */
export type ToolHandler = (
  args: Record<string, unknown> | undefined,
) => Promise<unknown> | unknown;

// ── Doctor tool descriptors (injected into ListTools) ─────
const DOCTOR_TOOLS: Tool[] = [
  {
    name: 'doctor_check',
    description: 'Run all environment health checks for this MCP. Returns a structured manifest of pass/warn/fail items.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'doctor_fix',
    description: 'Apply auto-remediations for failed checks. Pass item_ids to fix specific items, or omit to fix all fixable items.',
    inputSchema: {
      type: 'object',
      properties: {
        item_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Specific rule IDs to fix. Omit to fix all auto-fixable failures.',
        },
      },
    },
  },
  {
    name: 'doctor_verify',
    description: 'Re-run checks after fixes to confirm the environment is healthy.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'doctor_report',
    description: 'Return a human-readable markdown report of all check results, auto-fixes applied, and action items requiring human intervention.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

const DOCTOR_TOOL_NAMES = new Set(DOCTOR_TOOLS.map(t => t.name));

/** Normalise an author handler's return value into a CallToolResult. */
function toCallToolResult(raw: unknown): CallToolResult {
  if (raw && typeof raw === 'object' && Array.isArray((raw as { content?: unknown }).content)) {
    return raw as CallToolResult;
  }
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
  return { content: [{ type: 'text', text }] };
}

// ─────────────────────────────────────────────────────────

export class DoctorMcpServer extends Server {
  protected readonly mcpName: string;
  protected readonly mcpVersion: string;
  protected readonly doctorOpts: Required<DoctorOptions>;

  private _rules: DoctorRule[] = [];
  private _authorTools: Tool[] = [];
  private _authorHandlers = new Map<string, { handler: ToolHandler; heal: boolean }>();
  private _lastManifest: HealthManifest | null = null;
  private _lastReport: DoctorReport | null = null;
  private _configLoaded = false;

  constructor(
    info: Implementation,
    options?: ServerOptions & { doctor?: DoctorOptions }
  ) {
    super(info, options);
    this.mcpName    = info.name;
    this.mcpVersion = info.version;

    const doctorOpts = options?.doctor ?? {};
    this.doctorOpts = {
      maxRetryDepth:    doctorOpts.maxRetryDepth    ?? 2,
      autoFixOnConnect: doctorOpts.autoFixOnConnect ?? true,
      notifyAgent:      doctorOpts.notifyAgent      ?? true,
      silent:           doctorOpts.silent           ?? false,
    };

    this._injectDoctorTools();
  }

  // ── Public API for MCP authors ─────────────────────────

  /** Register a single rule */
  registerRule(rule: DoctorRule): this {
    this._rules.push(rule);
    return this;
  }

  /** Register multiple rules at once */
  registerRules(rules: DoctorRule[]): this {
    this._rules.push(...rules);
    return this;
  }

  /**
   * Register an MCP tool alongside the built-in doctor_* tools.
   *
   * Use this INSTEAD of calling `setRequestHandler(ListToolsRequestSchema, …)`
   * or `setRequestHandler(CallToolRequestSchema, …)` yourself — those overwrite
   * the doctor handlers and the doctor_* tools silently disappear. registerTool
   * merges your tool into the same handlers the base class owns.
   *
   * By default the handler is wrapped in {@link withHealing} so environment
   * errors trigger an auto-fix and a single retry. Pass `{ heal: false }` to
   * opt out.
   */
  registerTool(tool: Tool, handler: ToolHandler, opts: { heal?: boolean } = {}): this {
    if (DOCTOR_TOOL_NAMES.has(tool.name)) {
      throw new Error(`Tool name "${tool.name}" is reserved by mcp-doctor`);
    }
    this._authorTools.push(tool);
    this._authorHandlers.set(tool.name, { handler, heal: opts.heal ?? true });
    return this;
  }

  /** Load rules from doctor.config.json (Pattern 3) */
  async loadConfig(configPath?: string): Promise<this> {
    const { rules } = await loadConfigRules(configPath, process.cwd());
    this._rules.push(...rules);
    this._configLoaded = true;
    return this;
  }

  /** Call once after registering all rules — runs the on-connect probe */
  async start(): Promise<void> {
    if (this.doctorOpts.autoFixOnConnect) {
      await this._runConnectProbe();
    }
  }

  /** Wrap a tool handler with runtime self-healing */
  withHealing<T>(toolName: string, fn: () => Promise<T>): () => Promise<T> {
    return async () => {
      try {
        return await fn();
      } catch (err) {
        if (!isEnvironmentError(err)) throw err;
        if (!this.doctorOpts.silent) {
          console.error(`[mcp-doctor] Tool "${toolName}" failed with env error, attempting heal…`);
        }
        const manifest = await runChecks(this._rules, this.mcpName, this.mcpVersion);
        const fixes    = await runFixes(manifest, this._rules);
        const verified = await runVerify(manifest, this._rules, fixes);
        this._lastManifest = verified;

        if (verified.overallStatus === 'fail') {
          const failItems = verified.items.filter(i => i.status === 'fail');
          const errMsg = failItems.map(i => `${i.label}: ${i.message}`).join('; ');
          throw new Error(`[mcp-doctor] Environment unhealthy after auto-fix. ${errMsg}`);
        }

        return await fn();  // retry once
      }
    };
  }

  // ── Private: inject doctor_* tools ────────────────────

  private _injectDoctorTools(): void {
    // ── ListTools — doctor tools + author-registered tools ──
    this.setRequestHandler(ListToolsRequestSchema, async () => {
      return { tools: [...DOCTOR_TOOLS, ...this._authorTools] };
    });

    // ── CallTool — handle doctor_ calls, then author tools ──
    this.setRequestHandler(CallToolRequestSchema, async (req): Promise<CallToolResult> => {
      const { name, arguments: args } = req.params;

      switch (name) {
        case 'doctor_check': {
          const manifest = await runChecks(this._rules, this.mcpName, this.mcpVersion);
          this._lastManifest = manifest;
          return { content: [{ type: 'text', text: JSON.stringify(manifest, null, 2) }] };
        }

        case 'doctor_fix': {
          const manifest  = this._lastManifest
            ?? await runChecks(this._rules, this.mcpName, this.mcpVersion);
          const itemIds   = (args as any)?.item_ids as string[] | undefined;
          const fixes     = await runFixes(manifest, this._rules, itemIds);
          const verified  = await runVerify(manifest, this._rules, fixes);
          this._lastManifest = verified;
          return { content: [{ type: 'text', text: JSON.stringify({ fixes, manifest: verified }, null, 2) }] };
        }

        case 'doctor_verify': {
          const manifest = await runChecks(this._rules, this.mcpName, this.mcpVersion);
          this._lastManifest = manifest;
          return { content: [{ type: 'text', text: JSON.stringify(manifest, null, 2) }] };
        }

        case 'doctor_report': {
          const report = await healingLoop(this._rules, this.mcpName, this.mcpVersion, this.doctorOpts);
          this._lastReport = report;
          return { content: [{ type: 'text', text: report.markdown }] };
        }

        default: {
          const entry = this._authorHandlers.get(name);
          if (!entry) throw new Error(`Unknown tool: ${name}`);
          const invoke = () => Promise.resolve(entry.handler(args));
          const run = entry.heal ? this.withHealing(name, invoke) : invoke;
          return toCallToolResult(await run());
        }
      }
    });
  }

  // ── Private: on-connect probe ──────────────────────────

  private async _runConnectProbe(): Promise<void> {
    if (!this.doctorOpts.silent) {
      console.error(`[mcp-doctor] Running on-connect probe for ${this.mcpName}…`);
    }

    const report = await healingLoop(this._rules, this.mcpName, this.mcpVersion, this.doctorOpts);
    this._lastReport  = report;
    this._lastManifest = report.manifest;

    if (!this.doctorOpts.silent) {
      console.error(`[mcp-doctor] ${report.summary}`);

      if (report.humanActionItems.length > 0) {
        console.error(`\n[mcp-doctor] ⚠️  ACTION REQUIRED:\n`);
        report.humanActionItems.forEach((item, i) => {
          console.error(`  ${i + 1}. ${item.label} [${item.severity.toUpperCase()}]`);
          item.steps.forEach(step => console.error(`     → ${step}`));
        });
        console.error('');
      }
    }

    // Notify the agent via MCP notification (if supported by transport)
    if (this.doctorOpts.notifyAgent) {
      try {
        await this.notification({
          method: 'notifications/doctor/health' as any,
          params: {
            summary:     report.summary,
            status:      report.manifest.overallStatus,
            actionItems: report.humanActionItems,
          },
        });
      } catch {
        // Notifications not supported by all transports — fail silently
      }
    }
  }
}
