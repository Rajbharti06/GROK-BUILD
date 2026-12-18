// Grok via the OpenAI-compatible API, adapted from The-Orchestrator (lib/llmRouter.js, MIT).
import { BudgetExceeded } from './budget.mjs';
import { redact } from './redact.mjs';
import { INJECTION_RULE } from './untrusted.mjs';

const useBuild = () => process.env.MOCK !== 'true' && Boolean(process.env.DISPATCH_BUILD_KEY?.trim());
const buildModel = () => process.env.DISPATCH_BUILD_MODEL?.trim() || 'auto';
export const isMock = () => process.env.MOCK === 'true' || (!useBuild() && !process.env.XAI_API_KEY?.trim());
export const modelName = () => useBuild() ? 'Grok Build · ' + buildModel() : process.env.GROK_MODEL?.trim() || 'grok-4.7';
export const agentSource = () => isMock() ? 'offline template' : useBuild() ? 'grok build' : 'grok';

function timeoutMs() {
  const timeout = Number(process.env.GROK_TIMEOUT_MS);
  return timeout > 0 && timeout <= 120000 ? Math.round(timeout) : 45000;
}

// Only locally authored diagnostics can enter the timeline. Fetch, JSON and filesystem
// errors can contain URLs, credentials, snippets of a reply or other private data.
export class AgentError extends Error {}
export function fallbackReason(error) {
  return error instanceof AgentError || error instanceof BudgetExceeded
    ? error.message : 'Agent request failed';
}

// Check the policy before constructing any template proposal, edit or repair.
export function allowOfflineOrThrow(error) {
  const reason = fallbackReason(error);
  if (!isMock() && process.env.ALLOW_OFFLINE_FALLBACK !== 'true') throw new AgentError(reason);
  return reason;
}

async function callOpenAICompat(apiKey, baseUrl, model, messages, maxTokens) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs());
  try {
    const resp = await fetch(baseUrl.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + apiKey },
      body: JSON.stringify({
        model, messages, max_completion_tokens: maxTokens, temperature: 0.2,
        response_format: { type: 'json_object' },
        // Grok 4.7 defaults to high effort. These short transformations need a quick response.
        ...(/^grok-4\.[3567](?:-|$)/.test(model) ? { reasoning_effort: 'low' } : {}),
      }),
      signal: ctrl.signal,
      redirect: 'error',
    });
    if (!resp.ok) {
      await resp.body?.cancel();
      throw new AgentError('Grok HTTP ' + resp.status);
    }
    const data = await resp.json();
    return { text: data?.choices?.[0]?.message?.content, usage: data?.usage };
  } catch (error) {
    if (error instanceof AgentError) throw error;
    if (ctrl.signal.aborted) throw new AgentError('Grok request timed out');
    throw new AgentError(error instanceof SyntaxError ? 'Invalid Grok response' : 'Grok connection failed');
  } finally {
    clearTimeout(timer);
  }
}

/** Accept an object or a single fenced object, never echo a malformed model reply. */
export function parseJSON(raw) {
  if (typeof raw === 'string') {
    const body = raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
    try {
      const obj = JSON.parse(body);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
    } catch { /* Do not surface the parser's excerpt. */ }
  }
  throw new AgentError('Grok returned invalid JSON');
}

const ESTIMATE_USD = 0.05;
function cost(usage) {
  if (Number.isFinite(usage?.cost_usd) && usage.cost_usd > 0) return usage.cost_usd;
  if (Number.isFinite(usage?.cost_in_usd_ticks) && usage.cost_in_usd_ticks > 0) return usage.cost_in_usd_ticks / 1e10;
  // Conservative estimate if the provider only reports tokens, or omits usage.
  const input = usage?.prompt_tokens, output = usage?.completion_tokens;
  const reasoning = usage?.completion_tokens_details?.reasoning_tokens ?? 0;
  if (![input, output, reasoning].every((n) => Number.isSafeInteger(n) && n >= 0)) return ESTIMATE_USD;
  return (input * 3 + (output + reasoning) * 15) / 1e6 || ESTIMATE_USD;
}

async function askBuild(system, user, budget, what) {
  // One bounded SDK run per stage. Never retry with a second paid provider.
  const estimate = 0.10;
  budget?.reserve(estimate, what);
  const { runBuildSdk } = await import('./build-sdk.mjs');
  const task = [
    'Complete this self-contained website coding task using only the supplied data.',
    'No files, tools or shell. Return one JSON object only, without commentary or Markdown.',
    system, INJECTION_RULE, redact(user),
  ].join('\n\n');
  const { text, usage, error } = await runBuildSdk({
    apiKey: process.env.DISPATCH_BUILD_KEY.trim(), model: buildModel(), task, timeoutMs: timeoutMs(),
  });
  // Usage reports tokens, not the eventual billed amount. Count unsuccessful attempts too.
  const estimatedCost = usage ? cost({ prompt_tokens: usage.inputTokens, completion_tokens: usage.outputTokens }) : estimate;
  budget?.record(Math.max(estimate, estimatedCost), what, 'grok build');
  if (error === 'timeout') throw new AgentError('Grok Build request timed out');
  if (error === 'missing') throw new AgentError('Optional Grok Build SDK unavailable');
  if (error) throw new AgentError('Grok Build task failed');
  return parseJSON(text);
}

/** Record usage before parsing. A malformed answer can still be billable. */
export async function askJSON(system, user, opts = {}) {
  if (isMock()) throw new AgentError('offline mode');
  const what = opts.what || 'grok call';
  if (useBuild()) return askBuild(system, user, opts.budget, what);
  opts.budget?.reserve(ESTIMATE_USD, what);
  const { text, usage } = await callOpenAICompat(
    process.env.XAI_API_KEY.trim(),
    process.env.XAI_BASE_URL?.trim() || 'https://api.grok.com/v1',
    modelName(),
    [
      { role: 'system', content: system + '\n\n' + INJECTION_RULE },
      { role: 'user', content: redact(user) },
    ],
    opts.maxTokens || 1500,
  );
  opts.budget?.record(cost(usage), what, 'xai');
  return parseJSON(text);
}
