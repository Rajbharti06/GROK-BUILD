// Build-time replacement for the provider boundary. The demo uses the shared
// deterministic planner and checks. It never bundles the SDK or calls a model.
export class AgentError extends Error {}
export const isMock = () => true
export const modelName = () => 'Browser demo'
export const agentSource = () => 'offline template'
export const fallbackReason = err => err instanceof AgentError ? err.message : 'Demo action failed'
export const allowOfflineOrThrow = fallbackReason
export async function askJSON() { throw new AgentError('Browser demo') }
