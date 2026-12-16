/** Execute the ArkTS launcher with SDK file metadata and ability calls recorded at their public interfaces. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const source = readFileSync(new URL('../entry/src/main/ets/launcher/PathActions.ets', import.meta.url), 'utf8');
const script = stripTypeScriptTypes(source.replace(/^import .*;\n/gm, '')).replaceAll('export ', '');
const home = '/storage/Users/currentUser';
const folder = home + '/dev/工作 目录';
const file = folder + '/example #1.PNG';
const uri = path => 'file://docs' + path.split('/').map(encodeURIComponent).join('/');

function harness(options = {}) {
  const { target = file, symlink, special, changed, invalidUri, inspectCode, launchCode } = options;
  const wants = [], reads = [], stats = [], records = [];
  const fs = {
    AccessModeType: { READ: 4 }, AccessFlagType: { LOCAL: 0 },
    async lstat(path) {
      stats.push(path);
      if (inspectCode) throw { code: inspectCode };
      const swapped = stats.indexOf(path) < stats.length - 1 && changed === path;
      return { isSymbolicLink: () => path === symlink || (swapped && path !== target),
        isDirectory: () => path !== target && path !== special, isFile: () => path === target && path !== special,
        ino: swapped ? 8n : 7n };
    },
    async access(...args) {
      reads.push(args);
      throw { code: 13900012 };
    }
  };
  const fileUri = { getUriFromPath: path => invalidUri ?? uri(path),
    FileUri: class { isRemoteUri() { return options.remote === true; } } };
  const reveal = new Function('fs', 'fileUri', 'connectionDiagnostic', 'connectionDiagnosticFailure',
    script + ';return revealLocalPath;')(fs, fileUri,
    (event, fields) => records.push({ event, ...fields }),
    (event, error, fields) => records.push({ event, ...fields, code: error.code }));
  const context = { async startAbility(want) { wants.push(want); if (launchCode) throw { code: launchCode }; } };
  return { wants, reads, stats, records,
    run: (path = target) => reveal(context, path, () => !options.cancelAfterInspect || stats.length === 0) };
}

test('reveal shows the directory itself or the parent of a file without granting URI access', async () => {
  for (const path of [file, folder]) {
    const h = harness();
    assert.equal(await h.run(path), true);
    assert.deepEqual(h.reads, [], 'revealing a folder never requires listing its contents');
    if (path === file) assert.deepEqual(h.stats.slice(0, 4), [home, home + '/dev', folder, file]);
    assert.deepEqual(h.wants, [{ bundleName: 'com.huawei.hmos.filemanager', abilityName: 'MainAbility',
      parameters: { fileUri: uri(folder) } }]);
  }
});

test('URLs, credentials, truncated paths and traversal never touch storage', async () => {
  const h = harness();
  for (const target of [null, 1, '', '~/file', 'https://example.com', 'file://docs' + file, '/etc', '/data/storage/el2/base',
    home + 'Other/x', home + '/.dsh/x', folder + '/.env', home + '/AppData/x', home + '/appdata/x', home + '/.ssh/key',
    home + '/dir/../x', home + '/./x', home + '//x', folder + '/', folder + '/.../x', folder + '/…', folder + '/%2e%2e',
    folder + '/s\u0000x', folder + '/s\nx', folder + '/s\\x', folder + '/$(ls)', folder + '/ok;ls', folder + '/a:b',
    folder + '/a '.repeat(2100), home + '/dir'.repeat(65)]) {
    assert.equal(await h.run(target), false, String(target));
  }
  assert.deepEqual(h.stats, []);
  assert.deepEqual(h.wants, []);
});

test('refuse inaccessible, linked, nonregular and changed files and mismatched or remote URIs', async () => {
  for (const options of [{ inspectCode: 13900002 }, { inspectCode: 13900012 }, { special: file },
    { symlink: home }, { symlink: folder }, { symlink: file }, { changed: folder }, { changed: file },
    { cancelAfterInspect: true }, { invalidUri: 'file://other' + folder }, { invalidUri: uri(folder) + '?networkid=other' },
    { invalidUri: uri(file) }, { invalidUri: 'https://example.com/file' }]) {
    const h = harness(options);
    assert.equal(await h.run(), false, JSON.stringify(options));
    assert.deepEqual(h.wants, []);
  }
});

test('permission and handler failures are false and never trigger a second launch', async () => {
  for (const launchCode of [201, 16000001, 16000019]) {
    const h = harness({ launchCode });
    assert.equal(await h.run(), false);
    assert.equal(h.wants.length, 1);
    assert.deepEqual(h.records, [{ event: 'file.launch', code: launchCode }]);
  }
});

test('reveal distinguishes private paths, inaccessible files and distributed URIs without logging paths', async () => {
  for (const [options, stage] of [[{ target: home + '/.dsh/user' }, 'file.validate'],
    [{ inspectCode: 13900012 }, 'file.inspect'], [{ remote: true }, 'file.uri']]) {
    const h = harness(options);
    assert.equal(await h.run(), false);
    assert.equal(h.records[0].event, stage);
    assert.equal(JSON.stringify(h.records).includes(home), false);
    assert.deepEqual(h.wants, []);
  }
});
