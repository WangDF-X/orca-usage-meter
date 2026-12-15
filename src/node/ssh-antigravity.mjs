// Incremental reader for Antigravity CLI conversations streamed from an SSH host. The remote
// script reads only the SQLite metadata blobs and prints them as base64 JSON lines; this parser
// decodes them with the same protobuf reader the local Antigravity source uses.
import { decodeTable, encodeTable } from '../core/table-codec.mjs';
import { NameDict, RecordTable } from '../core/table.mjs';
import { readConversationBlobs } from './antigravity-source.mjs';

function blob(value) {
  if (typeof value !== 'string' || value === '') return null;
  return Buffer.from(value, 'base64');
}

export function createAntigravitySshParser({ host = 'local', names = new NameDict(), sessionId = '', state } = {}) {
  let result = null;
  if (state?.result?.table) {
    try {
      const table = decodeTable(state.result.table, names);
      table.host.fill(names.id(host), 0, table.length);
      const performance = new Map(Array.isArray(state.result.performance) ? state.result.performance : []);
      result = {
        table,
        performance,
        skipped: Number(state.result.skipped) || 0,
        approximate: Number(state.result.approximate) || 0,
        latestAt: Number(state.result.latestAt) || 0,
      };
    } catch {
      result = null;
    }
  }
  let pending = null;
  let pendingMtime = NaN;
  let buffer = '';

  function finish() {
    if (pending) {
      result = readConversationBlobs(
        { metadata: pending.metadata, gens: pending.gens, steps: pending.steps, mtime: pendingMtime },
        { names, platform: 'linux', host, sessionId },
      );
      pending = null;
    }
    return result ?? { table: new RecordTable(0, names), performance: new Map(), skipped: 0, approximate: 0, latestAt: 0 };
  }

  return {
    push(text) {
      buffer += text;
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let row;
        try {
          row = JSON.parse(line);
        } catch {
          continue;
        }
        if (!row || typeof row !== 'object') continue;
        if ('m' in row) {
          pending = { metadata: blob(row.m), gens: [], steps: [] };
          pendingMtime = typeof row.time === 'number' && Number.isFinite(row.time) ? row.time : NaN;
        } else if (pending && 'g' in row) {
          pending.gens.push({ idx: row.g, data: blob(row.d) });
        } else if (pending && 's' in row) {
          pending.steps.push(blob(row.d));
        }
      }
    },
    finish,
    discard() {
      pending = null;
    },
    table: () => finish().table,
    performance: () => finish().performance,
    state: () => {
      if (!result) return {};
      return {
        result: {
          table: encodeTable(result.table),
          performance: [...result.performance],
          skipped: result.skipped,
          approximate: result.approximate,
          latestAt: result.latestAt,
        },
      };
    },
  };
}
