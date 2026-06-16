// ─────────────────────────────────────────────────────────
// examples/avatar-mcp/server.ts
// Pattern 2 + 3 combined:
//   • Extends DoctorMcpServer (inherits all doctor_* tools)
//   • Loads doctor.config.json for declarative env/dep rules
//   • Registers Avatar-specific code rules manually
//   • Wraps its own tools in withHealing()
// ─────────────────────────────────────────────────────────

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  DoctorMcpServer,
  envVarRule,
  networkRule,
  schemaVersionRule,
  pathRule,
} from '@yashmody/mcp-doctor';

// ── Build the server ──────────────────────────────────────

const server = new DoctorMcpServer(
  { name: 'avatar-mcp', version: '2.1.0' },
  {
    capabilities: { tools: {} },
    doctor: {
      maxRetryDepth:    2,
      autoFixOnConnect: true,
      notifyAgent:      true,
      silent:           false,
    },
  }
);

// ── Pattern 3: load doctor.config.json ───────────────────
// This auto-generates rules for everything declared in the config file
await server.loadConfig('./doctor.config.json');

// ── Pattern 2: register code-level rules ─────────────────
// Things too dynamic or complex to express in config JSON

server.registerRules([
  // Biometric cert must be present and readable
  pathRule({
    path: './certs/avatar-biometric.pem',
    mode: 'r',
    autoCreate: false,
    severity: 'error',
  }),

  // PQC keys directory must exist and be writable
  pathRule({
    path: './keys/pqc',
    mode: 'rw',
    autoCreate: true,
    severity: 'error',
  }),

  // AWS Lambda endpoint reachable
  networkRule({
    host: `lambda.${process.env.AWS_REGION ?? 'us-east-1'}.amazonaws.com`,
    port: 443,
    severity: 'error',
  }),

  // Schema must be at version 3+
  schemaVersionRule({
    id: 'schema:avatar-sessions',
    getCurrentVersion: async () => {
      // In real code: query your DB for current migration version
      return parseInt(process.env.SCHEMA_VERSION ?? '0', 10);
    },
    requiredVersion: 3,
    runMigration: async () => {
      console.error('[avatar-mcp] Running schema migration to v3…');
      // In real code: run your actual migration
    },
    severity: 'error',
  }),

  // Custom: facehash salt must be set and long enough
  {
    id: 'avatar:facehash-salt',
    label: 'Avatar facehash salt',
    severity: 'error',
    autoFix: false,
    tags: ['auth', 'security'],

    async check() {
      const salt = process.env.AVATAR_FACEHASH_SALT;
      if (!salt) {
        return {
          id: this.id, status: 'fail' as const, severity: this.severity,
          label: this.label, autoFixable: false,
          message: 'AVATAR_FACEHASH_SALT is not set',
          humanSteps: [
            'Generate a 64-char random salt: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"',
            'Set it: export AVATAR_FACEHASH_SALT="<generated-value>"',
            'Add to your .env or secrets manager',
          ],
        };
      }
      if (salt.length < 32) {
        return {
          id: this.id, status: 'warn' as const, severity: 'warn',
          label: this.label, found: `${salt.length} chars`, required: '≥32 chars',
          autoFixable: false,
          message: 'AVATAR_FACEHASH_SALT is too short (minimum 32 chars)',
          humanSteps: ['Regenerate with at least 32 characters'],
        };
      }
      return { id: this.id, status: 'pass' as const, severity: this.severity, label: this.label, found: '[set]', autoFixable: false };
    },

    async fix() {
      return {
        id: this.id, result: 'needs_human' as const,
        humanSteps: [
          'Generate: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"',
          'Export: export AVATAR_FACEHASH_SALT="<value>"',
        ],
      };
    },
  },
]);

// ── Register Avatar's actual tools ────────────────────────
// Wrapped in withHealing() so runtime env errors auto-heal

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'avatar_auth_init',
      description: 'Initialise a biometric authentication session',
      inputSchema: {
        type: 'object',
        properties: { user_id: { type: 'string' } },
        required: ['user_id'],
      },
    },
    {
      name: 'avatar_verify',
      description: 'Verify a biometric facehash against the stored DID',
      inputSchema: {
        type: 'object',
        properties: {
          session_id: { type: 'string' },
          facehash:   { type: 'string' },
        },
        required: ['session_id', 'facehash'],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;

  // withHealing wraps each handler: on env error → auto-fix → retry
  const handlers: Record<string, () => Promise<unknown>> = {
    avatar_auth_init: server['withHealing']('avatar_auth_init', async () => {
      // Real implementation would call Lambda auth-init
      return {
        session_id: `sess_${Date.now()}`,
        ws_endpoint: process.env.WEBSOCKET_ENDPOINT,
        did: `did:avtr:${(args as any).user_id}`,
      };
    }),

    avatar_verify: server['withHealing']('avatar_verify', async () => {
      // Real implementation would verify facehash against stored template
      return { verified: true, confidence: 0.97, timestamp: new Date().toISOString() };
    }),
  };

  const handler = handlers[name];
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  const result = await handler();
  return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
});

// ── Boot ──────────────────────────────────────────────────
await server.start();   // runs on-connect probe: check → fix → notify
const transport = new StdioServerTransport();
await server.connect(transport);
