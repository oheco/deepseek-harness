"""Install the candidate or the published DSH through oo in a temporary private root."""

import argparse
from contextlib import contextmanager, nullcontext
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
from threading import Thread


VERSION = '0.3.0-rc.2-ohos.1'
NODE = '24.24.0-ohos.1'
HERE = Path(__file__).resolve().parent


@contextmanager
def stage_candidate(store: Path, artifact: Path):
    index = store / 'index/index.json'
    catalog = json.loads(index.read_bytes())
    pkg = next(pkg for pkg in catalog['packages'] if pkg['name'] == 'deepseek-harness')
    with tarfile.open(artifact) as archive:
        manifest = json.load(archive.extractfile('package/package.json'))
    with artifact.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    if manifest['name'] != pkg['package_name'] or manifest['version'] != VERSION:
        raise ValueError('Wrong npm artifact identity')
    served = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != '/' + artifact.name:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Content-Length', str(artifact.stat().st_size))
            self.end_headers()
            with artifact.open('rb') as stream:
                shutil.copyfileobj(stream, self.wfile)
            served.append(self.path)

    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        pkg['versions'] = [v for v in pkg['versions'] if v['version'] != VERSION]
        pkg['versions'].insert(0, {
            'version': VERSION, 'upstream_version': VERSION.split('-ohos.')[0],
            'npm_artifacts': {
                'url': f'http://127.0.0.1:{server.server_port}/{artifact.name}', 'sha256': digest,
                'size': artifact.stat().st_size, 'filename': artifact.name, 'package_json': manifest,
            },
        })
        pkg['latest']['ohos-arm64'] = VERSION
        index.write_text(json.dumps(catalog))
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield
            if not served:
                raise RuntimeError('npm did not fetch the candidate from its artifact origin')
        finally:
            server.shutdown()
            thread.join()


def verify(root: Path, artifact: Path | None, probe: Path | None) -> None:
    store = root / 'oo root'
    project = root / 'workspace with spaces'
    project.mkdir()
    prefix = root / 'test prefix'
    config = root / 'config'
    config.mkdir(mode=0o700)
    env = dict(PATH=os.environ['PATH'], HOME=str(root), TMPDIR=str(root),
               XDG_CACHE_HOME=str(root / 'cache'), XDG_CONFIG_HOME=str(config),
               OHECO_ROOT=str(store), OHECO_NO_AUTO_UPDATE='1', DSH_TELEMETRY_DISABLED='1',
               HTTPS_PROXY='socks5://127.0.0.1:10808', HTTP_PROXY='socks5://127.0.0.1:10808',
               NO_PROXY='localhost,127.0.0.1', npm_config_registry='https://registry.npmjs.org/',
               npm_config_https_proxy='socks5h://127.0.0.1:10808', npm_config_noproxy='localhost,127.0.0.1',
               npm_config_cache=str(root / 'npm-cache'), npm_config_audit='false',
               npm_config_ignore_scripts='true', npm_config_fund='false',
               npm_config_update_notifier='false', COREPACK_ENABLE_NETWORK='0')

    def run(*cmd, expect=None, variables=None):
        result = subprocess.check_output(cmd, env=variables or env, cwd=project, text=True, timeout=600).strip()
        if expect is not None and result != expect:
            raise RuntimeError(f'{cmd[0]} returned an unexpected result')
        print('PASS', Path(cmd[0]).name, *cmd[1:3], flush=True)
        return result

    oo = shutil.which('oo')
    if not oo:
        raise RuntimeError('oo not found')
    run(oo, 'update')
    run(oo, 'install', 'nodejs@' + NODE, '-y')
    binary = store / 'bin'
    env['PATH'] = f'{binary}:/usr/bin:/bin'
    run('node', '--version', expect='v24.24.0')
    run('npm', '--version', expect='11.21.3')
    with stage_candidate(store, artifact) if artifact else nullcontext():
        run(oo, 'install', 'deepseek-harness', '-y', '--', '--global', '--prefix', prefix)
    installed = prefix / 'lib/node_modules/@deepseek-ai/dsh'
    if json.loads((installed / 'package.json').read_bytes())['version'] != VERSION:
        raise RuntimeError('Wrong installed version')
    if (prefix / 'bin/dsh').resolve(strict=True) != installed / 'bin/dsh':
        raise RuntimeError('Unexpected command link')
    isolated = {key: value for key, value in env.items() if 'proxy' not in key.lower()}
    isolated['PATH'] = f'{prefix}/bin:{binary}:/usr/bin:/bin'
    isolated['pnpm_config_offline'] = 'true'
    run('dsh', '--version', expect='0.3.0-rc.2', variables=isolated)
    home = config / 'deepseek-harness'
    if home.exists():
        raise RuntimeError('Version query created a profile')
    run('dsh', 'web', '--help', variables=isolated)
    if (home.stat().st_mode & 0o777) != 0o700:
        raise RuntimeError('Default home permissions are not private')
    private = config / 'private'
    private.mkdir(mode=0o700)
    alias = config / 'linked'
    alias.symlink_to(private, target_is_directory=True)
    public = config / 'shared'
    public.mkdir()
    public.chmod(0o750)
    for rejected in [public, alias, Path('/storage/Users/currentUser')]:
        attempt = subprocess.run(['dsh', 'web', '--help'], cwd=project, capture_output=True, timeout=30,
                                 env={**isolated, 'DSH_HOME': str(rejected)})
        if attempt.returncode != 1 or b'dsh: DSH_HOME' not in attempt.stderr:
            raise RuntimeError('Unsafe profile directory accepted or wrong failure')
    print('PASS private defaults, rejection of links, group access outside HMDFS and the user root', flush=True)
    plugin = project / 'probe'
    plugin.mkdir()
    name = 'dsh-local-install-probe'
    (plugin / 'package.json').write_text(json.dumps({
        'name': name, 'version': '1.0.0', 'private': True,
        'dsh': {'bundle': {'patch': './cordis.patch.yml'}},
    }))
    (plugin / 'cordis.patch.yml').write_text('[]\n')
    command = ('dsh', 'plugin', '--profile', 'web')
    profile = home / 'profiles/web'
    entry = profile / 'node_modules' / name
    for scheme in ['file', 'link']:
        run(*command, 'add', f'{scheme}:./probe', '--ignore-scripts', variables=isolated)
        active = json.loads((profile / 'package.json').read_bytes())
        if name not in active['dsh']['profile']['bundles'] or name not in active['dependencies']:
            raise RuntimeError('Plugin not activated')
        if (entry.resolve(strict=True) == plugin) != (scheme == 'link'):
            raise RuntimeError('Unexpected local plugin layout')
        run(*command, 'remove', name, variables=isolated)
        removed = json.loads((profile / 'package.json').read_bytes())
        if name in removed['dsh']['profile']['bundles'] or name in removed.get('dependencies', {}):
            raise RuntimeError('Plugin still selected after removal')
        if entry.exists() or entry.is_symlink():
            if scheme != 'link' or not entry.is_symlink() or entry.resolve(strict=True) != plugin:
                raise RuntimeError('Unexpected residue after plugin removal')
            print('LIMIT pnpm hoisted layout retained an inactive link: symlink', flush=True)
        print('PASS profile activation and removal:', scheme, flush=True)
    run('node', HERE / 'test-runtime.mjs', installed, variables=isolated)
    run('node', HERE / 'test-web.mjs', prefix / 'bin/dsh', *([probe] if probe else []), variables=isolated)
    run(oo, 'remove', 'deepseek-harness', '-y', '--', '--global', '--prefix', prefix)
    if installed.exists() or (prefix / 'bin/dsh').is_symlink():
        raise RuntimeError('npm left the package or command behind')
    run(oo, 'remove', 'nodejs', '--all', '-y')
    print('PASS', 'candidate with published dependencies' if artifact else 'official index and release')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--candidate', type=Path)
    mode.add_argument('--official', action='store_true')
    parser.add_argument('--app-probe', type=Path, help='signed probe linked against the companion App')
    args = parser.parse_args()
    if not os.path.isabs(os.environ.get('TMPDIR', '')):
        parser.error('TMPDIR must be an absolute private directory')
    with tempfile.TemporaryDirectory(prefix='dsh-install-', dir=os.environ['TMPDIR']) as work:
        verify(Path(work), args.candidate.resolve(strict=True) if args.candidate else None,
               args.app_probe.resolve(strict=True) if args.app_probe else None)


if __name__ == '__main__':
    main()
