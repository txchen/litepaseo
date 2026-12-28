import { createHash } from "node:crypto";
import type { App } from "./route-context.ts";

export const GENUI_SANDBOX_PATH = "/__genui-sandbox";

export const GENUI_SANDBOX_CSP = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "worker-src 'none'",
  "frame-src 'none'",
  "frame-ancestors 'self'",
].join("; ");

const SANDBOX_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style id="lp-base">
:where(*), :where(*)::before, :where(*)::after { box-sizing: border-box; }
:where(html, body) {
  margin: 0;
  padding: 0;
  background: transparent;
  color: var(--fg);
  font: var(--chat-font-size, 14px)/1.5 var(--font);
  overflow-x: hidden;
}
:where(#lp-genui-root) {
  display: flow-root;
  width: 100%;
  padding: 12px;
  overflow-x: auto;
  overflow-wrap: anywhere;
}
:where(h1,h2,h3,h4) { margin: 0 0 .5em; line-height: 1.25; font-weight: 600; }
:where(h1) { font-size: 1.6em; }
:where(h2) { font-size: 1.35em; }
:where(h3) { font-size: 1.15em; }
:where(h4) { font-size: 1em; }
:where(code,kbd,pre,samp) { font-family: var(--mono); }
:where(code,.pill) { background: var(--surface-2); border-radius: 4px; padding: .1em .35em; font-size: .9em; }
:where(img,svg,video,canvas,input,select,textarea) { max-width: 100%; }
:where(button,input,select,textarea) {
  font: inherit;
  color: inherit;
  margin: 0;
  accent-color: var(--accent);
}
:where(button,input:not([type=range],[type=checkbox],[type=radio]),select,textarea) {
  padding: 6px 10px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-0);
}
:where(button,summary,input[type=range]) { cursor: pointer; }
:where(button) { background: var(--surface-2); }
:where(button:hover) { border-color: var(--accent); }
:where([aria-invalid=true]) { border-color: var(--danger); }
:where(mark) { background: var(--warn-soft); color: var(--warn); }
:where(:disabled) { opacity: .55; cursor: default; }
:where(:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
:where(input[type=range]) { width: 100%; vertical-align: middle; }
:where(table) { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
:where(th,td) { text-align: start; padding: 6px 9px; border-bottom: 1px solid var(--border); }
:where(th) { background: var(--surface-2); }
:where(summary) { font-weight: 600; }
:where(hr) { margin: 1em 0; border: 0; border-top: 1px solid var(--border); }
:where(.card,details) { background: var(--surface-1); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px; }
:where(.row:not([hidden])) { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
:where(.grid:not([hidden])) { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,160px),1fr)); gap: 10px; }
:where(.pill) { border-radius: 999px; padding: 2px 8px; }
:where(.primary) { background: var(--accent); color: var(--accent-fg); border-color: var(--accent); }
:where(.muted) { color: var(--fg-muted); }
</style>
<style id="lp-theme"></style>
</head>
<body>
<div id="lp-genui-root"></div>
<script>
(function () {
  // Capture native primitives before any untrusted script runs.
  var nativeNow = Date.now;
  var NativeMessageChannel = window.MessageChannel;
  var userActivation = navigator.userActivation || null;
  var userActivationProto = typeof UserActivation === "function" ? UserActivation.prototype : null;
  var isActiveDesc = userActivationProto ? Object.getOwnPropertyDescriptor(userActivationProto, "isActive") : null;
  var readUserActive = userActivation && isActiveDesc && typeof isActiveDesc.get === "function"
    ? isActiveDesc.get.bind(userActivation)
    : null;
  var parentWin = window.parent;
  var parentPost = parentWin && parentWin !== window ? parentWin.postMessage.bind(parentWin) : null;

  var hash = location.hash || "";
  var match = /(?:^#|&)id=([^&]+)/.exec(hash);
  var id = match ? decodeURIComponent(match[1]) : "";
  var ns = "lp-genui";
  var root = document.getElementById("lp-genui-root");
  var themeEl = document.getElementById("lp-theme");
  var mounted = false;
  var preview = false;
  var lastHeight = -1;
  var rafId = 0;
  var lastActionAt = 0;

  var channel = typeof NativeMessageChannel === "function" ? new NativeMessageChannel() : null;
  var port = channel ? channel.port1 : null;
  var portPost = port ? port.postMessage.bind(port) : null;

  function post(payload) {
    if (preview || !id || !portPost) return;
    payload.ns = ns;
    payload.id = id;
    portPost(payload);
  }

  function isUserActivated() {
    if (!readUserActive) return false;
    try {
      return !!readUserActive();
    } catch (e) {
      return false;
    }
  }

  function applyTheme(theme) {
    if (!theme || typeof theme !== "object") return;
    var vars = theme.vars && typeof theme.vars === "object" ? theme.vars : {};
    var lines = [];
    for (var key in vars) {
      if (Object.prototype.hasOwnProperty.call(vars, key) && /^--[a-zA-Z0-9_-]+$/.test(key)) {
        var val = String(vars[key] ?? "").replace(/[;{}<>]/g, "").trim();
        if (val) lines.push(key + ":" + val + ";");
      }
    }
    themeEl.textContent = ":root{" + lines.join("") + "}";
    var dark = !!theme.dark;
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    window.dispatchEvent(new CustomEvent("litepaseo:theme", { detail: { dark: dark, vars: vars } }));
  }

  function scheduleMeasure() {
    if (rafId) return;
    rafId = requestAnimationFrame(function () {
      rafId = 0;
      // A body sized to 100vh would otherwise keep a collapsed card at its peak height.
      var h = Math.ceil(root.getBoundingClientRect().height);
      if (lastHeight === -1 || Math.abs(h - lastHeight) >= 2) {
        lastHeight = h;
        post({ type: "height", height: h });
      }
    });
  }

  function dispatchBridge(kind, text) {
    if (preview || !isUserActivated()) return false;
    var now = nativeNow();
    if (now - lastActionAt < 350) return false;
    var value = typeof text === "string" ? text.trim() : String(text ?? "").trim();
    if (!value) return false;
    if (value.length > 8000) value = value.slice(0, 8000);
    lastActionAt = now;
    post({ type: kind, text: value });
    return true;
  }

  Object.defineProperty(window, "litepaseo", {
    value: Object.freeze({
      draft: function (text) { return dispatchBridge("draft", text); },
      send: function (text) { return dispatchBridge("send", text); },
    }),
    configurable: false,
    writable: false,
  });

  function setZoom(percent) {
    // Root zoom shrinks the CSS viewport. Compensate so responsive SVGs also magnify.
    document.documentElement.style.zoom = percent + "%";
    if (root !== document.body) root.style.width = percent + "%";
  }

  function mount(html, theme, options) {
    if (mounted) return;
    mounted = true;
    preview = options.preview === true;
    if (!preview && options.images) {
      var urls = options.images.map(function (blob) { return blob && URL.createObjectURL(blob); });
      window.addEventListener("pagehide", function (event) {
        if (!event.persisted) urls.forEach(function (url) { if (url) URL.revokeObjectURL(url); });
      });
      html = html.map(function (part) {
        return typeof part === "number" ? urls[part] || "data:," : part;
      }).join("");
    }
    var parsed = new DOMParser().parseFromString(String(html || ""), "text/html");
    if (preview) {
      document.title = parsed.title;
      document.getElementById("lp-base").textContent = options.svg
        ? "body{margin:0;background:white;color:black}main>svg{display:block;margin:auto;max-width:100%;height:auto}"
        : "body{background:Canvas;color:CanvasText}";
      document.body.replaceChildren();
      root = document.body;
      if (options.svg) {
        root = document.createElement("main");
        document.body.appendChild(root);
      } else {
        ["class", "id", "style", "dir", "lang"].forEach(function (key) {
          if (parsed.body.hasAttribute(key)) root.setAttribute(key, parsed.body.getAttribute(key));
          if (parsed.documentElement.hasAttribute(key)) document.documentElement.setAttribute(key, parsed.documentElement.getAttribute(key));
        });
      }
    }
    applyTheme(theme);
    if (preview) setZoom(options.zoom);
    var scripts = [];
    Array.from(parsed.head.children).forEach(function (node) {
      var name = (node.localName || "").toLowerCase();
      if (preview && name === "style") document.head.appendChild(node.cloneNode(true));
      else if (name === "style") {
        var s = document.createElement("style");
        s.textContent = node.textContent || "";
        document.head.appendChild(s);
      } else if (name === "script") {
        scripts.push(node);
      }
    });
    function cloneAndCollect(node) {
      if (node.nodeType === 1) {
        var name = (node.localName || "").toLowerCase();
        if (name === "script") {
          scripts.push(node);
          return null;
        }
        if (name === "template" && node.content) {
          var tpl = document.createElement("template");
          Array.from(node.attributes).forEach(function (attr) {
            tpl.setAttribute(attr.name, attr.value);
          });
          tpl.content.appendChild(document.importNode(node.content, true));
          return tpl;
        }
      }
      var copy = node.cloneNode(false);
      if (node.nodeType === 1) {
        Array.from(node.childNodes).forEach(function (child) {
          var next = cloneAndCollect(child);
          if (next) copy.appendChild(next);
        });
      }
      return copy;
    }
    if (preview) {
      // Adopt the parsed nodes directly to avoid a second tree for large documents.
      parsed.body.querySelectorAll("script").forEach(function (script) {
        scripts.push(script);
        script.remove();
      });
      while (parsed.body.firstChild) root.appendChild(parsed.body.firstChild);
    } else {
      Array.from(parsed.body.childNodes).forEach(function (child) {
        var next = cloneAndCollect(child);
        if (next) root.appendChild(next);
      });
    }
    scripts.forEach(function (oldScript) {
      var el = document.createElement("script");
      Array.from(oldScript.attributes).forEach(function (attr) {
        el.setAttribute(attr.name, attr.value);
      });
      el.textContent = oldScript.textContent || "";
      root.appendChild(el);
    });
    Promise.resolve().then(function () {
      document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
      window.dispatchEvent(new Event("load"));
      if (!preview) scheduleMeasure();
    });
    if (preview) return;
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(scheduleMeasure).observe(root);
    }
    scheduleMeasure();
    setTimeout(scheduleMeasure, 120);
  }

  window.addEventListener("error", function (event) {
    var msg = String(event.message || "Script error");
    if (/^ResizeObserver loop/i.test(msg)) return;
    post({ type: "error", message: msg });
  });
  window.addEventListener("unhandledrejection", function (event) {
    var reason = event.reason;
    var msg = reason && reason.message ? reason.message : String(reason || "Unhandled rejection");
    post({ type: "error", message: msg });
  });
  window.addEventListener("securitypolicyviolation", function (event) {
    var directive = event.violatedDirective || event.effectiveDirective || "CSP";
    post({ type: "csp", message: "Blocked by sandbox policy (" + directive + ")" });
  });

  if (port && channel && parentPost && id) {
    port.onmessage = function (event) {
      var data = event.data;
      if (!data || data.ns !== ns || data.id !== id) return;
      if (data.type === "mount") mount(data.html, data.theme, data);
      else if (preview && data.type === "zoom") setZoom(data.zoom);
      else if (data.type === "theme") applyTheme(data.theme);
    };
    port.start();
    parentPost({ ns: ns, id: id, type: "ready" }, "*", [channel.port2]);
  }
})();
</script>
</body>
</html>`;

export const GENUI_SANDBOX_HASH = createHash("sha256")
  .update(`${SANDBOX_HTML}\n${GENUI_SANDBOX_CSP}`)
  .digest("hex")
  .slice(0, 12);

/** Serves the stateless opaque-origin sandbox shell for inline `app` GenUI blocks. */
export function registerGenUiSandbox(app: App) {
  const etag = `"${GENUI_SANDBOX_HASH}"`;
  app.get(GENUI_SANDBOX_PATH, (c) => {
    const versioned = c.req.query("v") === GENUI_SANDBOX_HASH;
    const cacheControl = versioned ? "public, max-age=31536000, immutable" : "no-cache";
    const headers = {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": cacheControl,
      ETag: etag,
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": GENUI_SANDBOX_CSP,
    };
    if (c.req.header("if-none-match") === etag) {
      return c.body(null, 304, headers);
    }
    return c.body(SANDBOX_HTML, 200, headers);
  });
}
