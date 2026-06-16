// ─────────────────────────────────────────────────────────
// examples/vellum-mcp/doctor-sidecar.ts
// Pattern 1: Run this ALONGSIDE the existing Vellum MCP.
// Zero changes needed to vellum's own server code.
// Register both in your MCP host config.
// ─────────────────────────────────────────────────────────

import { runSidecar }           from '@yashmody/mcp-doctor';
import { envVarRule, networkRule, pathRule, npmPackageRule } from '@yashmody/mcp-doctor';

// Run as a standalone MCP doctor sidecar for Vellum
await runSidecar({
  name: 'vellum-doctor',

  // Load the declarative config
  configPath: './doctor.config.json',

  // Plus extra code-level rules specific to Vellum's runtime
  rules: [
    envVarRule({
      name: 'VELLUM_API_KEY',
      severity: 'error',
      hint: 'Get from https://app.vellum.ai/api-keys',
      docUrl: 'https://docs.vellum.ai/authentication',
      secret: true,
    }),

    envVarRule({
      name: 'VELLUM_WORKSPACE_ID',
      severity: 'error',
      hint: 'Found in Vellum dashboard URL: app.vellum.ai/workspaces/<id>',
    }),

    networkRule({
      host: 'api.vellum.ai',
      port: 443,
      severity: 'error',
    }),

    pathRule({
      path: './tmp/vellum-diagrams',
      mode: 'rw',
      autoCreate: true,
      severity: 'warn',
    }),

    npmPackageRule({
      name: 'vellum-ai',
      version: '>=0.9.0',
      severity: 'error',
    }),

    // Custom rule: check that the Vellum workspace is accessible
    {
      id: 'vellum:workspace-access',
      label: 'Vellum workspace API access',
      severity: 'error' as const,
      autoFix: false,
      tags: ['api', 'auth'],

      async check() {
        const key = process.env.VELLUM_API_KEY;
        const wsId = process.env.VELLUM_WORKSPACE_ID;
        if (!key || !wsId) {
          return {
            id: this.id, status: 'skip' as const, severity: this.severity,
            label: this.label, autoFixable: false,
            message: 'Skipped — VELLUM_API_KEY or VELLUM_WORKSPACE_ID not set (check those first)',
          };
        }

        try {
          const res = await fetch(`https://api.vellum.ai/v1/workspaces/${wsId}`, {
            headers: { 'Authorization': `Token ${key}` },
            signal: AbortSignal.timeout(5000),
          });
          if (res.ok) {
            return { id: this.id, status: 'pass' as const, severity: this.severity, label: this.label, found: `HTTP ${res.status}`, autoFixable: false };
          }
          return {
            id: this.id, status: 'fail' as const, severity: this.severity,
            label: this.label, found: `HTTP ${res.status}`,
            message: `Workspace API returned ${res.status} — check your API key and workspace ID`,
            autoFixable: false,
            humanSteps: [
              'Verify VELLUM_API_KEY is valid (not expired)',
              'Verify VELLUM_WORKSPACE_ID matches your workspace',
              `Test: curl -H "Authorization: Token $VELLUM_API_KEY" https://api.vellum.ai/v1/workspaces/${wsId}`,
            ],
          };
        } catch (err: any) {
          return {
            id: this.id, status: 'warn' as const, severity: 'warn',
            label: this.label,
            message: `Could not reach Vellum API: ${err.message}`,
            autoFixable: false,
            humanSteps: ['Check network connectivity to api.vellum.ai'],
          };
        }
      },

      async fix() {
        return {
          id: this.id, result: 'needs_human' as const,
          humanSteps: [
            'Go to https://app.vellum.ai/api-keys',
            'Create or rotate your API key',
            'Update VELLUM_API_KEY in your environment',
          ],
        };
      },
    },
  ],

  doctorOptions: {
    maxRetryDepth: 1,
    autoFixOnConnect: true,
    notifyAgent: true,
    silent: false,
  },
});
