// Incremental reader for OpenCode rows streamed from an SSH host. The remote script runs SQLite
// queries there and prints one compact JSON object per changed assistant message; this parser keeps
// the same RecordTable/row map and cursor semantics as the local OpenCode source.
import { decodeTable, encodeTable } from '../core/table-codec.mjs';
import { NameDict, RecordTable } from '../core/table.mjs';
import { applyOpencodeRows } from './opencode-db.mjs';

export function createOpencodeSshParser({ host = 'local', names = new NameDict(), state } = {}) {
  let table = null;
  if (state?.table) {
    try {
      table = decodeTable(state.table, names);
    } catch {
      table = null;
    }
  }
  table ??= new RecordTable(0, names);
  const rows = new Map();
  // Like the local source after a restart, cached rows start without their time_updated: the first
  // cursor query may replace them once, then unchanged updates are skipped normally.
  for (let i = 0; i < table.length; i++) {
    const key = table.keys[i];
    if (key !== undefined && !rows.has(key)) rows.set(key, [i, undefined]);
  }
  let cursor = Number.isFinite(state?.cursor) && state.cursor >= 0 ? state.cursor : 0;
  let pending = '';
  return {
    push(text) {
      pending += text;
      let nl;
      while ((nl = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, nl);
        pending = pending.slice(nl + 1);
        if (!line) continue;
        let value;
        try {
          value = JSON.parse(line);
        } catch {
          continue;
        }
        if (!value || typeof value !== 'object') continue;
        const row = {
          id: value.i,
          sessionId: value.s,
          ms: value.t,
          updated: value.u,
          modelId: value.m,
          providerId: value.p,
          input: value.in,
          output: value.out,
          reasoning: value.r,
          cacheRead: value.cr,
          cacheWrite: value.cw,
          directory: value.d,
        };
        cursor = applyOpencodeRows(table, rows, cursor, [row], { host, directoryOf: (r) => r.directory });
      }
    },
    table: () => table,
    cursor: () => cursor,
    state: () => ({ cursor, table: encodeTable(table) }),
  };
}
