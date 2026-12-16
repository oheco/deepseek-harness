"""Package the offline pnpm production closure as an oheco npm artifact."""

import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile


VERSION = '0.3.0-rc.2-ohos.1'
UPSTREAM = VERSION.split('-ohos.')[0]
ROOT = Path(__file__).resolve().parents[1]
SYSTEM = '@deepseek-ai/node-addon-system/bin/openharmony-arm64/system.node'
LOADER = 'node-addon-require-builtin/build/napi/napi-v9-openharmony-arm64/require_builtin.node'
KIT = '@deepseek-ai/libreoffice-kit-wasm'
ENTRY = '@deepseek-ai/dsh'


def sha256(file: Path) -> str:
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def read_json(path: Path) -> dict:
    return json.loads(path.read_bytes())


def encode(value: dict) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + '\n').encode()


def manifest(inputs: dict) -> dict:
    return {
        'name': ENTRY,
        'version': VERSION,
        'description': 'DeepSeek Harness CLI and Web profiles for HarmonyOS PC ARM64',
        'type': 'module',
        'bin': {'dsh': 'bin/dsh'},
        'license': 'MIT',
        'repository': {'type': 'git', 'url': 'https://github.com/oheco/deepseek-harness'},
        'os': ['openharmony'],
        'cpu': ['arm64'],
        'engines': {'node': '^24.24.0'},
        'dependencies': {item['package']: item['version'] for item in inputs.values()
                         if 'package' in item and not item.get('transitive')},
    }


class Payload:
    """Select physical files only. No package links or package-manager state are portable."""

    def __init__(self) -> None:
        self.files: dict[str, Path | bytes] = {}
        self.folded: set[str] = set()

    def add(self, name: str, source: Path | bytes) -> None:
        if name.casefold() in self.folded or name.startswith('/') or '..' in name.split('/'):
            raise ValueError(f'Unsafe or duplicate package path: {name}')
        if isinstance(source, Path) and (not source.is_file() or source.is_symlink()):
            raise ValueError(f'Expected a regular file: {source}')
        self.files[name] = source
        self.folded.add(name.casefold())

    def tree(self, source: Path, destination: str, omit: set[str] | None = None) -> None:
        if source.resolve(strict=True) != source:
            raise ValueError(f'Linked package directory: {source}')
        for directory, dirs, names in source.walk():
            for name in list(dirs):
                path = directory / name
                if name in {'.bin', '.pnpm'} or (omit and path.relative_to(source).as_posix() in omit):
                    dirs.remove(name)
            for name in names:
                path = directory / name
                if name in {'.modules.yaml', '.pnpm-workspace-state-v1.json', '.package-lock.json'}:
                    continue
                if name.endswith(('.exe', '.node', '.dll', '.a', '.so', '.dylib')):
                    raise ValueError(f'Unexpected native payload: {path}')
                self.add(f'{destination}/{path.relative_to(source)}', path)

    def save(self, output: Path) -> None:
        with output.open('xb') as raw, gzip.GzipFile(filename='', mode='wb', fileobj=raw, mtime=0, compresslevel=6) as gz:
            with tarfile.open(fileobj=gz, mode='w|') as archive:
                for name, source in sorted(self.files.items()):
                    entry = tarfile.TarInfo('package/' + name)
                    entry.mode = 0o755 if name == 'bin/dsh' or name.endswith('.node') else 0o644
                    if isinstance(source, bytes):
                        entry.size = len(source)
                        archive.addfile(entry, io.BytesIO(source))
                    else:
                        entry.size = source.stat().st_size
                        with source.open('rb') as stream:
                            archive.addfile(entry, stream)


def collect(build: Path, inputs: dict, commit: str) -> Payload:
    src = build / 'src'
    modules = build / 'runtime/node_modules'
    virtual = src / 'node_modules/.pnpm'
    private = 'runtime/node_modules'
    data = manifest(inputs)
    omitted = set(data['dependencies']) | {'@deepseek-ai/libreoffice-kit/frame-forwarding/prebuilds'}
    for package, version in data['dependencies'].items():
        upstream = read_json(modules / package / 'package.json')
        if upstream['name'] != package or upstream['version'] != version.split('-ohos.')[0]:
            raise ValueError(f'Incompatible deployment dependency: {package}')
    if read_json(modules / ENTRY / 'package.json')['version'] != UPSTREAM:
        raise ValueError('CLI version does not match the HarmonyOS port')
    payload = Payload()
    payload.add('package.json', encode(data))
    payload.add('bin/dsh', src / 'ohos/launcher.mjs')
    payload.add('LICENSE', src / 'LICENSE')
    payload.add('THIRD_PARTY_NOTICES.md', src / 'THIRD_PARTY_NOTICES.md')
    payload.add('README.md', src / 'ohos/README.md')
    payload.add('README.zh.md', src / 'ohos/README.zh.md')
    payload.add('inputs.json', src / 'ohos/inputs.json')
    payload.add('licenses/require-builtin-LICENSE', build / 'require-builtin/LICENSE')
    payload.add('licenses/node-addon-api-LICENSE.md', build / 'node-addon-api/LICENSE.md')
    payload.tree(modules, private, omitted)
    payload.tree(virtual / '@deepseek-ai+libreoffice-kit@0.2.5/node_modules' / KIT, f'{private}/{KIT}')
    payload.tree(build / 'pnpm', 'pnpm', {
        f'dist/node_modules/@reflink/reflink-{target}'
        for target in ['darwin-arm64', 'darwin-x64', 'win32-arm64-msvc', 'win32-x64-msvc']
    } | {'dist/vendor'})
    signatures = {}
    for path, file in [(SYSTEM, src / 'native/system/packages/entry/bin/openharmony-arm64/system.node'),
                       (LOADER, virtual / 'node-addon-require-builtin@0.1.10/node_modules' / LOADER)]:
        sections = subprocess.check_output(['llvm-readelf', '-h', '-S', '-W', file], text=True)
        if 'AArch64' not in sections or '.codesign' not in sections:
            raise ValueError(f'Expected a signed AArch64 addon: {path}')
        payload.add(f'{private}/{path}', file)
        signatures[path] = sha256(file)
    for required in ['dsh/lib/bin.js', 'dsh/docs/user/index.md', 'dsh/docs/upgrade-guide/README.md',
                     'dsh-web-frontend/dist/index.html', 'dsh-client-ui-open-in-app/lib/client.js',
                     'dsh-client-ui-sidebar-documentpreview/lib/client.pdf.js',
                     'dsh-client-ui-sidebar-documentpreview/lib/client.excel.js',
                     'dsh-skill-office/assets/office/SKILL.md', 'libreoffice-kit/lib/worker.js',
                     'libreoffice-kit-wasm/prebuilds.json', 'libreoffice-kit-wasm/licenses/NOTICE']:
        if f'{private}/@deepseek-ai/{required}' not in payload.files:
            raise ValueError(f'Incomplete CLI or Web payload: {required}')
    if 'ohecoDshFilesV1' not in (modules / '@deepseek-ai/dsh-client-ui-open-in-app/lib/client.js').read_text():
        raise ValueError('Web file actions are missing from the built client')
    payload.add('build.json', encode({'commit': commit, 'version': VERSION, 'upstream': UPSTREAM,
                                     'pnpmLock': sha256(src / 'pnpm-lock.yaml'), 'addons': signatures}))
    return payload


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('name', help='build id from ohos/build.mjs')
    args = parser.parse_args()
    if not re.fullmatch(r'[a-z][a-z0-9-]{0,40}', args.name):
        parser.error('invalid build id')
    cache = Path(os.environ['XDG_CACHE_HOME']).resolve() / f'dsh-{VERSION}'
    build = cache / 'builds' / args.name
    if build.resolve(strict=True) != build or (build / 'ready').read_text() != VERSION:
        raise ValueError('Not a prepared private build')
    commit = (build / 'commit').read_text().strip()
    if not re.fullmatch('[a-f0-9]{40}', commit):
        raise ValueError('Missing source revision')
    inputs = read_json(build / 'src/ohos/inputs.json')
    for name, item in inputs.items():
        if sha256(cache / 'downloads' / name) != item['sha256']:
            raise ValueError(f'Input checksum mismatch: {name}')
    payload = collect(build, inputs, commit)
    destination = build / 'dist'
    destination.mkdir(mode=0o700)
    package = destination / f'deepseek-harness-{VERSION}.tgz'
    payload.save(package)
    (destination / 'package.json').write_bytes(encode(manifest(inputs)))
    checksum = f'{sha256(package)}  {package.name}\n'
    (destination / 'SHA256SUMS').write_text(checksum)
    print(commit, len(payload.files), 'files', package.stat().st_size, 'bytes')
    print(checksum, end='')


if __name__ == '__main__':
    main()
