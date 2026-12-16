/** Run actual profile launches with a private test home. Neither tokens nor cookies enter the log. */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

const trial = process.argv[2] === '--trial'
const [file, nativeProbe] = process.argv.slice(trial ? 3 : 2)
const entry = realpathSync(resolve(file ?? 'apps/cli/lib/bin.js'))
const probe = nativeProbe && realpathSync(resolve(nativeProbe))
const command = trial ? entry : process.execPath
const prefix = trial ? [] : [entry]
const tmp = realpathSync(process.env.TMPDIR)
const root = mkdtempSync(join(tmp, 'dsh web test-'))
const env = {
  HOME: root, DSH_HOME: join(root, 'profile'), DSH_TELEMETRY_DISABLED: '1',
  TMPDIR: root, XDG_CONFIG_HOME: join(root, 'config'), XDG_CACHE_HOME: join(root, 'cache'),
  PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
}
const cwd = join(root, 'test workspace')
const home = trial ? join(env.XDG_CONFIG_HOME, 'dsh-trial-0.3.0-rc.2-ohos.1') : env.DSH_HOME

function cli(...args) {
  return execFileSync(command, [...prefix, ...args], { cwd, env, timeout: 60_000, encoding: 'utf8' })
}

async function checkLogin(url) {
  const { origin } = url
  const request = (path, cookie) => {
    const target = new URL(path, origin)
    assert.ok(target.origin === origin, 'all requests must stay on the test server')
    return fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(30_000), headers: cookie ? { cookie } : {} })
  }
  const unauthenticated = await request('/')
  assert.equal(unauthenticated.status, 401)
  await unauthenticated.body?.cancel()
  if (probe) {
    execFileSync(probe, [], {
      input: `${origin}\n${url.searchParams.get('token')}\n`, timeout: 50_000, cwd, env,
      stdio: ['pipe', 'ignore', 'inherit'],
    })
    console.log('PASS native App probe accepts the current token and rejects an invalid one')
  }
  const exchange = await request(url)
  assert.equal(exchange.status, 303)
  assert.equal(exchange.headers.get('location'), './')
  const cookie = exchange.headers.get('set-cookie')?.split(';', 1)[0]
  assert.ok(cookie)
  assert.ok(cookie.startsWith(`dsh-auth-${createHash('sha256').update(url.host).digest('base64url')}=`) && cookie.length <= 8192)
  await exchange.body?.cancel()
  const page = await request('/', cookie)
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.ok(html.includes('__DSH_BOOT__') && Buffer.byteLength(html) <= 2 * 1024 * 1024, 'page rejected by the App probe')
  assert.ok(!html.includes(url.searchParams.get('token')), 'token leaked to document')
  const script = /<script[^>]+\bsrc="([^"]+\.js)"/u.exec(html)?.[1]
  assert.ok(script, 'missing built Web application')
  const response = await request(script, cookie)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /javascript/u)
  assert.ok((await response.arrayBuffer()).byteLength > 1024)
  return cookie
}

async function launch(args, check, interrupt = false) {
  const child = spawn(command, [...prefix, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const closed = once(child, 'close')
  const ready = Promise.withResolvers()
  let log = ''
  const deadline = setTimeout(() => ready.reject(new Error('Web profile startup timed out')), 90_000)
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
    log = (log + chunk).slice(-16_384)
    const match = /dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+)\s/u.exec(log)
    if (match) ready.resolve(new URL(match[1]))
  })
  try {
    const url = await Promise.race([ready.promise, closed.then(() => { throw new Error('Web profile stopped before readiness') })])
    return await check(url)
  } catch (error) {
    console.error(log.replace(/https?:\/\/\S+|[\w-]{25,}/gu, '[redacted]').slice(-1500))
    throw error
  } finally {
    clearTimeout(deadline)
    child.kill(interrupt ? 'SIGINT' : 'SIGTERM')
    const kill = setTimeout(() => child.kill('SIGKILL'), 20_000)
    const [code, signal] = await closed.finally(() => clearTimeout(kill))
    assert.deepEqual([code, signal], [interrupt ? 130 : 0, null])
    assert.ok(!log.includes('opening the default browser'), 'unexpected browser handoff')
  }
}

try {
  for (const path of [cwd, env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME, env.DSH_HOME]) mkdirSync(path, { mode: 0o700 })
  assert.equal(cli('--version').trim(), '0.3.0-rc.2')
  assert.match(cli('web', '--help'), /--no-open/u)
  const first = await launch(trial ? [] : ['web', '--no-open', '--port', '0'],
    async url => ({ url, cookie: await checkLogin(url) }), trial)
  assert.equal(statSync(home).mode & 0o777, 0o700)
  assert.equal(statSync(join(home, '.credentials.yaml')).mode & 0o777, 0o600)
  console.log('PASS CLI, unauthenticated refusal, token redirect, cookie, HTML, JavaScript and private credentials')
  await launch(['web', '--port', first.url.port], async url => {
    assert.ok(url.href !== first.url.href, 'process token must rotate')
    const previous = await fetch(url.origin, { headers: { cookie: first.cookie }, redirect: 'manual', signal: AbortSignal.timeout(20_000) })
    assert.equal(previous.status, 200)
    await previous.body?.cancel()
    await checkLogin(url)
  })
  console.log('PASS process shutdown, restart, sign-in continuity and launch token rotation')
} finally {
  assert.ok(realpathSync(root) === root && dirname(root) === tmp && basename(root).startsWith('dsh web test-'))
  rmSync(root, { recursive: true })
}
