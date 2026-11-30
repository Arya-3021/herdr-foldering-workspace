#!/usr/bin/env python3
"""Read Claude teammate activity without sending input or changing agent files."""
import json
from pathlib import Path
import re
import subprocess
import sys
import time

HOME = Path.home()
CLAUDE = HOME / '.claude'


def read(path, default=None):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return default


def tail_state(path):
    try:
        with path.open('rb') as stream:
            size = path.stat().st_size
            stream.seek(max(0, size-65536))
            if size > 65536:
                stream.readline()
            lines = stream.readlines()
        for line in reversed(lines):
            try:
                row = json.loads(line)
            except ValueError:
                continue
            kind, message = row.get('type'), row.get('message', {})
            if kind == 'api-request':
                return 'working'
            if kind == 'assistant' and isinstance(message, dict):
                return 'idle' if message.get('stop_reason') == 'end_turn' else 'working'
            if kind == 'user':
                return 'working'
    except OSError:
        pass
    return 'unknown'


def workflow_name(run, session_dir):
    # The Workflow tool saves its script as <name>-<run id>.js. A resumed run reuses
    # an earlier script, so fall back to the newest script of the same conversation.
    scripts = session_dir/'workflows'/'scripts'
    exact = list(scripts.glob(f'*-{run.name}.js'))
    pool = exact or sorted(scripts.glob('*-wf_*.js'), key=lambda p: p.stat().st_mtime, reverse=True)
    for script in pool:
        name = re.sub(r'-wf_[^-]+-[^-]+\.js$', '', script.name)
        if name:
            return name
    return '워크플로'


def workflow_rows(directory, ctx):
    # Workflow agents live one folder deeper: subagents/workflows/<run id>/agent-*.jsonl,
    # and the run's journal.jsonl records when each agent started and returned.
    rows, now = [], time.time()
    runs = sorted((directory/'workflows').glob('wf_*'), key=lambda p: p.stat().st_mtime, reverse=True)[:3]
    for run in runs:
        journal = run/'journal.jsonl'
        if not journal.exists() or now-journal.stat().st_mtime > 6*3600:
            continue
        started, finished = {}, set()
        try:
            lines = journal.read_text(errors='replace').splitlines()
        except OSError:
            continue
        for line in lines:
            try:
                event = json.loads(line)
            except ValueError:
                continue
            agent = event.get('agentId')
            if not agent:
                continue
            if event.get('type') == 'started':
                started[agent] = event.get('label') or ''
            else:
                finished.add(agent)
        name = workflow_name(run, directory.parent)
        for agent, label in started.items():
            log = run/f'agent-{agent}.jsonl'
            # A stopped run leaves started agents without a result; drop logs quiet for 15 minutes.
            if agent in finished or not log.exists() or now-log.stat().st_mtime > 900:
                continue
            rows.append({'id':ctx['terminal']+'/'+run.name+'/'+agent,
                         'name':f'{label} · {name}' if label else name, 'label':f'{name} · {label}' if label else name,
                         'status':'working', 'updated':int(log.stat().st_mtime*1000),
                         'space':ctx['space'], 'pane':ctx['pane'], 'parent':ctx['title']})
    return rows


def collect(contexts):
    proc = {}
    for line in subprocess.check_output(['ps', '-axo', 'pid=,ppid='], text=True).splitlines():
        fields = line.split()
        if len(fields) == 2:
            proc[int(fields[0])] = int(fields[1])
    sessions = [v for p in (CLAUDE/'sessions').glob('*.json') if isinstance(v := read(p), dict)]
    rows = []
    for ctx in contexts:
        if '/' in ctx['terminal']:
            continue
        argv = ctx.get('argv') or []
        sid = argv[-1] if 'wait' in argv and re.fullmatch(r'[a-f0-9-]{36}', str(argv[-1])) else None
        if not sid:
            for session in sessions:
                pid, seen = session.get('pid'), set()
                while pid and pid not in seen:
                    if pid == ctx.get('pid'):
                        sid = session.get('sessionId') or session.get('session_id')
                        break
                    seen.add(pid)
                    pid = proc.get(pid)
                if sid:
                    break
        if not sid or not re.fullmatch(r'[a-f0-9-]{36}', sid):
            continue
        team = read(CLAUDE/'teams'/('session-'+sid[:8])/'config.json', {})
        members = {m['name']:m for m in team.get('members', []) if m.get('name') != 'team-lead'}
        state = read(CLAUDE/'jobs'/sid[:8]/'state.json', {})
        fan = [item for item in state.get('fan', []) if item.get('kind') == 'agent']
        for directory in (CLAUDE/'projects').glob(f'*/{sid}/subagents'):
            rows.extend(workflow_rows(directory, ctx))
            files = sorted(directory.glob('*.meta.json'), key=lambda p:p.stat().st_mtime, reverse=True)[:40]
            for meta in files:
                value = read(meta, {})
                name = value.get('name') or value.get('agentType') or '서브에이전트'
                if value.get('taskKind') == 'in_process_teammate' and name not in members:
                    continue
                log = meta.with_name(meta.name.replace('.meta.json', '.jsonl'))
                if not log.exists():
                    continue
                label = value.get('description') or name
                item = next((item for item in fan if item.get('label') == label), {})
                # Short-lived generic agents can leave an unfinished API record
                # behind. Only keep stale ones when the parent's live task list
                # still identifies them; teammates are identified by membership.
                if value.get('taskKind') != 'in_process_teammate' and not item and time.time()-log.stat().st_mtime > 300:
                    continue
                status = tail_state(log)
                if 'doneAt' in item:
                    # Claude uses zero for a teammate waiting for its next turn.
                    status = 'done' if (item.get('doneAt') or 0) > 0 else 'idle'
                elif item:
                    status = 'working'
                rows.append({'id':ctx['terminal']+'/'+meta.stem, 'name':name, 'label':label,
                             'status':status, 'updated':int(log.stat().st_mtime*1000),
                             'space':ctx['space'], 'pane':ctx['pane'], 'parent':ctx['title']})
    order = {'blocked':0, 'working':1, 'unknown':2, 'idle':3, 'done':4}
    return sorted(rows, key=lambda row:(order.get(row['status'],5),-row['updated']))[:100]


if __name__ == '__main__':
    print(json.dumps(collect(json.loads(sys.argv[1])), ensure_ascii=False))
