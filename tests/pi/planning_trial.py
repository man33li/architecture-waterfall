"""Real Pi dialogs, scoped deferral, corrections and an opt-in fresh build. Local transport only."""
import json
from pathlib import Path
import tempfile

from journey_trial import CHECK, PACKAGE, PLAN, SOURCE, STATUS, SYNTAX, Provider, TrialServer, run, text
from worker_trial import PACKAGE as SUBAGENTS


IDEA = 'Help me plan a greeting utility. Also fix the separate help text.'
DISCUSSION = {
    'topic': 'Greeting behavior',
    'questions': [
        {'id':'channel', 'question':'Where will it run?', 'why':'Sets the entry point', 'recommendation':'Terminal'},
        {'id':'name', 'question':'How is a name given?', 'why':'Affects automation', 'after':['channel'],
         'recommendation':'Positional argument'},
        {'id':'audience', 'question':'Whom do we greet?', 'why':'Changes the voice'},
    ],
}
BRIEF = {'journey':'A visitor runs greet Ada and sees Hello Ada.',
         'terms':[{'term':'Visitor','meaning':'Person at the terminal'}],
         'constraints':['Offline only'], 'readiness':'Self-check: verify a name with spaces.'}
CORRECTION = 'No color please'
PAUSED = 'Help fixed; name input still undecided.'
AGREED = 'The greeting brief is agreed.'
FINAL = 'Greeting shipped from a fresh session.'


def planning(project):
    messages = yield
    assert IDEA in text(messages[-1])
    first = json.loads((yield 'aw_discuss', DISCUSSION))
    assert first['answers'] == [{'id':'channel','answer':'Terminal'}, {'id':'audience','answer':'Visitors'}], first
    assert first['ready'] == ['name'] and first['phase'] == 'Plan', first
    wait = json.loads((yield 'aw_discuss', {}))
    assert wait['ready'] == ['name'] and 'Deferred' in wait['interaction'], wait
    assert 'Deferred' in (yield 'aw_discuss', {})
    assert 'brief' in (yield 'aw_plan', PLAN)
    yield 'write', {'path':'help.txt', 'content':'Show help\n'}
    assert (project/'help.txt').read_text() == 'Show help\n' and not (project/'greet.sh').exists()
    messages = yield PAUSED
    assert 'Resume' in text(messages[-1])
    ready = json.loads((yield 'aw_discuss', {}))
    assert ready['answers'] == [{'id':'name','answer':'Positional argument'}] and ready['open'] == 0, ready
    change = json.loads((yield 'aw_plan', {**PLAN, 'brief':BRIEF}))
    assert change['correction'] == CORRECTION and change['phase'] == 'Plan', change
    agreed = json.loads((yield 'aw_plan', {**PLAN, 'brief':{**BRIEF,'avoid':['Color escapes']},
        'intent':'deliver','builders':{'write':['src/'],'create':['src/']}}))
    assert 'saved' in agreed['builders'],agreed
    assert agreed['planning'] == 'agreed' and agreed['phase'] == 'Build' and not agreed['passed'], agreed
    assert not (project/'greet.sh').exists()
    messages = yield AGREED
    assert f"run {first['run']} revision {agreed['revision']}" in text(messages[-1]), messages[-1]
    context = '\n'.join(text(m) for m in messages if m['role'] == 'user')
    assert BRIEF['journey'] in context and 'Offline only' in context and 'Color escapes' in context, context
    assert IDEA not in context and CORRECTION not in context and 'Whom do we greet' not in context
    brief = json.loads((yield 'aw_progress', {'op':'brief'}))
    assert brief['brief']['avoid'] == ['Color escapes'] and 'discussion' not in brief, brief
    yield 'write', {'path':'greet.sh','content':SOURCE}
    for cmd, expected in [(SYNTAX,'syntax-ok'),(PACKAGE,'package-ok'),(CHECK,'greeting-ok')]:
        assert expected in (yield 'bash', {'command':cmd})
    state = json.loads((yield STATUS))
    assert state['run'] == first['run'] and state['phase'] == 'Proven' and state['passed'] == [0], state
    yield FINAL
    raise AssertionError('Unexpected model request after delivery')


def keyboard(enter, expect, press):
    enter(IDEA)
    expect('Where will it run?', 'Recommendation: Terminal', 'Use recommendation')
    press(b'\r')
    expect('Whom do we greet?', 'Give my own answer')
    press(b'\r')
    expect('Whom do we greet?', 'submit')
    enter('Visitors')
    expect('How is a name given?', 'Recommendation: Positional argument', 'Decide this later')
    press(b'\x1b')
    expect(PAUSED)
    enter('Resume the plan')
    expect('How is a name given?', 'Use recommendation')
    press(b'\r')
    expect('Product brief', 'Greet Ada by name', 'Request changes', 'Agree to these product terms')
    press(b'\r')
    expect('What should change in this brief?')
    enter(CORRECTION)
    expect('Avoid: Color escapes', 'Agree to these product terms','Agree and save project builder access','src/','future sessions')
    press(b'\x1b[B\x1b[B\r')
    expect(AGREED)
    enter('/aw-records')
    expect('Product discussion', 'Person at the terminal', 'Color escapes')
    enter('/aw-build')
    expect(FINAL)
    enter('/aw-status')
    expect('Proven', 'Greet Ada by name')
    enter('/aw-trust')
    expect('Waterfall project authorization','Trusted Development','Read-only')
    press(b'\x1b[B\r')
    expect('Workspace saved: Trusted Development')


def setup(root,env):
    (root/'lanes').mkdir(mode=0o700)
    package=Path(env['PI_CODING_AGENT_DIR'])/'npm/node_modules/pi-subagents'
    package.parent.mkdir(parents=True)
    package.symlink_to(SUBAGENTS,target_is_directory=True)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='aw-plan-') as tmp, TrialServer(('127.0.0.1', 0), Provider) as fixture:
        run(Path(tmp).resolve(),fixture,planning,keyboard,setup)
    print('Pi PTY: ready choices, typed answer, defer and independent edit, correction, agreed brief, fresh delivery and actual packaged greeting passed.')
