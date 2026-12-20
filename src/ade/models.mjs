export const models = [
  { id: 'local', name: 'ローカル', provider: 'local' },
  { id: 'auto', name: 'Pi Auto', provider: 'pi', stage: 'synthesis', model: 'openrouter/auto' },
  { id: 'fast', name: 'Pi Fast', provider: 'pi', stage: 'triage', model: 'openrouter/auto' },
  { id: 'nano', name: 'GPT-5 nano', provider: 'pi', stage: 'triage', model: 'openai/gpt-5-nano' },
  { id: 'mini', name: 'GPT-5 mini', provider: 'pi', stage: 'synthesis', model: 'openai/gpt-5-mini' },
  { id: 'synthesis', name: 'GPT-5.4 mini', provider: 'pi', stage: 'synthesis', model: 'openai/gpt-5.4-mini' }
];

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
