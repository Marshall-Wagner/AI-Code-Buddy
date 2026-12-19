import { ToolCall } from '../types';

let counter = 0;

/**
 * Some local models write tool calls as text (Hermes/Qwen style `<tool_call>{"name": ..., "arguments": ...}</tool_call>`)
 * when the server does not convert them into structured tool calls. This recovers them.
 */
export function parseTextToolCalls(content: string): { calls: ToolCall[]; rest: string } {
  const calls: ToolCall[] = [];
  const rest = content.replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g, (match, body: string) => {
    const json = body.replace(/^```(?:json)?\s*|\s*```$/g, '');
    try {
      const obj = JSON.parse(json);
      const name = obj?.name ?? obj?.function?.name;
      const args = obj?.arguments ?? obj?.parameters ?? obj?.function?.arguments ?? {};
      if (typeof name === 'string' && name) {
        calls.push({
          id: `call_text_${Date.now().toString(36)}_${(counter++).toString(36)}`,
          type: 'function',
          function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
        });
        return '';
      }
    } catch {
      // not valid JSON: leave the text as it is
    }
    return match;
  });
  return { calls, rest: rest.trim() };
}
