import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3456;
const CHROME_PORT = 9223;
const publicDir = path.resolve("dist", "client");
const CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

const VIEWPORTS = [320, 375, 425, 768, 1024, 1280, 1440, 1920];
const ROUTES = [
  "/Boosting-Lab/",
  "/Boosting-Lab/fundamentals",
  "/Boosting-Lab/adaboost",
  "/Boosting-Lab/gradient-boosting",
  "/Boosting-Lab/xgboost",
  "/Boosting-Lab/algorithms",
  "/Boosting-Lab/implementation",
  "/Boosting-Lab/hyperparameters",
  "/Boosting-Lab/advanced",
  "/Boosting-Lab/case-study",
  "/Boosting-Lab/resources",
];

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

// Start simple static file server
const server = http.createServer((req, res) => {
  let pathname = new URL(req.url || "/", `http://${req.headers.host}`).pathname;
  if (pathname === "/" || pathname === "/Boosting-Lab") {
    res.writeHead(302, { Location: "/Boosting-Lab/" });
    return res.end();
  }
  if (pathname.startsWith("/Boosting-Lab/")) {
    pathname = pathname.slice("/Boosting-Lab/".length - 1);
  }
  let filePath = path.join(publicDir, pathname);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, "index.html");
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    if (fs.existsSync(filePath + ".html")) {
      filePath = filePath + ".html";
    } else {
      filePath = path.join(publicDir, "404.html");
    }
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { "Content-Type": mimeTypes[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
});

async function main() {
  await new Promise((resolve) => server.listen(PORT, resolve));
  console.log(`Test server running on port ${PORT}`);

  // Launch headless Chrome
  const chrome = spawn(CHROME_PATH, [
    "--headless=new",
    `--remote-debugging-port=${CHROME_PORT}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-gpu",
    "about:blank",
  ]);

  // Wait for Chrome remote debugging to be ready
  let wsUrl = null;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 300));
    try {
      const res = await fetch(`http://127.0.0.1:${CHROME_PORT}/json/version`);
      const data = await res.json();
      wsUrl = data.webSocketDebuggerUrl;
      if (wsUrl) break;
    } catch {}
  }

  if (!wsUrl) {
    console.error("Failed to connect to Chrome CDP");
    chrome.kill();
    server.close();
    process.exit(1);
  }

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve) => (ws.onopen = resolve));

  let msgId = 1;
  const pending = new Map();
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };

  function send(method, params = {}) {
    return new Promise((resolve) => {
      const id = msgId++;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false });
  // Create new target / page
  const {
    result: { targetId },
  } = await send("Target.createTarget", { url: "about:blank" });
  const {
    result: { sessionId },
  } = await send("Target.attachToTarget", { targetId, flatten: true });

  function sendSession(method, params = {}) {
    return send("Target.sendMessageToTarget", {
      sessionId,
      message: JSON.stringify({ id: msgId++, method, params }),
    });
  }

  // Use direct target session
  const pageWs = new WebSocket(`ws://127.0.0.1:${CHROME_PORT}/devtools/page/${targetId}`);
  await new Promise((resolve) => (pageWs.onopen = resolve));
  const pagePending = new Map();
  pageWs.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pagePending.has(msg.id)) {
      pagePending.get(msg.id)(msg);
      pagePending.delete(msg.id);
    }
  };
  function callPage(method, params = {}) {
    return new Promise((resolve) => {
      const id = msgId++;
      pagePending.set(id, resolve);
      pageWs.send(JSON.stringify({ id, method, params }));
    });
  }

  await callPage("Page.enable");
  await callPage("Runtime.enable");

  console.log("\nStarting complete horizontal overflow audit across all routes and viewports...\n");

  const results = [];

  for (const route of ROUTES) {
    console.log(`Auditing route: ${route}`);
    await callPage("Page.navigate", { url: `http://127.0.0.1:${PORT}${route}` });
    // wait for load and rendering
    await new Promise((r) => setTimeout(r, 600));

    for (const width of VIEWPORTS) {
      // Set device metrics
      await callPage("Emulation.setDeviceMetricsOverride", {
        width,
        height: 900,
        deviceScaleFactor: 1,
        mobile: width <= 768,
      });

      await new Promise((r) => setTimeout(r, 100));

      const evalRes = await callPage("Runtime.evaluate", {
        expression: `
          (() => {
            const doc = document.documentElement;
            const scrollWidth = doc.scrollWidth;
            const clientWidth = doc.clientWidth;
            const overflows = scrollWidth > clientWidth;
            let overflowingElements = [];
            if (overflows) {
              const all = Array.from(document.body.querySelectorAll("*"));
              for (const el of all) {
                const rect = el.getBoundingClientRect();
                if (rect.right > clientWidth + 1) {
                  overflowingElements.push({
                    tag: el.tagName.toLowerCase(),
                    className: (el.className || "").toString().slice(0, 80),
                    id: el.id,
                    right: Math.round(rect.right),
                    width: Math.round(rect.width),
                    text: el.innerText ? el.innerText.trim().slice(0, 40) : ""
                  });
                }
              }
            }
            return { scrollWidth, clientWidth, overflows, delta: scrollWidth - clientWidth, overflowingElements: overflowingElements.slice(0, 5) };
          })()
        `,
        returnByValue: true,
      });

      const data = evalRes.result?.result?.value;
      if (data) {
        results.push({ route, width, ...data });
        if (data.overflows) {
          console.log(
            `  [OVERFLOW] Width ${width}px: scrollWidth=${data.scrollWidth} > clientWidth=${data.clientWidth} (delta: +${data.delta}px)`,
          );
          for (const el of data.overflowingElements) {
            console.log(
              `     -> ${el.tag}#${el.id}.${el.className} [right=${el.right}px, width=${el.width}px]: "${el.text}"`,
            );
          }
        } else {
          console.log(
            `  [OK] Width ${width}px: scrollWidth=${data.scrollWidth} <= clientWidth=${data.clientWidth}`,
          );
        }
      }
    }
  }

  // Summary
  const overflowCount = results.filter((r) => r.overflows).length;
  console.log(`\n========================================`);
  console.log(`Audit Complete: ${results.length} tests run, ${overflowCount} overflows detected.`);
  console.log(`========================================\n`);

  pageWs.close();
  ws.close();
  chrome.kill();
  server.close();
}

main().catch((err) => {
  console.error("Error running audit:", err);
  process.exit(1);
});
