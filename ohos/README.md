# DeepSeek Harness for HarmonyOS PC ARM64

English | [中文](README.zh.md)

The oheco revision is `0.3.0-rc.2-ohos.1`. The CLI, profiles and plugin compatibility checks use upstream `0.3.0-rc.2`. The Node runtime is a separate package: use oheco Node.js `24.24.0-ohos.1` with its npm. Older Node 24.21 does not meet the upstream requirement. The npm package obtains its signed dependencies through the oheco catalog; a plain public npm registry cannot resolve those `-ohos` versions.

## Running

```sh
node --version
dsh --version
dsh web --host 127.0.0.1 --port 3080 --no-open
```

With `DSH_HOME` unset, the launcher uses `$XDG_CONFIG_HOME/deepseek-harness`. To use an existing HarmonyOS PC home in place, set `export DSH_HOME="$HOME/.dsh"` before launch. The launcher accepts an explicit absolute directory below `/storage/Users/currentUser` on HMDFS, including the projected directory modes `2770` and `2771` and regular credential files at `0660`. It rejects symbolic links. This storage is shared: `chmod` cannot make secrets private. Use a private home for isolation. Back up the data and stop the old server before switching. The launcher does not move data.

To test a clean profile, run `DSH_HOME="${XDG_CONFIG_HOME:?}/dsh-trial" dsh web --port 0 --no-open` and use the assigned port. Protect the printed URL; do not write it to a shared log. By default each process issues a fresh login token. A browser with a still-valid cookie can remain signed in at the same origin.

Use the printed URL in a browser or enter the port and the value after `?token=` in a trusted local connection in the companion App. Update the connection token when reopening after a server restart. The App is a separate DevEco Studio project. It does not host Node or start the server. An upgrade requires a compatible signing identity.

## Platform behavior

- DSH supplies page menus. When the page leaves a text selection's context menu to ArkWeb, the App offers **Copy**. A foreground local App window can show a public directory or a file's parent in File Manager. Opening in the default application only shows an unsupported notice. Plain browsers and broker connections receive no local file bridge.
- PDF and spreadsheet viewers are part of the Web client. The package includes LibreOffice Kit `0.2.5` with its portable `0.2.4` WASM engine. It converts Office documents to PDF, using `/system/fonts` unless configured otherwise. Missing fonts can change layout. Native interactive Office editing, Electron Desktop and Computer Use are outside this distribution.
- Local command tools use `/usr/bin/zsh -f`, keeping the tool name `bash`. Use zsh syntax. Start a child shell instead of replacing an interactive shell with `exec`. A restricted process table may prevent exact idle detection. Remote providers do not inherit a locally inferred shell.
- The standard Linux and macOS command sandboxes are unavailable. Restricted command execution fails with `SANDBOX_UNAVAILABLE` instead of silently running the command without isolation. The launcher does not change the default permission policy. The signed file lock and exclusive file publication addon does not provide command isolation.
- For a local plugin, prefer `file:` if you want its installed copy removed from disk. In the default hoisted layout, pnpm 11.28.5 can leave a `link:` symlink after removing the dependency and deactivating the bundle.

The HarmonyOS build uses the PDF.js compatibility build in the sidebar and its Worker. The document check runs both packaged preview Workers, checks PDF text and drawing instructions after conversion, and verifies that the single A1 cell in each spreadsheet fixture has a finite row position. Check final page display in ArkWeb on the device.

## Building from the checkout

Use an ARM64 HarmonyOS PC, the oheco LLVM tools, `binary-sign-tool`, Git, curl, tar, Python 3.14 and a bootstrap Node 24. `XDG_CACHE_HOME` and `TMPDIR` must point to separate, writable private directories. Run from a complete committed checkout. Build IDs are single-use: `fetch` prepares locked inputs through the local proxy on port 10808, and `prepare` creates an independent offline tree. A new lockfile may need a fresh `fetch` to warm pnpm's policy records.

```sh
node ohos/build.mjs fetch inputs-1
node ohos/build.mjs prepare release-1
node ohos/build.mjs build release-1
node ohos/build.mjs check release-1
node ohos/build.mjs run release-1 node ohos/test-web.mjs
node ohos/build.mjs run release-1 node ohos/test-documents.mjs
node ohos/build.mjs deploy release-1
python3 -B ohos/package.py release-1
```

The build tree and its `dist` output are under `$XDG_CACHE_HOME/dsh-0.3.0-rc.2-ohos.1/builds/release-1`. The upstream workspace lock and `ohos/inputs.json` pin the package and tool inputs. The build signs the upstream OpenHarmony bundler binaries and uses the same-version Lightning CSS WASM build. The `0.1.10` JavaScript loader uses its supported local-build path with the public `0.1.9` N-API target compiled from the separately pinned upstream source. No Linux binary or platform override is used. See `ohos/app/README.md` in the checkout for App build and device checks.

## Testing a local candidate

After packaging, prepare an offline preview from the archive and verified downloads. Choose an unused build ID for each new build. The launcher selects its own Node and `$XDG_CONFIG_HOME/dsh-trial-0.3.0-rc.2-ohos.1` for the process only. With no arguments, it starts Web on an available loopback port. Stop with Ctrl+C (exit 130). Automated tests use disposable profiles.

```sh
cache="${XDG_CACHE_HOME:?}/dsh-0.3.0-rc.2-ohos.1"
node ohos/prepare-trial.mjs release-1
node ohos/test-web.mjs --trial "$cache/preview-release-1/dsh"
python3 -B ohos/test-install.py --candidate "$cache/builds/release-1/dist/deepseek-harness-0.3.0-rc.2-ohos.1.tgz"
```

The installation check uses `oo` and the public catalog through the proxy, substituting only the candidate in a temporary index. After publication, use `--official` instead of `--candidate <archive>`. To exercise the App's compiled login code, run `zsh -f ohos/build-app-probe.zsh <private-app-build>` after the unsigned App build and pass `--app-probe <private-app-build>/app-probe` to the installation check. This does not sign or install the App. Confirm menu clicks, system file handling and document display in a signed App on the device.
