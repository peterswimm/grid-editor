# Context Bridge

A Grid Editor package that re-maps the modules on your desk as desktop focus
changes. Open Ableton Live and the encoders are Live's; switch to DaVinci
Resolve and they are Resolve's; go back to the Finder and they return to the
firmware's own position-derived mapping.

## How it works

```
package-active-win ─┐
                    ├─► resolver ─► tracker ─► script ─► execute-lua-script ─► module
transport / layer  ─┘   (which      (settle)   (one Lua      change-page
                         context)               packet)
```

1. A focus source reports the focused application, window title and document.
2. The **resolver** picks the first context in `bindings.json` whose `match`
   block fits. First match wins, so the file reads as a priority list.
3. The **tracker** holds the change for a settle time before acting, so
   alt-tabbing through five windows applies one context, not five.
4. The **script** builder emits one Lua snippet per module and sends it as an
   immediate script, addressed to that module's position.

### What actually changes on the module

Nothing is written to flash and no configuration is uploaded. The switch
redefines three Lua globals that the firmware itself declares user-overridable
in `common/src/lua/simplemidi.lua`:

| Global          | Firmware default                       | What the bridge does with it             |
| --------------- | -------------------------------------- | ---------------------------------------- |
| `midi_auto_ch`  | `(gmy() * 4 + gpc()) % 16`             | pins the channel per context, per module |
| `midi_auto_cmd` | 144 for buttons, 176 otherwise         | pins the message type                    |
| `midi_auto_p1`  | `(32 + gmx() * 16 + self:ind()) % 128` | pins CC/note numbers, per element        |

Redefining them re-maps every element on the module at once, in a single packet.
Elements needing a genuinely different _behaviour_ (an encoder that becomes a
relative jog wheel) are swapped with `action_set`, which installs a script from a
file already on the module — also RAM-only.

Every switch emits all three overrides even when the context pins none of them.
A context that stayed silent would otherwise inherit whatever the previous one
installed, so switches are absolute rather than differential.

## Setup

### 1. Install as a local package

In the Editor: **Packages → Add local package**, and point it at this directory.
The Editor loads `index.js` directly, so there is no build step; restarting the
package picks up source changes.

You also want a focus source. `package-active-win` is in the Editor's
recommended list and is what this package expects; install and enable it.

### 2. Store the device agent

Paste this as the **SYSTEM element's setup action** on each module the bridge
should drive, then store the page. It holds the module's copy of the current
context and gives the bridge stable entry points:

```lua
CTX = CTX or { id = 0, name = "" }

function ctx_set(id, name)
  CTX.id = id
  CTX.name = name
  ctx_feedback()
end

function ctx_hello()
  package_send("context-bridge", "hi", 1)
end

function ctx_request()
  package_send("context-bridge", "rq")
end

-- Override with whatever should light up or relabel when the context changes.
function ctx_feedback()
end
```

Call `ctx_hello()` from the same setup action so the module announces itself.
Until a module does, the bridge broadcasts to the whole chain; once modules have
said hello each gets its own script, which is what makes per-position bindings
work.

`ctx_feedback` is deliberately empty. LED and element-name calls are methods on
an element whose signatures differ per element type, so they belong here — in the
Editor, on your hardware — rather than being generated blind by the host.

### 3. Write your bindings

`bindings.json` is created next to `index.js` from `bindings.example.json` on
first load, and re-read whenever it changes on disk.

```json
{
  "version": 1,
  "settings": { "debounceMs": 150, "forwardElementsTo": "" },
  "contexts": [
    {
      "name": "davinci/color",
      "match": { "app": ["DaVinci Resolve*", "Resolve"], "layer": "color" },
      "page": 2,
      "midi": { "channel": 3, "base": 16 },
      "elements": { "0": 16, "1": 17 }
    },
    {
      "name": "ableton/session",
      "match": { "app": "Ableton Live*" },
      "page": 1,
      "midi": { "channel": 0, "base": 32 },
      "modules": { "1,0": { "midi": { "channel": 1 } } }
    }
  ],
  "fallback": { "name": "desktop", "page": 0 }
}
```

| Key                                   | Meaning                                                          |
| ------------------------------------- | ---------------------------------------------------------------- |
| `match.app` / `.title` / `.path`      | reported by the focus source                                     |
| `match.transport` / `.layer`          | pushed in by another source (see below)                          |
| `page`                                | page to switch the chain to; omit to leave the page alone        |
| `midi.channel` / `.command` / `.base` | pin the automatic MIDI mapping                                   |
| `elements`                            | `{ "<element index>": <CC or note number> }`                     |
| `actions`                             | `[{ "element": 3, "event": 0, "file": "01/03/00.cfg" }]`         |
| `modules`                             | per-position overrides, keyed `"dx,dy"` or `"*"`                 |
| `fallback`                            | applied when nothing matches, so the surface stays usable        |
| `settings.announce`                   | `{ "host": ..., "port": 9009 }` — broadcast contexts as UDP JSON |
| `settings.forwardElementsTo`          | package id to forward element reports to                         |

Patterns are case-insensitive, take `*` as a wildcard, and accept an array to
mean any-of. Every field named in a `match` block must hold.

Omitting `file` from an action derives the path the firmware's own `init.lua`
scans at boot: `<page>/<element>/<event>.cfg`, lowercase hex.

Validation reports every problem it finds and drops only the broken contexts, so
one typo does not take the rest of the file down. Problems appear in the package
debug log.

### 4. Sources other than window focus

Anything can push state in over the Editor's package-to-package channel:

```js
sendMessageToEditor({
  type: "send-package-message",
  targetPackageId: "context-bridge",
  message: { type: "context-bridge-set-state", state: { layer: "color" } },
});
```

That is how `match.layer` and `match.transport` get their values — a Resolve page
indicator, a Link transport source, a physical mode button on the Grid itself.

### 5. Handing element events to an application package

Set `settings.forwardElementsTo` to another package id (for example
`package-ableton-js`) and every element report is forwarded to it with the active
context attached. Use this when an application needs its own API driven rather
than MIDI — the module keeps sending MIDI directly, which is always lower latency
than a round trip through the host.

## Known constraints

- **Pages are chain-global.** The Editor sends `PAGEACTIVE` to `DX/DY -127`, so
  one module cannot sit on a different page to its neighbours. Per-module `page`
  is rejected at validation time rather than silently doing something else.
- **The Editor refuses page changes while it holds unsaved element edits.** A
  focus switch that wants a page change will not get one until those are stored
  or discarded. The refusal is surfaced as a notification rather than swallowed,
  so you find out before you wonder why the surface is on the wrong page.
- **The bridge lives in the Editor.** Packages run in the Editor's package-manager
  process, so closing the Editor stops the bridge. `lib/` deliberately imports
  neither Electron nor the Editor API, so the same policy can be driven by a
  standalone daemon later.
- **`lib/contract.js` is a mirror.** The canonical wire contract is
  `grid-protocol`'s `src/device-bridge.ts`. It is copied rather than imported
  because the Editor `require()`s this package from plain Node, and
  `@intechstudio/grid-protocol` ships an ES module with no `"type": "module"`.
  `test/contract.test.js` pins every string that crosses the wire so drift fails
  a test instead of going quiet on the device.

## Tests

```bash
npm test
```

No dependencies and no build step — `node --test` over `test/`.
