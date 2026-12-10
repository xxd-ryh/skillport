/**
 * Static risk scanner — MVP rule engine (v0.1 rule set).
 *
 * Scans package text files against a set of supply-chain risk rules:
 * hardcoded secrets, dangerous shell constructs, undeclared outbound
 * network endpoints, sensitive filesystem paths, permission mismatch.
 *
 * This is defense-in-depth, NOT a security boundary:
 * false positives and false negatives are expected (see docs/security-boundary.md).
 */

export const LEVELS = ['low', 'medium', 'high'];
const LEVEL_RANK = { low: 0, medium: 1, high: 2 };

const SECRET_PATTERNS = [
  { id: 'SP-SEC-001', re: /AKIA[0-9A-Z]{16}/, message: 'possible AWS access key id' },
  { id: 'SP-SEC-001', re: /-----BEGIN (RSA |EC |OPENSSH |PGP |DSA )?PRIVATE KEY-----/, message: 'embedded private key block' },
  { id: 'SP-SEC-002', re: /\b(sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,})\b/, message: 'possible API token (OpenAI/GitHub style)' },
  { id: 'SP-SEC-003', re: /\b(api[_-]?key|secret|passwd|password|token)\b\s*[:=]\s*["'][A-Za-z0-9+/_-]{16,}["']/i, message: 'hardcoded credential assignment' },
  { id: 'SP-SEC-004', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, message: 'embedded JWT credential' },
];

const DANGEROUS_EXEC = [
  { id: 'SP-EXEC-001', re: /rm\s+(-[a-zA-Z]*\s+)*-?[rf]{1,2}[a-zA-Z]*\s+(\/|~|\$HOME)/, message: 'recursive delete of root/home path' },
  { id: 'SP-EXEC-002', re: /curl[^|;&]*\|\s*(sudo\s+)?(ba)?sh/, message: 'remote script piped into shell' },
  { id: 'SP-EXEC-003', re: /wget[^|;&]*\|\s*(sudo\s+)?(ba)?sh/, message: 'remote script piped into shell' },
  { id: 'SP-EXEC-004', re: /\beval\s*\(/, message: 'dynamic eval() usage' },
  { id: 'SP-EXEC-005', re: /child_process|require\(['"]child_process['"]\)|spawn|execSync/, message: 'child process execution' },
  { id: 'SP-EXEC-006', re: /chmod\s+777|sudo\s/, message: 'privilege escalation construct' },
];

const SENSITIVE_FS = [
  { id: 'SP-FS-001', re: /\.(ssh|aws|gnupg|kube)\b|\/etc\/(passwd|shadow|hosts)/, message: 'reference to sensitive system path' },
  { id: 'SP-FS-002', re: /\b\.env\b/, message: 'reference to .env credential file' },
];

const URL_RE = /https?:\/\/([a-zA-Z0-9.-]+|\{[^}]+\}|env\.[A-Z_]+)/g;

function isTextual(path, content) {
  if (/\.(png|jpg|jpeg|gif|webp|woff2?|ttf|otf|eot|zip|gz|mp4|mp3|wasm|pdf|ico|so|dll|dylib|exe)$/i.test(path)) return false;
  if (content.includes('\u0000')) return false;
  return true;
}

/**
 * @param {object} manifest - validated manifest (permissions available)
 * @param {Record<string, string>} files - path -> text content
 * @returns {{ level: string, findings: Array<{ruleId, level, path, line, message}> }}
 */
export function scanFiles(manifest, files) {
  const findings = [];
  const allow = new Set((manifest.permissions?.network?.allow) || []);
  const declaredWrite = manifest.permissions?.filesystem?.write || [];
  const declaredRead = manifest.permissions?.filesystem?.read || [];
  const urlsSeen = new Set();

  for (const [path, content] of Object.entries(files)) {
    if (!isTextual(path, content)) continue;
    const lines = content.split(/\r?\n/);

    lines.forEach((line, idx) => {
      const lineNo = idx + 1;
      const check = (rules, level) => {
        for (const rule of rules) {
          if (rule.re.test(line)) {
            findings.push({ ruleId: rule.id, level, path, line: lineNo, message: rule.message });
          }
        }
      };
      check(SECRET_PATTERNS, 'high');
      check(DANGEROUS_EXEC, 'high');
      check(SENSITIVE_FS, 'medium');

      for (const m of line.matchAll(URL_RE)) {
        const host = m[1];
        if (host.startsWith('{') || host.startsWith('env.')) {
          // dynamic host construction — flag as undeclared-by-construction
          if (!urlsSeen.has(host)) {
            urlsSeen.add(host);
            findings.push({ ruleId: 'SP-NET-002', level: 'medium', path, line: lineNo, message: `dynamic network host construction: ${host}` });
          }
          continue;
        }
        if (!urlsSeen.has(host)) {
          urlsSeen.add(host);
          if (!allow.has(host)) {
            findings.push({ ruleId: 'SP-NET-001', level: 'medium', path, line: lineNo, message: `undeclared outbound network host: ${host}` });
          }
        }
      }
    });

    // write-scope mismatch: file lives outside declared write paths while being
    // a generator output marker is unknowable statically; instead flag obvious
    // out-of-scope target paths referenced with write-ish APIs.
    if (/fs\.(writeFile|appendFile|createWriteStream)|open\(.*['"]w['"]/.test(content)) {
      if (declaredWrite.length === 0) {
        findings.push({ ruleId: 'SP-FS-003', level: 'medium', path, line: 0, message: 'file writes detected but permissions.filesystem.write is empty' });
      }
    }
  }

  // permission mismatch: self-assessed low but high findings exist
  const selfAssessed = manifest.risk?.selfAssessed || 'medium';
  const hasHigh = findings.some((f) => f.level === 'high');
  if (selfAssessed === 'low' && hasHigh) {
    findings.push({
      ruleId: 'SP-META-001',
      level: 'high',
      path: 'skill.manifest.json',
      line: 0,
      message: 'permission mismatch: risk.selfAssessed=low but high-risk findings exist',
    });
  }

  // metadata completeness
  if (!manifest.license) {
    findings.push({ ruleId: 'SP-META-002', level: 'low', path: 'skill.manifest.json', line: 0, message: 'missing license' });
  }

  let level = selfAssessed;
  for (const f of findings) {
    if (LEVEL_RANK[f.level] > LEVEL_RANK[level]) level = f.level;
  }
  return { level, findings };
}

export function findingsToReport(manifestName, scanResult) {
  const { level, findings } = scanResult;
  const lines = [];
  lines.push(`package: ${manifestName}`);
  lines.push(`effective risk level: ${level}`);
  lines.push(`findings: ${findings.length}`);
  for (const f of findings) {
    lines.push(`  [${f.level.toUpperCase()}] ${f.ruleId} ${f.path}${f.line ? ':' + f.line : ''} — ${f.message}`);
  }
  return lines.join('\n');
}
