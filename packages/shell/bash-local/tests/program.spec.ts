import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local'
import type { ShellProgram } from '@deepseek-ai/dsh-shell'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'

describe('LocalBashExecutor.program', () => {
  it('uses the subprocess provider platform, retaining bash for unknown execution environments', async () => {
    const ctx = new Context()
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(LocalBashExecutor)
    try {
      expect(ctx.shell.program).toEqual(String(process.platform) === 'openharmony'
        ? { dialect: 'zsh', executable: '/usr/bin/zsh' }
        : { dialect: 'bash', executable: 'bash' })
      Object.defineProperty(ctx.subprocess, 'executionPlatform', { value: undefined })
      expect(ctx.shell.program).toEqual({ dialect: 'bash', executable: 'bash' })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.runIf(String(process.platform) === 'openharmony')('runs fresh zsh commands without user startup files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-zsh-command-'))
    const ctx = new Context()
    try {
      writeFileSync(join(dir, '.zshenv'), 'echo sourced; exit 92\n')
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(LocalBashExecutor)
      const spawn = vi.spyOn(ctx.subprocess, 'spawn')
      const command = '[[ -n $ZSH_VERSION && ! -o rcs ]] || exit 91; print -r -- "中文"; print -u2 err; exit 7'
      for (const onExpiry of ['kill', 'none'] as const) {
        const handle = await ctx.shell.execute(ctx.shell.resolve({ command, onExpiry, env: { ZDOTDIR: dir } }))
        expect(await handle.result()).toMatchObject({
          exitCode: 7, signal: null, stdout: { text: '中文\n' }, stderr: { text: 'err\n' },
        })
        expect(handle.readOutput().delta).toBe('中文\n[stderr]\nerr\n')
        expect(handle.readOutput().delta).toBe('')
      }
      expect(spawn.mock.calls.map(([spec]) => spec.argv)).toEqual([
        ['/usr/bin/zsh', '-f', '-c', command], ['/usr/bin/zsh', '-f', '-c', command],
      ])
    } finally {
      await ctx.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('drives the spawned executable from the declared program', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-program-shell-'))
    const executable = join(dir, 'custom-shell')
    writeFileSync(executable, '#!/bin/sh\nprintf program-driven\n', { mode: 0o755 })
    class ProgrammedExecutor extends LocalBashExecutor {
      override get program(): ShellProgram { return { dialect: 'bash', executable } }
    }
    const ctx = new Context()
    try {
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(ProgrammedExecutor)
      const result = await (await ctx.shell.execute(ctx.shell.resolve({ command: 'ignored' }))).result()
      expect(result.stdout.text).toBe('program-driven')
      expect(result.exitCode).toBe(0)
    } finally {
      await ctx.fiber.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
