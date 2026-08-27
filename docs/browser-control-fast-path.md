# Nova browser-control fast path

Simple browser tab operations do not use screenshots or the Computer Agent.

```text
speech/text
  -> local browser intent parser (or one Desktop Agent interpretation)
  -> validated browser request
  -> localhost Browser Bridge
  -> exact Chrome tab IDs
  -> programmatic re-enumeration and verification
```

## Supported direct actions

- `browser.list_tabs`
- `browser.get_active_tab`
- `browser.find_tabs`
- `browser.activate_tab`
- `browser.close_tab`
- `browser.close_tabs`
- `browser.reload`
- `browser.back`
- `browser.forward`
- `browser.open_url`

Selectors are bounded to hostname, exact/contained title, URL, tab ID, or the
active tab. The model cannot add arbitrary extension parameters.

## Control-surface protection

The configured protected origins are enforced by the Node tool and again by
the extension worker:

```text
http://127.0.0.1:4310
http://localhost:4310
```

Keyboard/window close fallbacks also consult the deterministic active-tab list
before they execute. Computer Agent still has a separate guard for keyboard,
UIA, and pointer attempts against Nova's visible close control.

## Local protocol

The Nova UI owns the same-origin authenticated long-poll. A content script,
injected only into Nova's two localhost origins, relays each bounded command to
the Manifest V3 service worker through extension messaging. The worker executes
the fixed Chrome Tabs operation and returns only its structured result. This
keeps network polling out of the suspendable worker and the content-script
network sandbox. No route lets a web client enqueue commands, and no command
accepts JavaScript, DevTools expressions, or shell text.

## Latency

Browser-direct timing metadata contains intent parsing, tool execution,
programmatic verification, and total duration. Computer vision timing remains
separate so visual-model latency cannot be confused with deterministic browser
latency.
