/** Offline, unsigned HarmonyOS build in a new private cache. Never edits the source project. */
import { spawnSync } from 'node:child_process';
import { cpSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const [, , tools, output] = process.argv;
const { XDG_CACHE_HOME, TMPDIR } = process.env;
if (!tools || !output || !isAbsolute(tools) || !isAbsolute(output) || !XDG_CACHE_HOME || !TMPDIR) {
  throw new Error('Provide absolute command-line-tools and new cache paths; set XDG_CACHE_HOME and TMPDIR');
}
const cache = realpathSync(XDG_CACHE_HOME);
const build = join(realpathSync(dirname(output)), basename(output));
if (resolve(output) !== build || !build.startsWith(cache + sep) || build === cache) {
  throw new Error('The output must be a new direct or nested child of XDG_CACHE_HOME without symbolic links');
}
process.umask(0o077);
mkdirSync(build);
const app = resolve(import.meta.dirname, '..');
const project = join(build, 'project');
const profile = JSON.parse(readFileSync(join(app, 'build-profile.json5'), 'utf8'));
if (profile.app.signingConfigs.length || profile.app.products.some(product => product.signingConfig)) {
  throw new Error('Use an unsigned source checkout');
}
for (const name of ['AppScope', 'hvigor/hvigor-config.json5', 'hvigorfile.ts', 'oh-package.json5',
  'entry/hvigorfile.ts', 'entry/build-profile.json5', 'entry/oh-package.json5', 'entry/src/main']) {
  cpSync(join(app, name), join(project, name), { recursive: true, filter(file) {
    const stat = lstatSync(file);
    if (!stat.isFile() && !stat.isDirectory()) throw new Error('Unexpected input: ' + relative(app, file));
    return true;
  } });
}
// checkFileWithCase enumerates ancestors outside the HarmonyOS App sandbox. The private cache is case-sensitive.
profile.app.products[0].buildOption.strictMode.caseSensitiveCheck = false;
writeFileSync(join(project, 'build-profile.json5'), JSON.stringify(profile));
for (const dir of ['home', 'config', 'cache', 'modules/@ohos']) mkdirSync(join(build, dir), { recursive: true });
for (const module of ['hvigor', 'hvigor-ohos-plugin']) {
  symlinkSync(join(tools, 'hvigor', module), join(build, 'modules/@ohos', module), 'dir');
}
const node = join(tools, 'node/bin');
const env = {
  HOME: join(build, 'home'), XDG_CONFIG_HOME: join(build, 'config'), XDG_CACHE_HOME: join(build, 'cache'), TMPDIR,
  HVIGOR_USER_HOME: join(build, 'hvigor'), NODE_PATH: join(build, 'modules'), NODE_HOME: node,
  DEVECO_SDK_HOME: join(tools, 'sdk'), PATH: `${node}:${join(tools, 'ohpm/bin')}:${process.env.PATH}`,
  npm_config_offline: 'true'
};
function run(cli, args) {
  const child = spawnSync(join(node, 'node'), [join(tools, cli), ...args], { cwd: project, env, stdio: 'inherit' });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`${cli}: ${child.signal ?? child.status}`);
}
run('ohpm/bin/pm-cli.js', ['install', '--all', '--registry', 'http://127.0.0.1:1', '--retry_times', '0', '--cache', env.XDG_CACHE_HOME]);
run('hvigor/hvigor/bin/hvigor.js', ['--mode', 'module', '-p', 'module=entry@default', '-p', 'product=default',
  '-p', 'buildMode=debug', 'assembleHap', '--no-daemon', '--no-parallel']);
const hap = join(project, 'entry/build/default/outputs/default/entry-default-unsigned.hap');
if (!lstatSync(hap).isFile()) throw new Error('Expected an unsigned HAP');
console.log(`Unsigned App: ${hap}`);
