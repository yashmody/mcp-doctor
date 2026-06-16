// ─────────────────────────────────────────────────────────
// mcp-doctor · engine/index.ts
// Pure check/fix/verify logic. No MCP SDK dependency.
// Can be used standalone in tests or sidecar mode.
// ─────────────────────────────────────────────────────────

import type {
  DoctorRule, HealthManifest, FixAttempt, DoctorReport,
  HumanActionItem, CheckStatus, DoctorOptions
} from '../types.js';

const DEFAULT_OPTIONS: Required<DoctorOptions> = {
  maxRetryDepth: 2,
  autoFixOnConnect: true,
  notifyAgent: true,
  silent: false,
};

// ── Run all checks ────────────────────────────────────────
export async function runChecks(
  rules: DoctorRule[],
  mcpName: string,
  mcpVersion: string
): Promise<HealthManifest> {
  const items = await Promise.all(rules.map(r => r.check().catch(err => ({
    id: r.id,
    status: 'fail' as const,
    severity: r.severity,
    label: r.label,
    message: `Check threw: ${err?.message ?? String(err)}`,
    autoFixable: false,
  }))));

  return {
    mcpName,
    mcpVersion,
    timestamp: new Date().toISOString(),
    overallStatus: deriveStatus(items.map(i => i.status)),
    items,
  };
}

// ── Attempt fixes for failed/warned items ─────────────────
export async function runFixes(
  manifest: HealthManifest,
  rules: DoctorRule[],
  itemIds?: string[]   // if provided, only fix these ids
): Promise<FixAttempt[]> {
  const toFix = manifest.items.filter(item => {
    if (item.status === 'pass') return false;
    if (itemIds && !itemIds.includes(item.id)) return false;
    const rule = rules.find(r => r.id === item.id);
    return rule?.autoFix === true;
  });

  const attempts = await Promise.all(
    toFix.map(item => {
      const rule = rules.find(r => r.id === item.id)!;
      return rule.fix().catch(err => ({
        id: item.id,
        result: 'failed' as const,
        action: `Fix threw: ${err?.message ?? String(err)}`,
      }));
    })
  );

  return attempts;
}

// ── Re-run checks for previously-failed items ─────────────
export async function runVerify(
  prevManifest: HealthManifest,
  rules: DoctorRule[],
  fixes: FixAttempt[]
): Promise<HealthManifest> {
  const fixedIds = fixes.filter(f => f.result === 'fixed').map(f => f.id);
  if (fixedIds.length === 0) return prevManifest;

  const fixedRules = rules.filter(r => fixedIds.includes(r.id));
  const newItems = await Promise.all(fixedRules.map(r => r.check()));

  const merged = prevManifest.items.map(item => {
    const updated = newItems.find(n => n.id === item.id);
    return updated ?? item;
  });

  return {
    ...prevManifest,
    timestamp: new Date().toISOString(),
    overallStatus: deriveStatus(merged.map(i => i.status)),
    items: merged,
  };
}

// ── Full healing loop: check → fix → verify (with depth) ──
export async function healingLoop(
  rules: DoctorRule[],
  mcpName: string,
  mcpVersion: string,
  opts: DoctorOptions = {}
): Promise<DoctorReport> {
  const options = { ...DEFAULT_OPTIONS, ...opts };
  let manifest = await runChecks(rules, mcpName, mcpVersion);
  const allFixes: FixAttempt[] = [];

  let depth = 0;
  while (depth < options.maxRetryDepth) {
    const failing = manifest.items.filter(i => i.status !== 'pass');
    if (failing.length === 0) break;

    const fixes = await runFixes(manifest, rules);
    if (fixes.length === 0) break;   // nothing left to auto-fix

    allFixes.push(...fixes);
    manifest = await runVerify(manifest, rules, fixes);
    depth++;
  }

  const postFix = depth > 0 ? manifest : undefined;
  const humanItems = buildHumanActionItems(manifest, rules);

  return {
    manifest: postFix ?? manifest,
    fixes: allFixes,
    postFixManifest: postFix,
    humanActionItems: humanItems,
    summary: buildSummaryLine(manifest, allFixes, humanItems),
    markdown: buildMarkdown(manifest, allFixes, humanItems),
  };
}

// ── Helpers ───────────────────────────────────────────────

function deriveStatus(statuses: CheckStatus[]): CheckStatus {
  if (statuses.includes('fail')) return 'fail';
  if (statuses.includes('warn')) return 'warn';
  return 'pass';
}

function buildHumanActionItems(manifest: HealthManifest, rules: DoctorRule[]): HumanActionItem[] {
  return manifest.items
    .filter(i => i.status !== 'pass')
    .filter(i => !i.autoFixable)
    .map(item => {
      const rule = rules.find(r => r.id === item.id);
      return {
        ruleId: item.id,
        label: item.label,
        severity: item.severity,
        steps: item.humanSteps ?? [`Fix: ${item.message ?? 'See documentation'}`],
        docUrl: (rule as any)?.docUrl,
      } as HumanActionItem & { steps: string[] };
    });
}

function buildSummaryLine(
  manifest: HealthManifest,
  fixes: FixAttempt[],
  actions: HumanActionItem[]
): string {
  const total  = manifest.items.length;
  const passed = manifest.items.filter(i => i.status === 'pass').length;
  const errors = manifest.items.filter(i => i.status === 'fail' && i.severity === 'error').length;
  const warns  = manifest.items.filter(i => i.status === 'warn').length;
  const fixed  = fixes.filter(f => f.result === 'fixed').length;

  if (errors === 0 && warns === 0) return `All ${total} checks passed.`;
  const parts = [`${passed}/${total} checks passed`];
  if (fixed > 0) parts.push(`${fixed} auto-fixed`);
  if (errors > 0) parts.push(`${errors} error(s) need human action`);
  if (warns > 0)  parts.push(`${warns} warning(s)`);
  return parts.join(' · ');
}

function buildMarkdown(
  manifest: HealthManifest,
  fixes: FixAttempt[],
  actions: HumanActionItem[]
): string {
  const icon = (s: CheckStatus) => ({ pass: '✅', warn: '⚠️', fail: '❌', skip: '⏭️' }[s]);
  const sev  = (s: string) => ({ error: 'ERROR', warn: 'WARNING', info: 'INFO' }[s] ?? s);

  const lines: string[] = [
    `## mcp-doctor report — ${manifest.mcpName} v${manifest.mcpVersion}`,
    `**Status:** ${icon(manifest.overallStatus)} ${manifest.overallStatus.toUpperCase()}`,
    `**Checked at:** ${manifest.timestamp}`,
    '',
    '### Checks',
    ...manifest.items.map(i =>
      `- ${icon(i.status)} **${i.label}**` +
      (i.found    ? ` · found \`${i.found}\`` : '') +
      (i.required ? ` · required \`${i.required}\`` : '') +
      (i.message  ? `\n  > ${i.message}` : '')
    ),
  ];

  if (fixes.length > 0) {
    lines.push('', '### Auto-fixes applied');
    fixes.forEach(f => {
      const sym = f.result === 'fixed' ? '🔧' : '⚠️';
      lines.push(`- ${sym} \`${f.id}\` — ${f.action ?? f.result}`);
    });
  }

  if (actions.length > 0) {
    lines.push('', '### Action required from you');
    actions.forEach((a, i) => {
      lines.push(`\n**${i + 1}. ${a.label}** \`[${sev(a.severity)}]\``);
      a.steps.forEach((step, si) => lines.push(`   ${si + 1}. ${step}`));
      if (a.docUrl) lines.push(`   📖 [Documentation](${a.docUrl})`);
    });
  } else if (manifest.overallStatus === 'pass') {
    lines.push('', '_No action needed. Environment is healthy._');
  }

  return lines.join('\n');
}

// ── isEnvironmentError — used by runtime healing decorator ─
export function isEnvironmentError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const envCodes = ['ENOENT', 'EACCES', 'ENOTFOUND', 'MODULE_NOT_FOUND', 'ECONNREFUSED'];
  const envKeywords = ['missing env', 'not found', 'permission denied', 'cannot find module'];
  const msg = err.message.toLowerCase();
  const code = (err as NodeJS.ErrnoException).code ?? '';
  return envCodes.includes(code) || envKeywords.some(k => msg.includes(k));
}
