/** Local App regressions; mocks do not replace ArkWeb or device acceptance. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ets = path.join(app, 'entry/src/main/ets');

function load(relative) {
  const filename = path.join(ets, relative + '.ets');
  const exports = {};
  const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS
  }});
  vm.runInNewContext(result.outputText, {exports, require(name) {
    assert.ok(name.startsWith('.'), 'only type-only SDK imports may be erased');
    return load(path.posix.join(path.posix.dirname(relative), name));
  }}, {filename});
  return exports;
}

test('the upgrade keeps the bundle and only requests Internet permission', () => {
  const identity = JSON.parse(fs.readFileSync(path.join(app, 'AppScope/app.json5'), 'utf8')).app;
  const entry = JSON.parse(fs.readFileSync(path.join(app, 'entry/src/main/module.json5'), 'utf8')).module;
  assert.equal(identity.bundleName, 'org.oheco.deepseekharness');
  assert.equal(identity.versionName, '0.3.0-rc.2-ohos.1');
  assert.equal(identity.versionCode, 1000013);
  assert.deepEqual(entry.requestPermissions, [{ name: 'ohos.permission.INTERNET' }]);
});

test('the only native menu fallback is ArkWeb selection copy without a clipboard proxy', () => {
  const index = fs.readFileSync(path.join(ets, 'pages/Index.ets'), 'utf8');
  assert.doesNotMatch(index, /contextactions|menuVisible|menuItem\(|__dshAppContext|pasteboard|getLinkUrl/i);
  assert.match(index, /\.onContextMenuShow\(/);
  const menu = index.slice(index.indexOf('private selectionMenu()'), index.indexOf('private connectionStatus()'));
  assert.equal(menu.match(/\bButton\(/g)?.length, 1);
  assert.match(menu, /web_copy_selection/);
  assert.doesNotMatch(menu, /webFiles|revealLocalPath|handOff/);
  assert.doesNotMatch(index, /javascriptProxy|registerJavaScriptProxy/i);
  assert.equal(fs.existsSync(path.join(ets, 'launcher/ContextActions.ets')), false);
  assert.match(index, /\.copyOptions\(CopyOptions\.LocalDevice\)/);
  assert.match(index, /\.fileAccess\(false\)/);
  for (const locale of ['base', 'zh_CN']) {
    const strings = fs.readFileSync(path.join(ets, `../resources/${locale}/element/string.json`), 'utf8');
    assert.doesNotMatch(strings, /"context_(files|copy|browser)"/);
    assert.equal(JSON.parse(strings).string.find(entry => entry.name === 'web_copy_selection').value,
      locale === 'base' ? 'Copy' : '复制');
    assert.equal(JSON.parse(strings).string.find(entry => entry.name === 'web_open_unsupported').value,
      locale === 'base' ? 'Opening files in the default app is not supported yet.' : '暂不支持使用默认应用打开');
  }
});

test('external destinations leave the WebView while local page-owned addresses stay', () => {
  const {leavesWebView} = load('launcher/ExternalLink');
  const origin = 'http://127.0.0.1:43210';
  for (const address of ['', origin + '/?token=test', 'about:blank', 'blob:test',
    'data:text/plain,test', 'javascript:void(0)', 'file:///storage/Users/currentUser/Documents/test']) {
    assert.equal(leavesWebView(address, origin), false, address);
  }
  for (const address of ['https://example.com/docs', 'mailto:help@example.com',
    'http://127.0.0.1:43211/', 'http://127.0.0.1:43210.evil/', 'http://127.0.0.1:43210@evil/']) {
    assert.equal(leavesWebView(address, origin), true, address);
  }
});

test('external opening uses openLink first and a browsable VIEW fallback', async () => {
  const {openOutside} = load('launcher/ExternalLink');
  const address = 'https://example.com/docs';
  const calls = [];
  assert.equal(await openOutside({async openLink(url, options) {
    calls.push([url, options.appLinkingOnly]);
  }, async startAbility() { assert.fail('fallback is not needed'); }}, address), true);
  assert.deepEqual(calls, [[address, false]]);
  let want;
  assert.equal(await openOutside({async openLink() { throw new Error('no app link'); },
    async startAbility(value) { want = value; }}, address), true);
  assert.equal(want.action, 'ohos.want.action.viewData');
  assert.deepEqual(Array.from(want.entities), ['entity.system.browsable']);
  assert.equal(want.uri, address);
  assert.equal(await openOutside({async openLink() { throw new Error('no app link'); },
    async startAbility() { throw new Error('no handler'); }}, address), false);
});

test('overlay palette follows page colors only at the active service origin', () => {
  const {overlayPaletteScript, parseOverlayPalette} = load('launcher/OverlayAppearance');
  const origin = 'http://127.0.0.1:43210';
  const script = overlayPaletteScript(origin);
  const tokens = [];
  const environment = {location: {origin}, document: {body: {hasAttribute: () => true}},
    getComputedStyle: () => ({getPropertyValue(token) {
      tokens.push(token);
      return token === '--dsw-alias-border-l2' ? 'rgba(10, 20, 30, 0.5)' : 'rgb(12, 34, 56)';
    }})};
  const palette = parseOverlayPalette(vm.runInNewContext(script, environment));
  assert.equal(palette.surface, '#ff0c2238');
  assert.equal(palette.border, '#800a141e');
  assert.equal(palette.shadow, '#66000000');
  assert.equal(tokens.length, 7);
  environment.location.origin = 'https://example.com';
  assert.equal(vm.runInNewContext(script, environment), '');
});

test('invalid overlay colors are refused and system-theme fallback stays available', () => {
  const {OverlayPalette, parseOverlayPalette} = load('launcher/OverlayAppearance');
  for (const dark of [false, true]) {
    const palette = new OverlayPalette(dark);
    assert.ok(parseOverlayPalette(JSON.stringify(palette)));
    assert.ok(parseOverlayPalette(JSON.stringify(JSON.stringify(palette))));
    palette.surface = 'url(https://example.com/image)';
    assert.equal(parseOverlayPalette(JSON.stringify(palette)), undefined);
  }
  for (const value of ['', 'null', '{}', 'not json']) assert.equal(parseOverlayPalette(value), undefined);
  assert.notEqual(new OverlayPalette(false).surface, new OverlayPalette(true).surface);
});
