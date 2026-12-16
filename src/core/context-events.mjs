// Context needs only request counts and the sizes of new inputs, never file names or commands.
import { claudeKey, claudeUsage, codexUsage, createCodexIdentity, yearCheck } from './records.mjs';

const validYear = yearCheck();
const timed = (ts) => typeof ts === 'string' && validYear(Date.parse(ts));
const nonBlank = (s) => typeof s === 'string' && s.trim() ? s : null;
const size = (value) => value == null ? 0 : typeof value === 'string' ? value.length : JSON.stringify(value).length;
const arrival = (bucket, chars, callId) => ({ t: 'arrival', bucket, chars, callId });

function contentSize(content) {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (const block of content) {
    if (block?.type === 'image' || block?.type === 'input_image') chars += 6000;
    else if (typeof block?.text === 'string') chars += block.text.length;
  }
  return chars;
}

export function createClaudeEvents() {
  const seen = new Set();
  return (row) => {
    const message = row.message;
    if (row.type === 'system' && row.subtype === 'compact_boundary') return [{ t: 'reset' }];
    if (row.type === 'attachment') return [arrival('injected', Number.isFinite(row.attachmentChars) ? row.attachmentChars : size(row.attachment))];
    if (row.type === 'assistant' && message?.usage && message.model !== '<synthetic>' && timed(row.timestamp)) {
      const key = claudeKey(row);
      if (key && seen.has(key)) return [];
      if (key) seen.add(key);
      if (seen.size > 5000) seen.delete(seen.values().next().value);
      return [{ t: 'request', ts: row.timestamp, model: nonBlank(message.model) ?? 'unknown', usage: claudeUsage(message.usage) }];
    }
    if (row.type !== 'user') return [];
    if (Array.isArray(row.arrivals)) return row.arrivals.map(([bucket, chars]) => arrival(bucket, chars));
    const bucket = row.isCompactSummary ? 'compaction' : row.isMeta ? 'injected' : 'messages';
    const content = message?.content;
    if (typeof content === 'string') return [arrival(bucket, content.length)];
    if (!Array.isArray(content)) return [];
    const events = [];
    const other = [];
    for (const block of content) {
      if (block?.type === 'tool_result') events.push(arrival('tools', contentSize(block.content)));
      else if (block && typeof block === 'object') other.push(block);
    }
    if (other.length) events.push(arrival(bucket, contentSize(other)));
    return events;
  };
}

export function createCodexEvents(sessionId) {
  const identity = createCodexIdentity({ sessionId });
  let model = 'codex';
  return (row) => {
    const p = row.payload ?? {};
    if (row.type === 'session_meta') {
      identity.sessionMeta(p);
    } else if (row.type === 'turn_context') {
      model = nonBlank(p.model) ?? model;
      identity.turnContext(p);
    } else if (row.type === 'compacted') {
      return [{ t: 'reset' }];
    } else if (row.type === 'event_msg' && p.type === 'token_count') {
      const event = identity.tokenCount(row, p, model, timed);
      if (event) return [{ t: 'request', ts: row.timestamp, model, usage: codexUsage(event.usage) }];
    } else if (row.type === 'response_item') {
      switch (p.type) {
        case 'function_call':
        case 'custom_tool_call':
          return [{ t: 'call', id: nonBlank(p.call_id) }];
        case 'function_call_output':
        case 'custom_tool_call_output':
          return [arrival('tools', Number.isFinite(p.outputChars) ? p.outputChars : size(p.output), nonBlank(p.call_id))];
        case 'additional_tools':
          if (Number.isFinite(p.toolsChars)) return [arrival('injected', p.toolsChars)];
          if (p.tools) return [arrival('injected', size(p.tools))];
          break;
        case 'message':
          if (p.role === 'user') return [arrival('messages', Number.isFinite(p.contentChars) ? p.contentChars : contentSize(p.content))];
          if (p.role === 'developer' || p.role === 'system') return [arrival('injected', Number.isFinite(p.contentChars) ? p.contentChars : contentSize(p.content))];
      }
    }
    return [];
  };
}
