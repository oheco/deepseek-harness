"""Package the committed DevEco Studio project, without local signing material."""

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
import time
import zipfile


ROOT = Path(__file__).resolve().parents[1]


def git(*args: str) -> bytes:
    return subprocess.check_output(
        ['git', *args], cwd=ROOT, env={**os.environ, 'GIT_NO_LAZY_FETCH': '1'},
    )


def files(commit: str) -> dict[str, str]:
    result = {}
    excluded = {'.hvigor', 'oh_modules', 'local.properties', 'signingconfigs', '.idea', '.env'}
    for row in git('ls-tree', '-rz', f'{commit}:ohos/app').split(b'\0'):
        if not row:
            continue
        metadata, filename = row.decode().split('\t', 1)
        mode, kind, oid = metadata.split()
        path = PurePosixPath(filename)
        if (mode != '100644' or kind != 'blob' or path.is_absolute() or '..' in path.parts
                or excluded.intersection(filename.lower().split('/'))
                or path.suffix.lower() in {'.p12', '.p7b', '.cer', '.key', '.jks', '.pem', '.hap'}):
            raise ValueError(f'Unexpected file in App project: {filename}')
        result[filename] = oid
    if len({s.casefold() for s in result}) != len(result):
        raise ValueError('App contains filenames that collide on a case-insensitive filesystem')
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    output = args.output
    if not output.is_absolute() or output.suffix != '.zip':
        parser.error('pass an absolute .zip output path')
    commit = git('rev-parse', '--verify', 'HEAD').decode().strip()
    entries = files(commit)
    app = json.loads(git('cat-file', 'blob', entries['AppScope/app.json5']))['app']
    if app['bundleName'] != 'org.oheco.deepseekharness':
        raise ValueError('Unexpected App bundle name')
    prefix = f"deepseek-harness-app-{app['versionName']}/"
    if prefix.count('/') != 1 or '\\' in prefix:
        raise ValueError('Unexpected versionName')
    stamp = time.gmtime(int(git('log', '-1', '--format=%ct', commit)))[:6]
    with zipfile.ZipFile(output, 'x') as archive:
        for path, oid in sorted(entries.items()):
            entry = zipfile.ZipInfo(prefix + path, date_time=stamp)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, git('cat-file', 'blob', oid), compress_type=zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(output) as archive:
        if archive.namelist() != [prefix + path for path in sorted(entries)]:
            raise ValueError('Archive manifest differs from Git tree')
        for path, oid in entries.items():
            content = archive.read(prefix + path)
            blob = hashlib.sha1(f'blob {len(content)}\0'.encode() + content, usedforsecurity=False)
            if blob.hexdigest() != oid:
                raise ValueError(f'Archive content differs from Git: {path}')
    with output.open('rb') as stream:
        print(commit, len(entries), 'files', output.stat().st_size, 'bytes')
        print(hashlib.file_digest(stream, 'sha256').hexdigest(), output.name)


if __name__ == '__main__':
    main()
