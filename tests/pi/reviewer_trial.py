"""Exercise scoped Pi review with project recall and optional Blackhole compaction."""
import argparse
import json
from pathlib import Path
import re
import threading
import time

from worker_trial import AGENT, Fixture, RULE, SHARED, main, require, text


PRIVATE = 'owner-only-recall-canary'


class Review(Fixture):
    def __init__(self):
        super().__init__()
        self.reviewed = threading.Event()
        self.recalled = False

    def answer(self, request):
        tools = {t['function']['name'] for t in request.get('tools', [])}
        messages = request['messages']
        if 'aw_plan' in tools:
            require('aw_recall' in tools, 'main lost project recall')
            if self.blackhole:
                require('recall' in tools, 'Blackhole recall not available alongside project recall')
            self.recalled |= any(m['role'] == 'user' and PRIVATE in text(m) for m in messages)
            return super().answer(request)

        require(not any(PRIVATE in text(m) for m in messages), 'reviewer inherited private parent memory')
        require('read' in tools and not tools.intersection({'write', 'edit', 'bash', 'builder_write',
                'aw_remember', 'aw_recall', 'aw_inspect', 'codemode', 'subagent'}), 'reviewer received capabilities outside its role')
        last = messages[-1]
        if last['role'] == 'user':
            return 'read_contract', 'read', {'path': SHARED}
        require(last['role'] == 'tool' and RULE.strip() in text(last), 'reviewer could not read the assigned contract')
        self.reviewed.set()
        self.events.put({'type': 'reviewed'})
        return None


def prepare(root, _repo, env, fixture):
    agent = Path(env['PI_CODING_AGENT_DIR'])
    profile, count = re.subn(r'^model: .*$', 'model: fixture/fixture',
                             (AGENT / 'agents/sol.md').read_text(), flags=re.M)
    require(count == 1, 'could not isolate reviewer model')
    (agent / 'agents/sol.md').write_text(profile)
    if fixture.blackhole:
        module = AGENT / 'npm/node_modules/pi-blackhole/dist/index.js'
        (agent / 'extensions/blackhole.js').write_text(f'export {{default}} from {json.dumps(str(module))};')
        config = agent / 'pi-blackhole/pi-blackhole-config.json'
        config.parent.mkdir()
        config.write_text(json.dumps({'memory': False, 'subagentMemory': 'off',
                                      'compaction': 'auto', 'compactionEngine': 'blackhole'}))


def exercise(rpc, _lanes):
    rpc.tool('aw_remember', key='billing.scope', fact=PRIVATE, why='Operator context',
             revisit='After the migration', files=[SHARED])
    rpc.tool('aw_recall', query='billing')
    require(rpc.fixture.recalled, 'no source-bound project note reached main')
    args = {'agent': rpc.fixture.profile, 'async': True, 'task': f'Independently inspect rounding in {SHARED}'}
    rpc.tool('subagent', **args, context='fork', expected_error='fresh context')
    rpc.tool('subagent', **args, context='fresh', options={'agentScope':'project'}, expected_error='reviewer options')
    rpc.tool('subagent', **args)
    deadline = time.monotonic() + 25
    while not rpc.fixture.reviewed.is_set():
        rpc.receive(deadline, 'reviewer read')
    print('Fresh read-only reviewer read the contract, not private parent memory; fork and profile override rejected.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--with-blackhole', action='store_true')
    parser.add_argument('--critic', action='store_true')
    options = parser.parse_args()
    Review.profile = 'workflow-critic' if options.critic else 'sol'
    Review.blackhole = options.with_blackhole
    main(Review, exercise, prepare)
