// Keys must never reach the timeline, logs or the SSE stream.
// Patterns copied from Onceshot (src/core/redact.ts) by its author; secrets come from process.env.

const MASK = '[redacted]';

const PATTERNS = [
  [/sk-ant-[A-Za-z0-9_-]{8,}/g, MASK],                                   // Anthropic
  [/\bsk-(?:proj-|or-|live-)?[A-Za-z0-9_-]{16,}/g, MASK],                // OpenAI-style
  [/\bxai-[A-Za-z0-9_-]{16,}/g, MASK],                                   // xAI
  [/\bgrok_[A-Za-z0-9_-]{16,}/g, MASK],                                  // Grok Build
  [/\bmzd_[A-Za-z0-9]{16,}/g, MASK],                                     // Mazed
  [/\b(Bearer|Token|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, `$1 ${MASK}`],  // auth headers
  [/\b((?:x-)?api[_-]?key|authorization|access[_-]?token|secret|password)(["']?\s*[:=]\s*["']?)([^\s"',&]{8,})/gi, `$1$2${MASK}`],
  [/([?&](?:key|api_key|token|access_token)=)[^&\s"']{8,}/gi, `$1${MASK}`],
];

const lit = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function envSecrets() {
  // Browser-only rooms still use the pattern filters without a Node environment.
  return Object.entries(globalThis.process?.env ?? {})
    .filter(([k, v]) => /KEY|SECRET|TOKEN|PASSWORD/i.test(k) && v && v.length >= 8)
    .map(([, v]) => v);
}

function redactor(extraSecrets) {
  const values = [...new Set([...envSecrets(), ...extraSecrets])].filter(Boolean).sort((a, b) => b.length - a.length);
  const literal = values.length ? new RegExp(values.map(lit).join('|'), 'g') : null;
  return (value) => {
    if (typeof value !== 'string') return value;
    let out = literal ? value.replace(literal, MASK) : value;
    for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
    return out;
  };
}

export function redact(text, extraSecrets = []) {
  return redactor(extraSecrets)(text);
}

/** Redact a JSON-serialisable value (deep), returning the same shape. */
export function redactDeep(value, extraSecrets = []) {
  // Redact the values before JSON escaping. A quoted password must not break the SSE payload.
  const clean = redactor(extraSecrets);
  const json = JSON.stringify(value, (key, item) => {
    if (typeof item === 'string' && /^(?:secret|authorization|password|api[_-]?key|access[_-]?token)$/i.test(key)) return MASK;
    return clean(item);
  });
  return json === undefined ? value : JSON.parse(json);
}
