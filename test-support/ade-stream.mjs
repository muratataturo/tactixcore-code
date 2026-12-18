// Synthetic OpenRouter-compatible chunks. No SDK call should reach a live provider.
export const fixtureKey = 'sk-or-v1-' + 'x'.repeat(48);
export function reply(content, model = 'openai/gpt-5-mini', finish) {
  const call = typeof content !== 'string';
  const base = { id: 'gen-fixture', created: 1, object: 'chat.completion.chunk', model };
  const answer = call ? { tool_calls: [{ type: 'function', index: 0, id: 'call_' + content.name,
    function: { name: content.name, arguments: JSON.stringify(content.params) } }] } : { content };
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { role: 'assistant', ...answer }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: finish ?? (call ? 'tool_calls' : 'stop') }] },
    { ...base, choices: [], usage: { prompt_tokens: 21, completion_tokens: 8, total_tokens: 29, cost: 0.0004 } }
  ];
  return new Response(chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } });
}
