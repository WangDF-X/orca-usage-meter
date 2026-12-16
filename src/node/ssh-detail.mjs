// On-demand remote session details for the Session tab. A selected remote session runs one
// small Python script on its SSH host and returns compact rows (text is reduced to character
// counts before it leaves the host), or the SQLite aggregates the local detail builders need.
const RS = '\x1e';

const DETAIL_PY = String.raw`
import base64, json, math, os, sqlite3, sys
from urllib.parse import quote
RS = '\x1e'
w = sys.stdout.buffer.write

def emit(obj):
    w((json.dumps(obj, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8', 'surrogatepass'))

def u16len(s):
    return len(s.encode('utf-16-le', 'surrogatepass')) // 2

def js_size(v):
    if v is None:
        return 0
    if isinstance(v, str):
        return u16len(v)
    return u16len(json.dumps(v, ensure_ascii=False, separators=(',', ':')))

def content_size(content):
    if isinstance(content, str):
        return u16len(content)
    if not isinstance(content, list):
        return 0
    chars = 0
    for block in content:
        if isinstance(block, dict):
            t = block.get('type')
            if t in ('image', 'input_image'):
                chars += 6000
            elif isinstance(block.get('text'), str):
                chars += u16len(block['text'])
    return chars

def js_truthy(v):
    if v is None or v is False:
        return False
    if isinstance(v, (int, float)) and v == 0:
        return False
    if isinstance(v, str) and v == '':
        return False
    return True

def js_round(v):
    return int(math.floor(v + 0.5))

def claude(path, session_id):
    w((RS + 'F\t' + path + '\n').encode('utf-8', 'surrogateescape'))
    marks = (b'"user"', b'"assistant"', b'"attachment"', b'"compact_boundary"')
    with open(path, 'rb') as f:
        for raw in f:
            if not any(m in raw for m in marks):
                continue
            try:
                o = json.loads(raw.decode('utf-8', 'replace'))
            except ValueError:
                continue
            if not isinstance(o, dict):
                continue
            if (o.get('sessionId') and o.get('sessionId') != session_id) or o.get('isSidechain'):
                continue
            t = o.get('type')
            if t == 'system' and o.get('subtype') == 'compact_boundary':
                emit({'type': 'system', 'subtype': 'compact_boundary'})
                continue
            if t == 'attachment':
                emit({'type': 'attachment', 'attachmentChars': js_size(o.get('attachment'))})
                continue
            if t == 'assistant':
                m = o.get('message')
                if not isinstance(m, dict) or not isinstance(m.get('usage'), dict):
                    continue
                emit({'type': 'assistant', 'timestamp': o.get('timestamp'), 'requestId': o.get('requestId'),
                      'message': {'id': m.get('id'), 'model': m.get('model'), 'usage': m.get('usage')}})
                continue
            if t != 'user':
                continue
            msg = o.get('message') if isinstance(o.get('message'), dict) else {}
            content = msg.get('content')
            bucket = 'compaction' if o.get('isCompactSummary') else 'injected' if o.get('isMeta') else 'messages'
            arrivals = []
            if isinstance(content, str):
                arrivals.append([bucket, u16len(content)])
            elif isinstance(content, list):
                other = []
                for block in content:
                    if isinstance(block, dict) and block.get('type') == 'tool_result':
                        arrivals.append(['tools', content_size(block.get('content'))])
                    elif isinstance(block, (dict, list)):
                        other.append(block)
                if other:
                    arrivals.append([bucket, content_size(other)])
            prompt = False
            if not o.get('isMeta') and not o.get('isCompactSummary') and not o.get('isVisibleInTranscriptOnly'):
                if isinstance(content, str):
                    prompt = bool(content.strip())
                elif isinstance(content, list):
                    has_text = any(isinstance(b, dict) and b.get('type') in ('text', 'image', 'document') for b in content)
                    has_tool = any(isinstance(b, dict) and b.get('type') == 'tool_result' for b in content)
                    prompt = bool(has_text and not has_tool)
            row = {'type': 'user', 'isCompactSummary': bool(o.get('isCompactSummary')), 'isMeta': bool(o.get('isMeta')),
                   'isPrompt': prompt, 'arrivals': arrivals}
            if o.get('uuid') is not None:
                row['uuid'] = o.get('uuid')
            emit(row)

def codex(path, session_id):
    w((RS + 'F\t' + path + '\n').encode('utf-8', 'surrogateescape'))
    marks = (b'session_meta', b'turn_context', b'task_started', b'turn_started', b'token_count',
             b'response_item', b'compacted', b'task_complete', b'turn_complete')
    with open(path, 'rb') as f:
        for raw in f:
            if not any(m in raw for m in marks):
                continue
            try:
                o = json.loads(raw.decode('utf-8', 'replace'))
            except ValueError:
                continue
            if not isinstance(o, dict):
                continue
            t = o.get('type')
            p = o.get('payload') if isinstance(o.get('payload'), dict) else {}
            if t == 'session_meta':
                payload = {'id': p.get('id')}
                bi = p.get('base_instructions')
                if isinstance(bi, dict) and isinstance(bi.get('text'), str):
                    prov = bi.get('provenance') if isinstance(bi.get('provenance'), dict) else {}
                    payload['base_instructions'] = {
                        'tokens': js_round(len(bi['text'].encode('utf-8', 'surrogatepass')) / 4),
                        'model': prov.get('model') if prov.get('type') == 'model' else None,
                        'custom': prov.get('type') == 'custom',
                    }
                emit({'type': 'session_meta', 'timestamp': o.get('timestamp'), 'payload': payload})
                continue
            if t == 'turn_context':
                emit({'type': 'turn_context', 'timestamp': o.get('timestamp'),
                      'payload': {'model': p.get('model'), 'turn_id': p.get('turn_id')}})
                continue
            if t == 'compacted':
                emit({'type': 'compacted'})
                continue
            if t == 'event_msg':
                pt = p.get('type')
                if pt in ('task_started', 'turn_started'):
                    emit({'type': 'event_msg', 'timestamp': o.get('timestamp'),
                          'payload': {'type': pt, 'turn_id': p.get('turn_id'), 'model_context_window': p.get('model_context_window')}})
                elif pt == 'token_count':
                    emit({'type': 'event_msg', 'id': o.get('id'), 'timestamp': o.get('timestamp'),
                          'payload': {'id': p.get('id'), 'type': 'token_count', 'info': p.get('info')}})
                elif pt in ('task_complete', 'turn_complete'):
                    if p.get('error'):
                        continue
                    emit({'type': 'event_msg', 'timestamp': o.get('timestamp'),
                          'payload': {'type': pt, 'turn_id': p.get('turn_id'), 'duration_ms': p.get('duration_ms'),
                                      'time_to_first_token_ms': p.get('time_to_first_token_ms')}})
                continue
            if t == 'response_item':
                pt = p.get('type')
                if pt in ('function_call', 'custom_tool_call'):
                    emit({'type': 'response_item', 'payload': {'type': pt, 'call_id': p.get('call_id')}})
                elif pt in ('function_call_output', 'custom_tool_call_output'):
                    emit({'type': 'response_item', 'payload': {'type': pt, 'call_id': p.get('call_id'),
                                                                'outputChars': js_size(p.get('output'))}})
                elif pt == 'additional_tools':
                    if js_truthy(p.get('tools')):
                        emit({'type': 'response_item', 'payload': {'type': pt, 'toolsChars': js_size(p.get('tools'))}})
                elif pt == 'message':
                    role = p.get('role')
                    if role in ('user', 'developer', 'system'):
                        emit({'type': 'response_item', 'payload': {'type': 'message', 'role': role,
                                                                    'contentChars': content_size(p.get('content'))}})
                continue

def opencode_bytes(column, path):
    return "length(CAST(json_extract(" + column + ", '" + path + "') AS BLOB))"

def opencode(path, session_id):
    con = sqlite3.connect('file:' + quote(path) + '?mode=ro', uri=True, timeout=2)
    con.row_factory = sqlite3.Row
    try:
        con.execute('PRAGMA busy_timeout = 2000')
        tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        v2 = 'session_message' in tables and 'session_v2' in tables
        if not v2 and 'message' not in tables:
            return
        source = 'session_message AS m JOIN session_v2 AS s ON s.id = m.session_id' if v2 else 'message AS m'
        role = 'm.type' if v2 else "json_extract(m.data, '$.role')"
        owned = '(s.fork_session_id IS NULL OR m.time_created >= s.time_created)' if v2 else '1'
        columns = {r[1] for r in con.execute("PRAGMA table_info('session_message')")} if v2 else set()
        has_seq = 'seq' in columns
        order = 'm.seq, m.id' if has_seq else 'm.time_created, m.id'
        generated = ('EXISTS (SELECT 1 FROM part AS p WHERE p.message_id = m.id AND p.session_id = m.session_id '
                     "AND (json_extract(p.data, '$.type') = 'compaction' OR json_extract(p.data, '$.metadata.compaction_continue') = 1))"
                     if not v2 and 'part' in tables else '0')
        user_files = ("coalesce((SELECT sum(CASE WHEN json_extract(f.value, '$.mime') LIKE 'image/%' THEN 6000 "
                      "ELSE coalesce(length(CAST(json_extract(f.value, '$.data') AS BLOB)), 0) END) "
                      "FROM json_each(m.data, '$.files') AS f WHERE f.type = 'object'), 0)")
        text_bytes = (
            "CASE WHEN m.type = 'compaction' THEN " + opencode_bytes('m.data', '$.summary') +
            " WHEN m.type = 'user' THEN coalesce(" + opencode_bytes('m.data', '$.text') + ", 0) + " + user_files +
            " WHEN m.type <> 'assistant' THEN " + opencode_bytes('m.data', '$.text') + " END"
            if v2 else opencode_bytes('m.data', '$.system')
        )
        model_id = '$.model.id' if v2 else '$.modelID'
        provider_id = '$.model.providerID' if v2 else '$.providerID'
        rows_sql = f"""
            SELECT m.id AS id, m.time_created AS at, {role} AS role, {owned} AS owned, {text_bytes} AS textBytes,
                   {'m.seq' if has_seq else 'NULL'} AS seq,
                   CASE WHEN {role} = 'system' THEN json_extract(m.data, '$.metadata.notice') END AS notice,
                   CASE WHEN {role} = 'user' THEN {generated} ELSE 0 END AS generated,
                   json_extract(m.data, '$.status') AS status,
                   json_extract(m.data, '$.summary') = 1 AS summary,
                   json_extract(m.data, '$.time.completed') AS completed,
                   json_extract(m.data, '$.error') IS NOT NULL AS failed,
                   json_extract(m.data, '$.tokens.input') AS input,
                   json_extract(m.data, '$.tokens.cache.read') AS cacheRead,
                   json_extract(m.data, '$.tokens.cache.write') AS cacheWrite,
                   json_extract(m.data, '{model_id}') AS modelId,
                   json_extract(m.data, '{provider_id}') AS providerId
            FROM {source} WHERE m.session_id = ?
            AND {role} IN ('user', 'assistant', 'compaction', 'system', 'synthetic')
            ORDER BY {order}
        """
        rows = []
        for r in con.execute(rows_sql, (session_id,)):
            rows.append({
                'id': r['id'], 'at': r['at'], 'role': r['role'], 'owned': bool(r['owned']),
                'textBytes': r['textBytes'], 'seq': r['seq'], 'notice': r['notice'],
                'generated': bool(r['generated']), 'status': r['status'], 'summary': bool(r['summary']),
                'completed': r['completed'], 'failed': bool(r['failed']), 'input': r['input'],
                'cacheRead': r['cacheRead'], 'cacheWrite': r['cacheWrite'], 'modelId': r['modelId'],
                'providerId': r['providerId'],
            })
        baseline = None
        if has_seq and 'instruction_state' in tables and 'instruction_blob' in tables:
            baseline_row = con.execute("""
                SELECT s.epoch_start AS epoch,
                       total(CASE WHEN v.key IN ('core/instructions', 'core/cwd-instructions') AND node.key = 'content'
                                  THEN length(CAST(node.atom AS BLOB)) END) AS instructionFiles,
                       total(CASE WHEN v.key = 'core/codemode' AND node.key = 'line' AND node.path LIKE '$.namespaces[%].entries[%]'
                                  THEN length(CAST(node.atom AS BLOB)) END) AS toolCatalog,
                       total(CASE WHEN (v.key = 'core/agent' AND node.fullkey = '$.active')
                                    OR (v.key = 'core/environment' AND node.fullkey = '$')
                                    OR (v.key = 'core/date' AND node.fullkey = '$')
                                    OR (v.key = 'core/skill-guidance' AND node.type = 'text')
                                    OR (v.key NOT IN ('core/instructions', 'core/cwd-instructions', 'core/codemode', 'core/agent', 'core/environment', 'core/date', 'core/skill-guidance') AND node.fullkey = '$')
                                  THEN length(CAST(node.atom AS BLOB)) END) AS injected
                FROM instruction_state AS s
                LEFT JOIN json_each(CASE WHEN json_valid(s.initial_values) THEN s.initial_values END) AS v
                LEFT JOIN instruction_blob AS b ON b.hash = v.value
                LEFT JOIN json_tree(CASE WHEN json_valid(b.value) THEN b.value END) AS node ON node.type = 'text'
                WHERE s.session_id = ?
                GROUP BY s.epoch_start
            """, (session_id,)).fetchone()
            if baseline_row:
                baseline = {
                    'epoch': baseline_row['epoch'],
                    'instructionFiles': baseline_row['instructionFiles'] or 0,
                    'toolCatalog': baseline_row['toolCatalog'] or 0,
                    'injected': baseline_row['injected'] or 0,
                }
        parts = {}
        has_parts = v2 or 'part' in tables
        if has_parts:
            if v2:
                inline = ("SELECT m.id AS message_id, c.value AS data, json_extract(c.value, '$.type') AS type "
                          "FROM session_message AS m, json_each(m.data, '$.content') AS c "
                          "WHERE m.session_id = ? AND c.type = 'object'")
                stored = ("UNION ALL SELECT message_id, data, type FROM session_part WHERE session_id = ?"
                          if 'session_part' in tables else '')
                p_source = inline + ' ' + stored
                p_params = (session_id, session_id) if 'session_part' in tables else (session_id,)
            else:
                p_source = "SELECT message_id, data, json_extract(data, '$.type') AS type FROM part WHERE session_id = ?"
                p_params = (session_id,)
            text_b = opencode_bytes('p.data', '$.text')
            output_b = opencode_bytes('p.data', '$.state.output')
            input_b = opencode_bytes('p.data', '$.state.input')
            error_b = opencode_bytes('p.data', '$.state.error')
            tool_text = (f"coalesce((SELECT sum({opencode_bytes('c.value', '$.text')}) FROM json_each(p.data, '$.state.content') AS c "
                         f"WHERE c.type = 'object'), {output_b})" if v2 else output_b)
            parts_sql = f"""
                SELECT message_id,
                       total(CASE WHEN type = 'text' AND NOT synthetic AND NOT ignored THEN {text_b} END) AS text,
                       total(CASE WHEN type = 'text' AND synthetic AND NOT ignored THEN {text_b} END) AS synthetic,
                       total(CASE WHEN type = 'tool' AND json_extract(p.data, '$.state.status') = 'completed'
                                  THEN coalesce({tool_text}, 0) + coalesce({input_b}, 0)
                                  WHEN type = 'tool' AND json_extract(p.data, '$.state.status') = 'error'
                                  THEN coalesce({error_b}, 0) + coalesce({input_b}, 0) END) AS tools
                FROM (SELECT *, coalesce(json_extract(data, '$.synthetic'), 0) AS synthetic,
                              coalesce(json_extract(data, '$.ignored'), 0) AS ignored
                      FROM ({p_source})) AS p
                GROUP BY message_id
            """
            for r in con.execute(parts_sql, p_params):
                parts[r['message_id']] = {'text': r['text'] or 0, 'synthetic': r['synthetic'] or 0, 'tools': r['tools'] or 0}
        if v2:
            t_source = ("session_message AS m JOIN session_v2 AS s ON s.id = m.session_id "
                        "WHERE m.type = 'assistant' AND (s.fork_session_id IS NULL OR m.time_created >= s.time_created)")
        elif 'message' in tables and 'session' in tables:
            t_source = "message AS m WHERE json_extract(m.data, '$.role') = 'assistant'"
        else:
            t_source = None
        timing = []
        if t_source:
            t_sql = f"""
                SELECT m.id AS id, m.time_created AS started,
                       json_extract(m.data, '$.time.firstToken') AS first,
                       json_extract(m.data, '$.time.streamed') AS streamed,
                       json_extract(m.data, '$.time.completed') AS completed,
                       json_extract(m.data, '$.tokens.output') AS output,
                       json_extract(m.data, '$.tokens.reasoning') AS reasoning
                FROM {t_source} AND m.session_id = ?
                  AND json_extract(m.data, '$.error') IS NULL
                ORDER BY m.time_created
            """
            for r in con.execute(t_sql, (session_id,)):
                timing.append({
                    'id': r['id'], 'started': r['started'], 'first': r['first'], 'streamed': r['streamed'],
                    'completed': r['completed'], 'output': r['output'], 'reasoning': r['reasoning'],
                })
        w((RS + 'D\t').encode())
        emit({'path': path, 'v2': v2, 'rows': rows, 'baseline': baseline, 'parts': parts, 'timing': timing})
    finally:
        try:
            con.close()
        except Exception:
            pass

def b64(value):
    return base64.b64encode(bytes(value)).decode('ascii') if value is not None else None

def antigravity(path):
    con = sqlite3.connect('file:' + quote(path) + '?mode=ro', uri=True, timeout=2)
    def emit_d(obj):
        w((RS + 'D\t').encode())
        emit(obj)
    try:
        con.execute('PRAGMA busy_timeout = 200')
        con.execute('PRAGMA trusted_schema = OFF')
        tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        if 'gen_metadata' not in tables:
            raise ValueError('unsupported Antigravity database')
        meta = None
        if 'trajectory_metadata_blob' in tables:
            row = con.execute("SELECT data FROM trajectory_metadata_blob WHERE id = 'main' AND length(data) <= 4194304").fetchone()
            if row:
                meta = b64(row[0])
        try:
            mtime = os.stat(path).st_mtime * 1000.0
        except OSError:
            mtime = None
        emit_d({'k': 'm', 'm': meta, 'time': mtime})
        for idx, data in con.execute("SELECT idx, CASE WHEN length(data) <= 4194304 THEN data END AS data FROM gen_metadata ORDER BY idx"):
            if data is not None:
                emit_d({'k': 'g', 'i': idx, 'd': b64(data)})
        cols = {r[1] for r in con.execute("PRAGMA table_info('steps')")} if 'steps' in tables else set()
        has_ty = 'step_type' in cols
        has_st = 'status' in cols
        emit_d({'k': 'meta', 'hasStepType': has_ty, 'hasStatus': has_st})
        if 'steps' in tables:
            ty = 'step_type' if has_ty else 'NULL'
            st = 'status' if has_st else 'NULL'
            for r in con.execute(f"SELECT idx, {ty} AS step_type, {st} AS status, CASE WHEN length(metadata) <= 4194304 THEN metadata END AS metadata FROM steps ORDER BY idx"):
                emit_d({'k': 's', 'i': r[0], 'ty': r[1], 'st': r[2], 'd': b64(r[3]) if r[3] is not None else None})
    finally:
        try:
            con.close()
        except Exception:
            pass

for line in sys.stdin.read().split('\n'):
    if not line:
        continue
    parts = line.split('\t', 2)
    if len(parts) != 3:
        continue
    kind, session_id, path = parts
    try:
        if kind == 'claude':
            claude(path, session_id)
        elif kind == 'codex':
            codex(path, session_id)
        elif kind == 'opencode':
            opencode(path, session_id)
        elif kind == 'antigravity':
            antigravity(path)
    except Exception as exc:
        w((RS + 'X\t' + (kind or '') + '\t' + (path or '') + '\t' + str(exc).replace('\n', ' ') + '\n').encode('utf-8', 'surrogatepass'))
w((RS + 'E\n').encode())
`;

const TITLE_PY = String.raw`
import json, os, re, sqlite3, sys
from urllib.parse import quote
RS = '\x1e'
w = sys.stdout.buffer.write

def emit(provider, session_id, title):
    w((RS + 'D\t' + json.dumps({'provider': provider, 'id': session_id, 'title': title}, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8', 'surrogatepass'))

def clean(value):
    if not isinstance(value, str):
        return ''
    return ' '.join(value.split()).strip()[:200]

def truncate_preview(value):
    text = clean(value)
    if len(text) <= 20:
        return text
    return text[:19].rstrip() + '…'

def claude_title(path, session_id):
    if not path:
        return ''
    index = os.path.join(os.path.dirname(path), 'sessions-index.json')
    try:
        with open(index, 'r', encoding='utf-8') as f:
            data = json.load(f)
        entries = data.get('entries') if isinstance(data, dict) else None
        title = ''
        for row in entries if isinstance(entries, list) else []:
            if isinstance(row, dict) and row.get('sessionId') == session_id:
                found = clean(row.get('customTitle') or row.get('summary') or '')
                if found:
                    title = found
        if title:
            return title
    except Exception:
        pass
    custom = ''
    summary = ''
    first = ''
    try:
        with open(path, 'rb') as f:
            for raw in f:
                if not any(mark in raw for mark in (b'"custom-title"', b'"summary"', b'"user"')):
                    continue
                try:
                    row = json.loads(raw.decode('utf-8', 'replace'))
                except ValueError:
                    continue
                if not isinstance(row, dict):
                    continue
                if row.get('sessionId') and row.get('sessionId') != session_id:
                    continue
                kind = row.get('type')
                if kind == 'custom-title':
                    found = clean(row.get('customTitle'))
                    if found:
                        custom = found
                elif kind == 'summary':
                    found = clean(row.get('summary'))
                    if found:
                        summary = found
                elif not first and kind == 'user' and not row.get('isMeta') and not row.get('isCompactSummary') \
                        and not row.get('isVisibleInTranscriptOnly') and not row.get('isSidechain'):
                    message = row.get('message') if isinstance(row.get('message'), dict) else {}
                    content = message.get('content')
                    prompt = ''
                    if isinstance(content, str):
                        prompt = clean(content)
                    elif isinstance(content, list) and not any(isinstance(block, dict) and block.get('type') == 'tool_result' for block in content):
                        for block in content:
                            if isinstance(block, dict) and block.get('type') == 'text':
                                found = clean(block.get('text'))
                                if found:
                                    prompt = found
                                    break
                    if prompt:
                        first = truncate_preview(prompt)
    except Exception:
        pass
    return custom or summary or first or ''

def codex_titles(ids):
    if not ids:
        return {}
    home = os.environ.get('CODEX_HOME') or os.path.join(os.environ.get('HOME') or os.path.expanduser('~'), '.codex')
    candidates = []
    try:
        for name in os.listdir(home):
            match = re.match(r'^state_(\d+)\.sqlite$', name)
            if match:
                candidates.append((int(match.group(1)), os.path.join(home, name)))
    except OSError:
        return {}
    candidates.sort(reverse=True)
    out = {}
    for _, path in candidates:
        try:
            con = sqlite3.connect('file:' + quote(path) + '?mode=ro', uri=True, timeout=2)
            try:
                columns = {row[1] for row in con.execute('PRAGMA table_info(threads)')}
                if 'id' not in columns:
                    continue
                if 'name' in columns and 'title' in columns:
                    expr = "coalesce(nullif(trim(name), ''), title)"
                elif 'title' in columns:
                    expr = 'title'
                elif 'name' in columns:
                    expr = "nullif(trim(name), '')"
                else:
                    break
                placeholders = ','.join('?' for _ in ids)
                for row in con.execute('SELECT id, ' + expr + ' AS title FROM threads WHERE id IN (' + placeholders + ')', tuple(ids)):
                    found = clean(row[1])
                    if row[0] in ids and found and row[0] not in out:
                        out[row[0]] = found
            finally:
                con.close()
            break
        except Exception:
            continue
    return out

claude_jobs = []
codex_ids = []
for line in sys.stdin.read().split('\n'):
    if not line:
        continue
    parts = line.split('\t', 2)
    if len(parts) < 2:
        continue
    kind, session_id = parts[0], parts[1]
    path = parts[2] if len(parts) > 2 else ''
    if kind == 'claude':
        claude_jobs.append((session_id, path))
    elif kind == 'codex':
        codex_ids.append(session_id)

if codex_ids:
    unique_ids = list(dict.fromkeys(codex_ids))
    found = codex_titles(unique_ids)
    for session_id in unique_ids:
        title = found.get(session_id)
        if title:
            emit('codex', session_id, title)

for session_id, path in claude_jobs:
    try:
        title = claude_title(path, session_id)
        if title:
            emit('claude', session_id, title)
    except Exception:
        pass

w((RS + 'E\n').encode())
`;

function shq(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

export function titleScript(jobs) {
  const safe = (Array.isArray(jobs) ? jobs : []).filter((job) =>
    job && (job.provider === 'claude' || job.provider === 'codex') && typeof job.id === 'string'
    && !job.id.includes('\n') && !String(job.path ?? '').includes('\n'));
  const lines = [
    'LC_ALL=C; export LC_ALL',
    `PYP=${shq(TITLE_PY)}`,
    "if command -v python3 >/dev/null 2>&1 && python3 -c 'import sys' >/dev/null 2>&1; then PY=python3",
    "elif command -v python >/dev/null 2>&1 && python -c 'import sys' >/dev/null 2>&1; then PY=python",
    'else',
    "  printf 'remote session titles need python3 on this host\\n' >&2",
    '  exit 3',
    'fi',
    "\"$PY\" -c \"$PYP\" <<'__USAGE_TITLES__'",
    ...safe.map((job) => `${job.provider}\t${job.id}\t${job.path ?? ''}`),
    '__USAGE_TITLES__',
  ];
  return `${lines.join('\n')}\n`;
}

export function parseTitleOutput(text) {
  const titles = new Map();
  let complete = false;
  for (const raw of String(text ?? '').split('\n')) {
    if (!raw.startsWith(RS)) continue;
    if (raw.startsWith(`${RS}D\t`)) {
      try {
        const row = JSON.parse(raw.slice(3));
        if (row && (row.provider === 'claude' || row.provider === 'codex')
            && typeof row.id === 'string' && typeof row.title === 'string' && row.title.trim()) {
          const key = `${row.provider}\u0000${row.id}`;
          if (!titles.has(key)) titles.set(key, row.title);
        }
      } catch {}
    } else if (raw === `${RS}E`) complete = true;
  }
  if (!complete) throw new Error('the SSH host closed before sending session titles');
  return titles;
}

export function detailScript(jobs) {
  const safe = (Array.isArray(jobs) ? jobs : []).filter((job) =>
    job && typeof job.provider === 'string' && typeof job.id === 'string' && typeof job.path === 'string'
    && !job.path.includes('\n') && !job.id.includes('\n'));
  const lines = [
    'LC_ALL=C; export LC_ALL',
    `PYP=${shq(DETAIL_PY)}`,
    "if command -v python3 >/dev/null 2>&1 && python3 -c 'import sys' >/dev/null 2>&1; then PY=python3",
    "elif command -v python >/dev/null 2>&1 && python -c 'import sys' >/dev/null 2>&1; then PY=python",
    'else',
    "  printf 'remote session details need python3 on this host\\n' >&2",
    '  exit 3',
    'fi',
    "\"$PY\" -c \"$PYP\" <<'__USAGE_DETAIL__'",
    ...safe.map((job) => `${job.provider}\t${job.id}\t${job.path}`),
    '__USAGE_DETAIL__',
  ];
  return `${lines.join('\n')}\n`;
}

function decodeBlob(value) {
  return typeof value === 'string' && value !== '' ? Buffer.from(value, 'base64') : null;
}

export function parseDetailOutput(provider, text, { id = '', version = '' } = {}) {
  const lines = String(text ?? '').split('\n');
  let complete = false;
  const errors = [];
  if (provider === 'claude' || provider === 'codex') {
    const files = [];
    let current = null;
    for (const raw of lines) {
      if (!raw) continue;
      if (raw.startsWith(RS)) {
        if (raw.startsWith(`${RS}F\t`)) {
          current = { path: raw.slice(3), rows: [] };
          files.push(current);
        } else if (raw.startsWith(`${RS}X\t`)) {
          const parts = raw.slice(3).split('\t');
          errors.push(parts[parts.length - 1] || 'remote detail read failed');
        } else if (raw === `${RS}E`) complete = true;
        continue;
      }
      if (!current) continue;
      try {
        const row = JSON.parse(raw);
        if (row && typeof row === 'object') current.rows.push(row);
      } catch {
        // A cut-off row is ignored; the complete marker below decides whether the reply is usable.
      }
    }
    if (!complete) throw new Error('the SSH host closed before sending session details');
    if (!files.length && errors.length) throw new Error(errors[0]);
    return { provider, id, version, files };
  }
  if (provider === 'opencode') {
    const dbs = [];
    for (const raw of lines) {
      if (!raw.startsWith(RS)) continue;
      if (raw.startsWith(`${RS}D\t`)) {
        try {
          const value = JSON.parse(raw.slice(3));
          if (value && typeof value === 'object') dbs.push(value);
        } catch {}
      } else if (raw.startsWith(`${RS}X\t`)) {
        const parts = raw.slice(3).split('\t');
        errors.push(parts[parts.length - 1] || 'remote detail read failed');
      } else if (raw === `${RS}E`) complete = true;
    }
    if (!complete) throw new Error('the SSH host closed before sending session details');
    if (!dbs.length && errors.length) throw new Error(errors[0]);
    return { provider, id, version, dbs };
  }
  if (provider === 'antigravity') {
    let metadata = null;
    let time = null;
    let hasStepType = false;
    let hasStatus = false;
    const gens = [];
    const steps = [];
    for (const raw of lines) {
      if (!raw.startsWith(RS)) continue;
      if (raw.startsWith(`${RS}D\t`)) {
        let row;
        try { row = JSON.parse(raw.slice(3)); } catch { continue; }
        if (!row || typeof row !== 'object') continue;
        if (row.k === 'm') {
          metadata = decodeBlob(row.m);
          time = typeof row.time === 'number' && Number.isFinite(row.time) ? row.time : null;
        } else if (row.k === 'g') {
          const data = decodeBlob(row.d);
          if (data) gens.push({ idx: row.i, data });
        } else if (row.k === 's') {
          steps.push({
            idx: row.i,
            step_type: row.ty ?? null,
            status: row.st ?? null,
            metadata: decodeBlob(row.d),
          });
        } else if (row.k === 'meta') {
          hasStepType = Boolean(row.hasStepType);
          hasStatus = Boolean(row.hasStatus);
        }
      } else if (raw.startsWith(`${RS}X\t`)) {
        const parts = raw.slice(3).split('\t');
        errors.push(parts[parts.length - 1] || 'remote detail read failed');
      } else if (raw === `${RS}E`) complete = true;
    }
    if (!complete) throw new Error('the SSH host closed before sending session details');
    if (!gens.length && !steps.length && errors.length) throw new Error(errors[0]);
    return { provider, id, version, metadata, time, hasStepType, hasStatus, gens, steps };
  }
  throw new Error(`unsupported remote detail provider: ${provider}`);
}
