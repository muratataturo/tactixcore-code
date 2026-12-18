export const models = [
  { id: 'local', name: 'ローカル', provider: 'local' },
  { id: 'auto', name: 'Pi Auto', provider: 'pi', stage: 'synthesis', model: 'openrouter/auto' },
  { id: 'fast', name: 'Pi Fast', provider: 'pi', stage: 'triage', model: 'openrouter/auto' },
  { id: 'nano', name: 'GPT-5 nano', provider: 'pi', stage: 'triage', model: 'openai/gpt-5-nano' },
  { id: 'mini', name: 'GPT-5 mini', provider: 'pi', stage: 'synthesis', model: 'openai/gpt-5-mini' },
  { id: 'synthesis', name: 'GPT-5.4 mini', provider: 'pi', stage: 'synthesis', model: 'openai/gpt-5.4-mini' }
];
