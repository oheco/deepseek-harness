/** A separate process keeps unsupported-platform simulation away from other tests. */
import assert from 'node:assert/strict';

const platform = process.argv[2];
const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
try {
  if (platform) Object.defineProperty(process, 'platform', { value: platform });
  const { renameNoReplace, tryLockExclusive } = await import('../../packages/entry/lib/flock.js');
  assert.equal(typeof tryLockExclusive, 'function');
  const openHarmony = `${process.platform}-${process.arch}` === 'openharmony-arm64';
  if (openHarmony) {
    await assert.rejects(tryLockExclusive(-1), { code: 'ERR_DLOPEN_DISABLED' });
    await assert.rejects(renameNoReplace('', ''), { code: 'ERR_DLOPEN_DISABLED' });
  } else {
    await assert.rejects(renameNoReplace('', ''), { code: 'ERR_RENAME_UNSUPPORTED_PLATFORM' });
  }
  if (platform || (process.platform !== 'linux' && process.platform !== 'darwin' && !openHarmony)) {
    await assert.rejects(tryLockExclusive(-1), {
      code: 'ERR_FLOCK_UNSUPPORTED_PLATFORM',
      syscall: 'flock',
    });
  }
} finally {
  Object.defineProperty(process, 'platform', descriptor);
}
await new Promise((resolve, reject) => {
  process.send({ type: 'ready' }, (error) => error ? reject(error) : resolve());
});
process.disconnect();
