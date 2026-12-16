import common from '@ohos.app.ability.common';
import fs from '@ohos.file.fs';
import fileUri from '@ohos.file.fileuri';
import { connectionDiagnostic, connectionDiagnosticFailure } from './ConnectionDiagnostics';

const USER_HOME: string = '/storage/Users/currentUser';

/** No normalization: the system must receive the literal path that passed inspection. */
function publicPath(path: string): boolean {
  if (typeof path !== 'string' || path.length > 4096 ||
    /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\\:?*<>|"`$;]|%[0-9a-f]{2}|\.{3,}|…/i.test(path)) {
    return false;
  }
  if (path === USER_HOME) { return true; }
  if (!path.startsWith(USER_HOME + '/')) { return false; }
  const parts = path.slice(USER_HOME.length + 1).split('/');
  return parts.length <= 64 && parts[0].toLowerCase() !== 'appdata' &&
    parts.every((part: string) => part !== '' && !part.startsWith('.') && part.trim() === part);
}

/** Reject symlinks instead of resolving them into potentially private storage. */
async function inspectUserPath(path: string): Promise<fs.Stat | undefined> {
  let current = USER_HOME;
  let info = await fs.lstat(current);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    return undefined;
  }
  const relative = path.slice(USER_HOME.length + 1);
  if (relative === '') {
    return info;
  }
  for (const part of relative.split('/')) {
    if (!info.isDirectory()) {
      return undefined;
    }
    current += '/' + part;
    info = await fs.lstat(current);
    if (info.isSymbolicLink()) {
      return undefined;
    }
  }
  return info;
}

function matchesTarget(uri: string, target: string): boolean {
  const local = /^file:\/\/(?:docs|org\.oheco\.deepseekharness)?(\/[^?#]+)$/.exec(uri);
  return local !== null && decodeURIComponent(local[1]) === target && !new fileUri.FileUri(uri).isRemoteUri();
}

/**
 * Show a directory in File Manager without reading its contents or granting URI access.
 * @param context Foreground ability owning the document.
 * @param path Literal user-home path. Revealing a file shows its parent, without selecting the file.
 * @param current Recheck the window, document and request lifetime just before launch.
 * @returns System launch acceptance, or false on rejection or SDK failure. No implicit retry.
 */
export async function revealLocalPath(context: common.UIAbilityContext, path: string,
  current: () => boolean): Promise<boolean> {
  let stage = 'file.validate';
  const reject = (reason: number): boolean => {
    connectionDiagnostic(stage, { reason: reason });
    return false;
  };
  if (!publicPath(path)) { return reject(1); }
  try {
    if (!current()) { return reject(2); }
    stage = 'file.inspect';
    const info = await inspectUserPath(path);
    if (info === undefined || (!info.isFile() && !info.isDirectory())) { return reject(1); }
    if (!current()) { return reject(2); }
    const target = info.isFile() ? path.slice(0, path.lastIndexOf('/')) : path;
    stage = 'file.uri';
    const uri = fileUri.getUriFromPath(target);
    if (!matchesTarget(uri, target)) { return reject(1); }
    // URI lookup must not authorize a replacement file or a substituted ancestor link.
    stage = 'file.recheck';
    const latest = await inspectUserPath(path);
    if (!latest || latest.ino !== info.ino || latest.isFile() !== info.isFile() ||
      latest.isDirectory() !== info.isDirectory()) { return reject(1); }
    if (!current()) { return reject(2); }
    stage = 'file.launch';
    await context.startAbility({
      bundleName: 'com.huawei.hmos.filemanager', abilityName: 'MainAbility', parameters: { 'fileUri': uri }
    });
    connectionDiagnostic('file.accepted');
    return true;
  } catch (error) {
    connectionDiagnosticFailure(stage, error as Error);
    return false;
  }
}
