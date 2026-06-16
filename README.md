# mcp-doctor

Self-healing environment diagnostics for MCP servers. Any MCP can adopt it in minutes — it auto-detects broken environments, fixes what it can, and gives humans exact steps for everything else.

---

## What it does

When an MCP server starts (or when a tool call fails), `mcp-doctor` runs a structured health loop:

```
install / error
      ↓
 doctor_check    ← scans env vars, deps, paths, network, schema
      ↓
 doctor_fix      ← auto-fixes what it can (mkdir, npm install, set defaults)
      ↓
 doctor_verify   ← re-checks to confirm fixes worked
      ↓
 doctor_report   ← tells humans exactly what they still need to do
```

The agent orchestrates this loop. Each MCP exposes `doctor_check`, `doctor_fix`, `doctor_verify`, `doctor_report` as standard tools.

---

## Three adoption patterns

### Pattern 1 — Sidecar (zero code changes)

Run `mcp-doctor` as a separate MCP alongside any existing MCP. Register both in your host config:

```json
{
  "mcpServers": {
    "your-mcp": { "command": "node", "args": ["./your-mcp/server.js"] },
    "your-mcp-doctor": {
      "command": "npx",
      "args": ["@yashmody/mcp-doctor", "sidecar", "--config", "./your-mcp/doctor.config.json"]
    }
  }
}
```

No changes to `your-mcp`. The doctor runs alongside it with a `doctor.config.json` you create separately.

---

### Pattern 2 — Base class (recommended for new MCPs)

Extend `DoctorMcpServer` instead of the raw MCP `Server`. You get all four doctor tools automatically, then register your domain rules:

```ts
import { DoctorMcpServer, envVarRule, networkRule, pathRule } from '@yashmody/mcp-doctor';

const server = new DoctorMcpServer(
  { name: 'my-mcp', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

server.registerRules([
  envVarRule({ name: 'MY_API_KEY', severity: 'error', hint: 'Get from dashboard > API Keys' }),
  networkRule({ host: 'api.myservice.com', port: 443 }),
  pathRule({ path: './tmp', mode: 'rw', autoCreate: true }),
]);

await server.start();  // runs on-connect probe automatically
```

Wrap your tool handlers in `withHealing()` for runtime self-healing:

```ts
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const handler = server['withHealing'](req.params.name, async () => {
    // your actual tool logic here
    return await callMyService(req.params.arguments);
  });
  return { content: [{ type: 'text', text: JSON.stringify(await handler()) }] };
});
```

---

### Pattern 3 — Declarative config (best for teams)

Create a `doctor.config.json` — the doctor generates all rules automatically. No per-rule code needed for standard checks:

```json
{
  "mcpName": "my-mcp",
  "version": "1.0.0",

  "requiredEnvVars": [
    { "name": "MY_API_KEY", "severity": "error", "hint": "Get from dashboard > API Keys" },
    { "name": "LOG_LEVEL",  "severity": "warn",  "default": "info" }
  ],

  "requiredDeps": [
    { "type": "node", "name": "node",     "version": ">=18" },
    { "type": "npm",  "name": "my-lib",   "version": ">=2.0", "installCmd": "npm install my-lib" }
  ],

  "requiredPaths": [
    { "path": "./tmp/cache", "mode": "rw", "autoCreate": true },
    { "path": "./certs/tls.pem", "mode": "r" }
  ],

  "requiredNetwork": [
    { "host": "api.myservice.com", "port": 443 }
  ],

  "schemaVersion": {
    "current": 3,
    "migrationScript": "./scripts/migrate.js"
  },

  "customChecks": [
    {
      "id": "my:custom-check",
      "description": "Verify service-specific condition",
      "checkScript": "./checks/my-check.js",
      "severity": "warn",
      "autoFix": false
    }
  ]
}
```

Then in your server:

```ts
const server = new DoctorMcpServer({ name: 'my-mcp', version: '1.0.0' }, opts);
await server.loadConfig();  // reads ./doctor.config.json
await server.start();
```

---

## CLI

```bash
# Initialise a doctor.config.json
npx @yashmody/mcp-doctor init --name my-mcp

# Run checks and print results
npx @yashmody/mcp-doctor check

# Auto-fix what's possible, print human steps for the rest
npx @yashmody/mcp-doctor fix

# Full markdown report
npx @yashmody/mcp-doctor report

# Run as a standalone sidecar MCP server (Pattern 1)
npx @yashmody/mcp-doctor sidecar --config ./doctor.config.json
```

---

## Built-in rule factories

| Factory | What it checks | Auto-fix? |
|---|---|---|
| `envVarRule({ name })` | Env var present | Yes, if `default` provided |
| `nodeVersionRule({ required })` | Node.js semver range | No (needs nvm) |
| `npmPackageRule({ name, version })` | npm package installed | Yes — `npm install` |
| `binaryRule({ name })` | Binary on PATH | No |
| `pathRule({ path, mode })` | Path exists + permissions | Yes, if `autoCreate: true` |
| `networkRule({ host, port })` | TCP reachability | No (infra issue) |
| `schemaVersionRule({ requiredVersion })` | Schema migration version | Yes, if `runMigration` provided |

---

## Writing a custom rule

```ts
import type { DoctorRule } from '@yashmody/mcp-doctor';

const myRule: DoctorRule = {
  id: 'my:cert-expiry',
  label: 'TLS cert expiry',
  severity: 'warn',
  autoFix: false,
  tags: ['security', 'tls'],

  async check() {
    const expiry = await getCertExpiry('./certs/tls.pem');
    const daysLeft = Math.floor((expiry - Date.now()) / 86400000);

    if (daysLeft > 30) {
      return { id: this.id, status: 'pass', severity: this.severity, label: this.label,
               found: `${daysLeft} days remaining`, autoFixable: false };
    }
    return {
      id: this.id, status: 'warn', severity: this.severity, label: this.label,
      found: `${daysLeft} days`, required: '>30 days',
      message: `Certificate expires in ${daysLeft} days`,
      autoFixable: false,
      humanSteps: [
        `Renew the TLS certificate at ./certs/tls.pem`,
        `Current expiry: ${new Date(expiry).toISOString()}`,
      ],
    };
  },

  async fix() {
    return { id: this.id, result: 'needs_human', humanSteps: ['Renew the TLS certificate manually'] };
  },
};

server.registerRule(myRule);
```

---

## How the agent uses doctor tools

Add this to your MCP's tool descriptions or your system prompt:

```
When using this MCP:
1. On first connection, call doctor_check to confirm environment health.
2. If any tool returns an error, call doctor_check immediately.
3. Call doctor_fix to resolve auto-fixable issues.
4. Call doctor_verify to confirm fixes, then retry the original tool.
5. If doctor_verify still shows failures, call doctor_report and
   surface the markdown output to the user as exact action steps.
```

---

## Project structure

```
mcp-doctor/
├── src/
│   ├── index.ts              ← public API barrel
│   ├── types.ts              ← all TypeScript types
│   ├── DoctorMcpServer.ts    ← base class (Pattern 2+3)
│   ├── sidecar.ts            ← standalone runner (Pattern 1)
│   ├── engine/
│   │   ├── index.ts          ← check/fix/verify/healingLoop engine
│   │   └── config-loader.ts  ← doctor.config.json → DoctorRule[]
│   ├── rules/
│   │   └── index.ts          ← built-in rule factories
│   └── cli/
│       └── index.ts          ← mcp-doctor CLI
├── examples/
│   ├── avatar-mcp/           ← Pattern 2+3 example
│   │   ├── server.ts
│   │   └── doctor.config.json
│   ├── vellum-mcp/           ← Pattern 1 sidecar example
│   │   └── doctor-sidecar.ts
│   └── mcp-host-config.json  ← Claude Desktop / Claude Code config examples
├── package.json
└── tsconfig.json
```

---

## License

MIT
