# Troubleshooting

Diagnostic guides for slow conversation loads, Web Push registration issues, and Paseo 0.19 host connection errors.

## Slow conversations & timeline diagnostics

A conversation that takes more than 3 seconds to appear is logged on the server without message content. Inspect recent entries with:

```sh
litepaseo logs -n 2000 | grep timeline_slow
```

### Server-side report (`timeline_slow`)

- `fetchMs`: daemon timeline history read time (a closed agent is resumed from disk first).
- `attempts`, `failures`: retry counts during loading.
- `subscribeMs`: legacy field (currently `null`; timeline views read projected tails on demand).

### Browser-side report (`timeline_slow_client`)

- `connectedMs`: when the stream connected. A late `connectedMs` with no matching `timeline_slow` means the request took that long to reach the server—typically a connection the browser reused after sleep or a network change.
- `firstByteMs`: when the first bytes arrived. A late `firstByteMs` after an early `connectedMs` usually means an intermediary (reverse proxy or tunnel) buffered the response.
- `rowsMs`: when rows arrived (`null` if you navigated away first).
- `renderMs`: client-side render time.
- `backgroundMs`, `visibleForMs`: how long the page had just spent in the background before becoming visible.
- Client & transport metadata: `engine`, `os`, `standalone` (for an installed web app; never the raw user-agent string), `protocol` (`h2`, `h3`, etc.), and `encoding`.
- Stream arrival profile: `chunks`, `characters`, `arrivals` (time and size of the first 10 pieces), `lastChunkMs`, and `maxGapMs` / `maxGapEndMs` (longest silence between pieces). A long gap ending right before rows arrive indicates buffering along the path rather than slow generation.

### Plain snapshot vs. live stream

A conversation opens with a plain HTTP request (`GET …/timeline/latest`) for its latest rows; its live SSE stream then resumes from them and carries only changes. Because a plain response has a definite end, proxies do not buffer its tail the way some buffer long-lived streams. Reports record how the first rows arrived (`via`: `latest`, or `stream` when the plain request failed).

While a conversation is still loading after 3 seconds, the UI indicates what it is waiting on: the plain request (`Still loading this conversation`), or—when falling back to the stream—the connection to LitePaseo, the network, or the host.

### Proxy compression & stream buffering

Live streams and API responses of 1 KB or more are compressed with Brotli or gzip when the browser accepts it (typically shrinking initial conversation loads 3–6×). Every stream event is flushed immediately when written.

If a reverse proxy between your browser and LitePaseo mishandles compressed SSE streams, disable compression and restart:

```sh
litepaseo config set compression off
litepaseo restart   # or: litepaseo service restart
```

Some proxies also hold a stream's latest bytes until more arrive, so LitePaseo appends a small comment padding after each live update burst.

## Web Push registration errors

If turning notifications on fails with **"Registration failed - push service error"**, the browser could not reach its own push service (LitePaseo is not involved yet):

- **Brave** disables push by default. Open `brave://settings/privacy`, enable **Use Google services for push messaging**, restart Brave, and try again.
- **Chromium builds without Google services** (many Linux distro packages, ungoogled-chromium) cannot receive Web Push. Use Google Chrome, Edge, or Firefox.
- **Chrome or Edge**: open `chrome://gcm-internals` (`edge://gcm-internals`). If **Connection State** is not `CONNECTED`, a proxy, VPN, or firewall is blocking the push service (Chrome needs `mtalk.google.com:5228` and `fcm.googleapis.com`).
- **Private / incognito windows** do not support Web Push.
- **iPhone / iPad (iOS / iPadOS)**: install LitePaseo via Safari → Share → **Add to Home Screen** first, then open the installed app to enable push notifications.
- **Apple devices (Safari, iOS, iPadOS)**: configure a valid contact address once with `litepaseo config set push-subject mailto:you@example.com` and restart LitePaseo.

## Remote daemon restarts & updates

Remote daemon lifecycle operations (**Restart** and **Update & restart** in **Host settings**) continue running on the LitePaseo server if you leave the page; reopen the host's settings page to check progress.

Completion requires observing a replacement daemon process, and updates also verify its running version. Because operation tracking is kept in memory on the LitePaseo server, a LitePaseo server restart clears in-progress job state—check the host's reported version and status before retrying an uncertain restart or update.

## Paseo 0.19 relay encryption & host key changes

Paseo 0.19 requires protected end-to-end encryption for relay connections by default and alerts when a saved host's daemon public key changes:

- **Relay encryption error**: make sure both LitePaseo (`>= 0.16.0`) and your Paseo daemon are up to date, and re-add the host using a fresh pairing offer if the old entry predates protected relay security.
- **Changed daemon key warning**: verify that the daemon on your host was legitimately reinstalled or re-keyed, then remove and re-add the host in **Hosts** with a fresh pairing offer.
