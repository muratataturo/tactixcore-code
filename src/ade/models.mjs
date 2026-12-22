export const models = [
  { id: 'local', name: 'ローカル', provider: 'local' },
  { id: 'auto', name: 'Pi Auto', provider: 'pi', stage: 'synthesis', model: 'openrouter/auto' },
  { id: 'fast', name: 'Pi Fast', provider: 'pi', stage: 'triage', model: 'openrouter/auto' },
  { id: 'nano', name: 'GPT-5 nano', provider: 'pi', stage: 'triage', model: 'openai/gpt-5-nano' },
  { id: 'mini', name: 'GPT-5 mini', provider: 'pi', stage: 'synthesis', model: 'openai/gpt-5-mini' },
  { id: 'synthesis', name: 'GPT-5.4 mini', provider: 'pi', stage: 'synthesis', model: 'openai/gpt-5.4-mini' },
  { id: 'vertex-gemini-4-neon', name: 'Gemini 4 Neon', provider: 'vertex', model: 'gemini-4-neon' },
  { id: 'vertex-gemini-4-carbon', name: 'Gemini 4 Carbon', provider: 'vertex', model: 'gemini-4-carbon' },
  { id: 'vertex-gemini-4-argon', name: 'Gemini 4 Argon', provider: 'vertex', model: 'gemini-4-argon' },
  { id: 'vertex-gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', provider: 'vertex', model: 'gemini-4-hydrogen' },
  { id: 'vertex-gemini-helium', name: 'Gemini Helium', provider: 'vertex', model: 'gemini-helium' },
  { id: 'vertex-gemini-3.8-flash', name: 'Gemini 3.8 Flash', provider: 'vertex', model: 'gemini-3.8-flash' },
  { id: 'vertex-gemini-3.7-flash', name: 'Gemini 3.7 Flash', provider: 'vertex', model: 'gemini-3.7-flash' },
  { id: 'vertex-gemini-3.6-flash', name: 'Gemini 3.6 Flash', provider: 'vertex', model: 'gemini-3.6-flash' },
  { id: 'vertex-gemini-3.5-flash', name: 'Gemini 3.5 Flash', provider: 'vertex', model: 'gemini-3.5-flash' },
  { id: 'vertex-gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite', provider: 'vertex', model: 'gemini-3.5-flash-lite' },
  { id: 'vertex-gemini-3.1-pro', name: 'Gemini 3.1 Pro Preview', provider: 'vertex', model: 'gemini-3.1-pro-preview' },
  { id: 'vertex-gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite', provider: 'vertex', model: 'gemini-3.1-flash-lite' }
];

export const VERTEX_MODEL_IDS = [
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-argon',
  'gemini-4-hydrogen',
  'gemini-helium',
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-pro-preview',
  'gemini-3.1-flash-lite'
];

export const isVertexModel = model => model?.provider === 'vertex';

export function defaultAiModelId({ openRouterAvailable, vertex } = {}) {
  if (openRouterAvailable) return 'auto';
  if (vertex?.available) return 'vertex-gemini-4-carbon';
  return 'local';
}

// Supported reasoning levels forwarded to Pi 1.10.0 createAgentSession({ thinkingLevel }).
export const thinkingLevels = [
  { id: 'auto', name: '自動', desc: 'モデル既定に任せる' },
  { id: 'off', name: 'OFF', desc: '推論を無効化して高速応答' },
  { id: 'minimal', name: 'Minimal', desc: '最小限の推論' },
  { id: 'low', name: 'Low', desc: '軽い推論' },
  { id: 'medium', name: 'Medium', desc: '標準バランス' },
  { id: 'high', name: 'High', desc: '深い推論（複雑な設計・調査）' }
];

export const THINKING_LEVEL_IDS = new Set(thinkingLevels.map(level => level.id));
export const MODEL_IDS = new Set(models.map(model => model.id));
export const isSupportedModelId = id => typeof id === 'string' && MODEL_IDS.has(id);
