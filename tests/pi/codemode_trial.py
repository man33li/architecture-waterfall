"""AW_BINARY=/absolute/path/to/aw python3 -B tests/pi/codemode_trial.py"""
import json
import os
from pathlib import Path
import subprocess
import tempfile

from journey_trial import (CHECK, PACKAGE, PLAN, PROMPT, SOURCE, Provider, TrialServer,
                           configure, session, text)


BASE = Path.home() / '.local/share/pi-architecture-waterfall/releases/efficiency-352525baaf-5eOCZSMf'
PAUSED = 'The first greeting passed the direct check.'
RESUME = 'Review changed inputs and verify the greeting again.'
DONE = 'The rebuilt greeting passed after restart.'
FACT = 'Greeting takes a positional name, not a flag.'


def code(source):
    result = yield 'codemode', {'code': source}
    assert 'Script completed' in result and FACT not in result and SOURCE not in result, result
    return json.loads(result.split('Output:', 1)[1])


def journey():
    messages = yield
    assert PROMPT in text(messages[-1])
    assert any('tools.aw_inspect' in text(m) for m in messages if m['role'] == 'system')
    planned = json.loads((yield 'aw_plan', {**PLAN, 'steps': []}))
    run = planned['run']
    yield 'write', {'path': 'greet.sh', 'content': SOURCE}
    assert 'package-ok' in (yield 'bash', {'command': PACKAGE})
    yield 'aw_remember', {'key': 'greeting.cli', 'fact': FACT, 'why': 'Keep calls simple',
                          'revisit': 'When adding options', 'files': ['greet.sh']}

    # Try real forbidden calls, not just tool discovery. Even a successful nested
    # Bash execution of the exact check must leave the criterion outstanding.
    before = yield from code('const command = ' + json.dumps(CHECK) + ';\n' + '''
        const attempts = [
          () => tools.aw_progress({op:'blocked',reason:'nested'}),
          () => tools.aw_forget({key:'greeting.cli'}),
          () => tools.builder_policy({action:'inspect'}),
          () => tools.aw_inspect({include:['workers'],session:'foreign'}),
          () => tools.aw_inspect({include:['verification'],run:'foreign'}),
          () => tools.aw_inspect({include:['verification'],op:'approve'}),
          () => tools.aw_inspect({include:'verification'})
        ];
        for (const call of attempts) {
          try { await call(); } catch { continue; }
          throw Error('accepted a forbidden call');
        }
        const check = await tools.bash({command});
        const {verification:v,memory,workers,plans} = await tools.aw_inspect({
          include:['memory','verification','workers','plans'], query:'greeting'
        });
        const files = memory.notes.flatMap(n => n.files);
        const source = await tools.read({path:files[0]});
        return {exit:check.exit_code, ran:check.output.includes('greeting-ok'),
          source:source.includes('printf'), matching:plans.filter(p=>p.run===v.run).map(p=>p.goal),
          workers:workers.map(w=>w.worker), blocked:v.blocked, passed:v.passed,
          open:v.remaining.filter(c=>!c.manual).map(c=>c.outcome)};
    ''')
    assert before == {'exit': 0, 'ran': True, 'source': True, 'matching': [PLAN['goal']],
                      'workers': [], 'blocked': None, 'passed': [], 'open': PLAN['criteria']}, before
    assert 'greeting-ok' in (yield 'bash', {'command': CHECK})
    status = '''const {verification:v} = await tools.aw_inspect({include:['verification']});
                return [v.run,v.phase,v.passed,v.remaining.length];'''
    assert (yield from code(status)) == [run, 'Proven', [0], 0]

    messages = yield PAUSED
    assert RESUME in text(messages[-1])
    # Reopen the persisted Pi branch, never give the script an objective or a session ID.
    after = yield from code('''
        const {memory:m,workers,verification:v} = await tools.aw_inspect({
          include:['memory','workers','verification'], query:'greeting'
        });
        if (workers.some(w=>'reservation' in w || 'token' in w) || 'candidate' in v || 'receipts' in v)
          throw Error('private host data in inspection');
        return {run:v.run,phase:v.phase,passed:v.passed,open:v.remaining.map(c=>c.criterion),
          notes:m.notes.map(n=>n.key),stale:m.stale,
          drift:workers.filter(w=>w.drift.length).map(w=>[w.worker,w.drift])};
    ''')
    assert after == {'run': run, 'phase': 'Build', 'passed': [], 'open': [0],
                     'notes': [], 'stale': ['greeting.cli'], 'drift': [['local', ['greet.sh']]]}, after
    assert 'package-ok' in (yield 'bash', {'command': PACKAGE})
    assert 'greeting-ok' in (yield 'bash', {'command': CHECK})
    assert (yield from code(status)) == [run, 'Proven', [0], 0]
    yield DONE
    raise AssertionError('Unexpected model request after recheck')


def run(root, server):
    args, project, env = configure(root, server, efficiency_base=os.environ.get('AW_EFFICIENCY_BASE', BASE))
    sessions = root / 'sessions'
    args += ['--tools', '+codemode', '--session-dir', sessions]
    server.script = journey()
    next(server.script)

    def first(enter, expect, _press):
        enter(PROMPT)
        expect(PAUSED)

    def continued(enter, expect, _press):
        enter(RESUME)
        expect(DONE)

    session(args, project, env, server, first)
    saved, = sessions.glob('*.jsonl')
    with saved.open() as log:
        selected = json.loads(next(log))['id']

    # Real read reservations on the same input, only one belonging to the
    # resumed Pi session. Neither reservation grants authority to change it.
    def swarm(**payload):
        return json.loads(subprocess.check_output([root / 'runtime/bin/aw', 'swarm'],
                          env=env, cwd=project, input=json.dumps(payload), text=True, timeout=5))

    owners = []
    try:
        for identity, worker in [(selected, 'local'), ('another-session', 'foreign')]:
            claim = swarm(op='acquire', run=identity, worker=worker, read=['greet.sh'], write=[])
            owners.append(dict(run=identity, worker=worker, token=claim['token']))
        (project / 'greet.sh').write_text(SOURCE + '# upstream change during shutdown\n')
        del env['AW_MODE']
        session([*args, '--continue'], project, env, server, continued)
        assert (project / 'greet').read_bytes() == (project / 'greet.sh').read_bytes()
    finally:
        for owner in owners:
            swarm(op='release', **owner)
    print('Pi native codemode: chained filtered reads, session-scoped drift on --continue, '
          'nested mutation denied, nested Bash unproven, direct recheck Proven.')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='aw-codemode-') as tmp, TrialServer(('127.0.0.1', 0), Provider) as fixture:
        run(Path(tmp).resolve(), fixture)
