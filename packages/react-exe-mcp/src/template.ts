/**
 * Predeclared ui:// template (MCP Apps, SEP-1865).
 *
 * The template is a fixed shell hosts can security-review at connection
 * time. It performs the ui/initialize handshake, waits for
 * ui/notifications/tool-result, and renders the server-compiled artifact
 * HTML (structuredContent.html) in a nested sandboxed iframe
 * (allow-scripts only — no same-origin, no forms, no popups).
 *
 * The artifact HTML itself carries a deny-by-default CSP from
 * exportToHtml; the resource _meta.ui.csp declared in server.ts is the
 * host-enforced outer layer.
 */
export const TEMPLATE_URI = "ui://react-exe/renderer.html";

export const TEMPLATE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>react-exe renderer</title>
<style>
  html, body { margin: 0; padding: 0; height: 100%; font-family: system-ui, sans-serif; }
  #status { padding: 16px; color: #666; font-size: 14px; }
  #frame { display: none; width: 100%; height: 100%; border: 0; }
</style>
</head>
<body>
<div id="status">Waiting for component…</div>
<iframe id="frame" sandbox="allow-scripts" title="Rendered React component"></iframe>
<script>
(function () {
  var status = document.getElementById("status");
  var frame = document.getElementById("frame");
  var nextId = 1;

  function send(message) {
    window.parent.postMessage(message, "*");
  }

  function render(result) {
    var structured = result && result.structuredContent;
    if (structured && structured.ok && typeof structured.html === "string") {
      frame.srcdoc = structured.html;
      frame.style.display = "block";
      status.style.display = "none";
      if (structured.title) document.title = structured.title;
      return;
    }
    var text = "";
    if (result && Array.isArray(result.content)) {
      text = result.content
        .filter(function (c) { return c && c.type === "text"; })
        .map(function (c) { return c.text; })
        .join("\\n");
    }
    status.textContent = text || "Component could not be rendered.";
    status.style.color = "#dc2626";
    status.style.whiteSpace = "pre-wrap";
  }

  window.addEventListener("message", function (event) {
    var message = event.data;
    if (!message || message.jsonrpc !== "2.0") return;
    if (message.id === 1 && (message.result || message.error)) {
      send({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} });
      return;
    }
    if (message.method === "ui/notifications/tool-result") {
      render(message.params);
    }
    if (message.method === "ui/notifications/tool-cancelled") {
      status.textContent = "Render cancelled.";
    }
  });

  send({
    jsonrpc: "2.0",
    id: nextId++,
    method: "ui/initialize",
    params: {
      appInfo: { name: "@slaps/react-exe-mcp", version: "0.1.0" },
      appCapabilities: {},
      protocolVersion: "2026-01-26"
    }
  });
})();
</script>
</body>
</html>
`;
