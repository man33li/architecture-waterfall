"""Prime Agent 0.10.5 kernel Python, AW_BINARY set; disposable configuration only."""
import asyncio
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import tomllib
from unittest.mock import patch

from rlm.mcp import _Generation

REPO = Path(__file__).resolve().parents[2]


async def exercise():
    with TemporaryDirectory(prefix='aw-prime-') as tmp, patch.dict(os.environ, {}):
        home = Path(tmp)
        project = home / 'sample app'
        project.mkdir()
        agent = home / 'profile'
        agent.mkdir(mode=0o700)
        (project / 'rules').write_text('Rate v1')
        binary = Path(os.environ['AW_BINARY']).resolve(strict=True)
        search = os.environ['PATH']
        os.environ.clear()
        os.environ.update(PATH=search, HOME=tmp, PRIME_AGENT_CODING_AGENT_DIR=str(agent),
                          PRIME_AGENT_DAEMON_SOCKET=str(home/'isolated.sock'), TMPDIR=tmp)
        subprocess.run([binary, '--root', project, 'remember', 'vat', 'Rate is fixed', 'Policy', 'Rate change', 'rules'], check=True)

        def config(kind):
            return subprocess.check_output(['node', REPO / 'bridge/server.mjs', '--binary', binary, '--project', project,
                                            '--print', kind], text=True, timeout=5)

        proposed = json.loads(config('prime-agent'))['mcpServers']['waterfall']
        subprocess.run(['prime-agent', 'mcp', 'add', 'waterfall', '--', proposed['command'], *proposed['args']],
                       cwd=project, check=True, timeout=8)
        entry = json.loads((agent / 'settings.json').read_text())['mcpServers']['waterfall']
        assert entry == proposed, entry
        # Exercise the installed kernel's stdio client, not the daemon or a model provider.
        generation = _Generation('waterfall', entry)
        try:
            await generation.open()
            assert 'include' in generation.tools['aw_inspect']['inputSchema']['properties']
            data = await generation.call('aw_inspect', {'include':['memory','verification'], 'query':'rate'})
            assert data['verification'] is None and data['memory']['notes'][0]['key']=='vat', data
            (project/'rules').write_text('Rate v2')
            stale = await generation.call('aw_inspect', {'include':['memory']})
            assert stale['memory']['stale']==['vat'] and not stale['memory']['notes'], stale
        finally:
            await generation.close()
        # Other clients receive their own format; spaces in paths must survive as single argv items.
        client = tomllib.loads(config('codex'))['mcp_servers']['waterfall']
        assert [client['command'], *client['args']] == json.loads(config('opencode'))['mcp']['servers']['waterfall']['command']
        assert json.loads(config('claude'))['mcpServers']['waterfall']==entry
        print('Prime Agent profile + real kernel stdio reads and stale exclusion passed; parsed Codex, OpenCode and Claude snippets.')


if __name__ == '__main__':
    if not shutil.which('prime-agent'):
        raise SystemExit('Install Prime Agent and invoke with its kernel Python')
    asyncio.run(exercise())
