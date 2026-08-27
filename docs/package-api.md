# Package API

A package is an npm project the Editor loads with `require()` inside its
package-manager utility process. It exports `loadPackage`, `unloadPackage` and,
optionally, `sendMessage` and `addMessagePort`:

```js
async function loadPackage(editor, persistedData) {
  editor.sendMessageToEditor({ type: "show-message", message: "hello" });
}

async function unloadPackage() {}

// Payloads from a module's package_send() and replies from the Editor arrive
// as arrays; other packages send objects.
async function sendMessage(message, source) {}

module.exports = { loadPackage, unloadPackage, sendMessage };
```

`package.json` supplies the package's identity:

| Field                                | Meaning                                                                |
| ------------------------------------ | ---------------------------------------------------------------------- |
| `name`                               | package id, as used in `package_send` and in `keymap`-style references |
| `description`                        | display name in the Packages tab                                       |
| `main`                               | entry point; a package without one is not loadable                     |
| `grid_editor.shortDescription`       | one-line description in the Packages tab                               |
| `grid_editor.componentsPath`         | Svelte components to register for package UI                           |
| `grid_editor.preferenceComponent`    | component shown in the package's preferences                           |
| `grid_editor.mainIcon` / `.menuIcon` | icon paths, resolved as `package://<id>/...`                           |

## Package → Editor

Sent with `editor.sendMessageToEditor({ type, ... })`.

| Type                             | Payload                                 | Effect                                                                                                                                                                |
| -------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `execute-lua-script`             | `script`, `targetDx`, `targetDy`        | run Lua immediately on one module (`-127` for the whole chain). The script is compressed with `GridScript.compressScript` on the way out, so write human-readable Lua |
| `change-page`                    | `num`                                   | switch the chain's active page. Refused while the Editor holds unsaved element edits — see the reply below                                                            |
| `load-profile`                   | `profile`, `dx`, `dy`, `page`           | load a whole profile onto one module page. `profile` is in the shape profiles are shared in                                                                           |
| `load-preset`                    | `preset`, `dx`, `dy`, `page`, `element` | load one element preset. Refused if the preset type does not fit the element                                                                                          |
| `add-action` / `remove-action`   | `info` / `actionId`                     | add or remove a config block contributed by this package                                                                                                              |
| `show-message`                   | `message`, `messageType`                | user-visible notification                                                                                                                                             |
| `debug-error`                    | `message` or `error`                    | line in the package debug log                                                                                                                                         |
| `persist-data`                   | `data`                                  | store data for this package; handed back to `loadPackage` next time                                                                                                   |
| `send-package-message`           | `targetPackageId`, `message`            | deliver a message to another loaded package. Intercepted by the package manager and never reaches the renderer                                                        |
| `create-window` / `close-window` | window options / `windowId`             | open or close a package window                                                                                                                                        |

## Editor → package

Replies arrive through `sendMessage` as an array, in the same channel as module
reports, with the reply tag first.

| Reply                 | Payload               | Meaning                                                               |
| --------------------- | --------------------- | --------------------------------------------------------------------- |
| `page-change-failed`  | page, reason          | `change-page` was refused, usually by unsaved element edits           |
| `load-profile-done`   | dx, dy, page          | profile loaded                                                        |
| `load-profile-failed` | reason                | no such module page, or the profile could not be parsed               |
| `load-preset-done`    | dx, dy, page, element | preset loaded                                                         |
| `load-preset-failed`  | reason                | no such element, incompatible type, or the preset could not be parsed |

## Module → package

Lua on a module reaches a package directly:

```lua
package_send("my-package", "hello", 1, 2.5)
```

The package manager strips the package id and hands the rest to `sendMessage` as
an array, with the reporting module's position as the second argument:

```js
async function sendMessage(args, source) {
  // args   -> ["hello", 1, 2.5]
  // source -> { dx: 1, dy: 0 }
}
```

The payload is assembled by string concatenation on the module and parsed as JSON
by the Editor, so a quote or backslash inside a Lua string will break the parse —
escape them on the device side. Payloads are bounded by the module's 1024 byte
transaction buffer; an over-long one is dropped with `#packageMessageTooLong` on
Lua stderr rather than sent half-written.

## Developing a package locally

**Packages → Add local package**, pointing at the package directory. The package
manager watches the directory and offers to reload on change; enable
`packageDeveloper` in preferences for the debug log. `packages/context-bridge` in
this repository is a worked example with no dependencies and no build step.
