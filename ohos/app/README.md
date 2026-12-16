# DSH HarmonyOS App · Connection Manager

English | [中文](README.zh.md)

Manage saved local and remote DSH connections and open a workspace in a full-window WebView. With a trusted local connection, use the DSH page menu to show a folder in File Manager. See [validation notes](VALIDATION.md) for what has been tested on each version.

## Open in DevEco

The App and CLI/Web runtime version is `0.3.0-rc.2-ohos.1`. The App versionCode is `1000013`.

1. Open the project root containing [build-profile.json5](build-profile.json5).
2. Use the built-in HarmonyOS SDK with ARM64 support. The target and minimum API are both `6.1.0(23)`. The module supports phone, tablet and 2in1 devices; its forms scroll and adapt to the available window width.
3. Configure your own App signing and Build/Run `entry`. The export contains no personal signing identity or profile.

The display name is `Deepseek Harness` and the bundle name is `org.oheco.deepseekharness`. An in-place upgrade also requires a compatible signing identity. The module needs Internet permission. It contains the broker C SDK, complete pinned dependency sources and ARM64 static libraries. Its [native documentation](entry/src/main/cpp/README.md) owns the dependency and rebuild details.

## Add and edit connections

The home page lists saved connection names and modes. Tap the central bottom `+`, then choose **Local mode** or **Remote mode**. The chosen mode stays fixed on its settings page. Tap a saved connection to open it. Swipe it left, on phones and computers alike, to show its other actions; use **Edit** there to change the name or settings, or delete the connection. Only the connection open in the current window shows a button directly on its row: **Disconnect**. **Save** sits on the right of the navigation title bar; **Test connection** and, when editing, **Delete connection** sit together at the bottom.

The App saves at most 100 connection records in private preferences. Each record contains the DSH token and, for remote connections, the peer password, network path, a native login-session reference and the last successful local port. Native private storage holds access and refresh credentials; account passwords are discarded after login. Legacy records retain their static bearer until a fresh login replaces it. A successful save immediately updates the displayed list and the settings used by Edit and Open. A failed save retains the previous list. Unreadable or unsupported preferences require retry before editing; the App does not replace them with an empty list.

### Local mode

Start the matching DSH runtime on the same device with a fixed port:

```sh
DSH_HOME="${XDG_CONFIG_HOME:?}/deepseek-harness" dsh web --host 127.0.0.1 --port 3080 --no-open
```

Use the value after `?token=` in the URL printed by `dsh web`. The server generates a fresh token each time it starts; update the saved connection before signing in again. Do not share the URL or log it to a shared folder.

In the App, enter a name, the local port (default `3080`) and that token (initially empty). **Test connection** uses a fresh token exchange, then reads the authenticated DSH homepage. Its label stays centered; an independently positioned icon to its left spins while testing and becomes a green check on success or a red cross on failure. Test and Delete labels both use size 14. Draft inputs are retained. Changing connection settings clears the previous result. Failure details distinguish a rejected token, refused request, unreachable service and a different service on the port. **Save** in the title bar saves the settings; a successful test is not required to save them.

The App connects to `127.0.0.1`. It does not start Node or DSH; a terminal or another permitted environment must already run the service.

### Remote mode

1. Enter your broker service HTTPS address, account and account password. New service addresses start empty. All management and signaling connections require HTTPS/WSS with a system-trusted certificate and a matching hostname.
2. Sign in and select an online broker from that account's list. Offline brokers remain visible and cannot be selected.
3. Enter a connection name, that broker's **connection password**, the remote DSH port (default `3080`) and the DSH token. These are independent of the management account password.
4. Test the connection or use **Save** in the title bar. The remote broker must be running and authorize TCP access to its `127.0.0.1:<DSH port>` target.

Below the connection name, the settings page shows the signed-in service address and account, then the selected broker. Each has a **Modify** button. Service edits return to the existing settings page after login and, when needed, broker selection. Cancelling restores the previous identity; selecting a different broker clears its connection password.

**Network path** chooses how a remote connection reaches its broker. **Automatic**, the default and the setting of connections saved before this option existed, connects directly when possible and otherwise relays through the service's TURN server. **Direct only** never relays and fails when no direct path exists. **Relay only** sends all traffic through the relay, which adds latency and uses relay bandwidth. Before connecting, it confirms that the account has relay enabled and the service offers TURN; it never falls back to a direct path. A changed path applies to the next test or open.

The App has no custom CA import or trust override. It reads version-one connection settings and writes version two; older Apps cannot read version two. New refresh-enabled login requires a broker 0.5.0 control service. Existing static-bearer records need one fresh login to gain automatic refresh. Subsequent access-token renewal is persisted without another password entry; revoked accounts or expired refresh authority require sign-in again.

The native SDK handles WSS signaling, peer authentication, traversal and relay. Its local TCP mapping remains the WebView's loopback address throughout recovery. The first mapping requests an OS-selected port; subsequent opens prefer the saved successful port. A local listener bind failure alone falls back to a new random port, which replaces the saved preference. Reconnect retains the live listener. Reusing the port preserves the browser origin and its cache; cache headers remain the service's responsibility. A new authenticated WebView first binds a blank page on the UI thread, then expires only the DSH authentication cookie of that loopback host and port with the root path before navigation. Restoring an authenticated renderer preserves its cookies and last in-app address.

A test closes its temporary mapping. A successful open transfers ownership to the window's WebView. Returning to the connection list hides the most recent page and retains its controller, document, route, history and mapping. Opening the same settings resumes that page without another token probe when healthy. Switching settings or using Disconnect waits for actual teardown before creating another owner. Transport loss retains the page and listener; the top-center indicator shows SDK recovery. Paused or failed recovery shows Reconnect and Back; terminal account expiry requests sign-in. Ordinary recovery does not reload the page. Only an exited renderer is recreated after endpoint recovery. A wrong DSH token leaves broker login intact.

The [native integration](entry/src/main/cpp/broker/README.md) uses the unmodified broker 0.5.0 SDK. Older peers can still recover mapping service, but continuation of existing TCP/WebSocket sockets requires the newer recovery protocol at both peers and the control service. The App does not change broker token lifetimes or DSH service behavior.

## Multiple windows

Each window keeps one open connection, so several connections can stay open at the same time. **New window** among a saved connection's swipe actions opens that connection in a new window, on phones as well as computers. Launching the App again from its icon brings the most recently active window forward. For a connection that is open or opening in another window, **Switch to window** replaces **New window**; that action, or tapping the connection itself, brings the holding window forward instead of opening the connection twice. **Edit** stays unavailable for that connection until its window closes it. The window title shows the name of its open connection.

Every window owns an independent native broker channel with its own client, peer and loopback listener, so windows never share a mapping. Closing a window releases only its own channel, and Disconnect or another selection in one window does not affect the others. At most 64 channels exist at once. Saved-list changes in one window appear in the others, and each save applies to the latest saved list, so concurrent edits keep each other's entries. Cookie preparation affects only the new connection's own loopback origin, so the other windows stay signed in.

## WebView and appearance

The WebView occupies the content area and rotates when system rotation lock is off. The connection list and settings stay in portrait. System Back closes the selection menu or search, follows Web history within the connection origin and skips the initial blank page. Returning to connections retains the workspace. On desktop, **Ctrl+Shift+L** returns directly and **Ctrl+F** opens search.

DSH supplies page menus. When the page leaves a context menu to ArkWeb and text is selected outside a password field, the App offers only **Copy**. ArkWeb copies the selection to the device clipboard. Press **Esc** or click outside the menu to dismiss it.

The connection list and forms use native HarmonyOS Navigation and NavDestination pages with default transitions and the system back button. They follow the system light/dark theme. System bars remain transparent: the App's background (`#FFFFFF` light, `#151517` dark) extends behind the status bar and bottom gesture area, with readable system-bar text and icons. Controls remain in safe areas. Settings Scroll fills the page width so its scrollbar stays at the screen edge; horizontal padding and maximum widths apply to its content, with bottom actions aligned to the form. The loading cover stays through the initial blank page until the connection page finishes loading. Cookie preparation or navigation failure keeps a visible error and the return action. A main-page HTTP or network failure stays visible with its status or error code and a **Return to connections** action; paint and page completion cannot dismiss it. Errors from subresources do not replace the page. Native overlays read the active page's theme colors.

## Local file actions

These actions are available by default only in the App's authenticated local DSH homepage. Use a service you trust, not a forwarded port. A broker connection, embedded preview or ordinary browser opened from the terminal gets no system file bridge. Selecting an action with a click, tap or keyboard activation in the focused window is required. To avoid sharing a path, do not invoke the action. Preview, copy and download work independently.

**Show in folder** sends only the directory URI to Huawei File Manager. For a file, the manager opens its parent folder; it may not highlight the file. The App does not need to read directory contents or grant file access.

**Open with default app** only shows a notice that the action is not supported yet. It does not send the file path to the App, request permission or launch a viewer. To open the original, use **Show in folder** and open the file from File Manager.

Use a complete, accessible local path under `/storage/Users/currentUser`. The App rejects links, hidden entries, `AppData`, traversal, abbreviated paths and URL or shell syntax. After a new document loads, disconnect and reopen the saved connection to restore the actions. A refusal or timeout does not retry the launch; check the target application before trying again.

## File previews and downloads

The App repairs ArkWeb's internal resource-address parsing before the page starts, so file previews also work with an unmodified remote DSH runtime. The compatibility check covers `dsh-resource://` and `sidebar://` addresses; browsers that already parse them correctly keep their native behavior.

Downloads from the active connection, including Session-log ZIP exports, use the WebView's authenticated native download. When the file is ready, the system save dialog lets you choose **Download** or another folder and confirm the name. A success message appears after the selected file has been written and synchronized. Cancelling removes the temporary download; download and save failures are reported separately. Each window handles one download or save at a time. Disconnecting, switching connections or destroying the page cancels its pending download or save dialog result; a copy you already authorized finishes before cleanup completes.

## Diagnostic logs

**Diagnostic logs** in the connection-list title bar lets you view, refresh and copy the App-private connection journal. Records survive App restarts, with at most 2 MiB retained; copying includes every retained record. The connection diagnostics reference ([English](CONNECTION_DIAGNOSTICS.md), [中文](CONNECTION_DIAGNOSTICS.zh.md)) describes collection, redaction and stage fields.

## Local verification and export

From the checkout root, use Node 24 with the repository's TypeScript dependency available. For the unsigned ARM64 build, set `TOOLS` to the absolute HarmonyOS command-line tools directory. Supply an existing `TMPDIR` and a new output directory under `XDG_CACHE_HOME`.

```sh
node --test ohos/app/tests/*.test.mjs
node ohos/app/tests/build-unsigned.mjs "$TOOLS" "$XDG_CACHE_HOME/dsh-app-check"
```

The [build check](tests/build-unsigned.mjs) copies an unsigned source project and uses the SDK's own OHPM and Hvigor. Command-line tools `26.0.0.201` reject an explicit compile API of 23 (`00303313`), so the project uses the built-in compiler. Only the private, case-sensitive cache copy disables `caseSensitiveCheck`: the SDK otherwise tries to enumerate inaccessible parent directories. The result is an unsigned debug HAP, not a device test.

To archive the committed App project, run `python3 -B ohos/package-app.py --output /absolute/file.zip` from the checkout root. Uncommitted edits are not part of this archive.
