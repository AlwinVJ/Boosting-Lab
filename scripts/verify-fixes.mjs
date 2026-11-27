import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3462;
const CHROME_PORT = 9229;
const publicDir = path.resolve("dist", "client");
const CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

const server = http.createServer((req, res) => {
  let pathname = new URL(req.url || "/", `http://${req.headers.host}`).pathname;
  if (pathname.startsWith("/Boosting-Lab/")) {
    pathname = pathname.slice("/Boosting-Lab/".length - 1);
  }
  let filePath = path.join(publicDir, pathname);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, "index.html");
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    filePath = path.join(publicDir, "index.html");
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { "Content-Type": mimeTypes[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
});

async function main() {
  await new Promise((resolve) => server.listen(PORT, resolve));
  const userDataDir = path.resolve("dist", ".chrome-verify-profile");
  if (!fs.existsSync(userDataDir)) fs.mkdirSync(userDataDir, { recursive: true });

  const chromeProc = spawn(CHROME_PATH, [
    `--remote-debugging-port=${CHROME_PORT}`,
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${userDataDir}`,
  ]);

  await new Promise((r) => setTimeout(r, 1500));

  const listRes = await fetch(`http://127.0.0.1:${CHROME_PORT}/json/list`);
  const targets = await listRes.json();
  const pageTarget = targets.find((t) => t.type === "page") || targets[0];
  const wsUrl = pageTarget.webSocketDebuggerUrl;

  const WebSocket = (await import("ws")).default;
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve) => ws.on("open", resolve));

  let idCounter = 1;
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = idCounter++;
      const handler = (msg) => {
        const data = JSON.parse(msg.toString());
        if (data.id === id) {
          ws.off("message", handler);
          if (data.error) reject(data.error);
          else resolve(data.result);
        }
      };
      ws.on("message", handler);
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  await send("Page.enable");
  await send("Runtime.enable");

  console.log("=================================================");
  console.log("VERIFYING ISSUE 1: LABS PAGE CODE BLOCK AT VIEWPORTS");
  console.log("=================================================");

  const viewports = [320, 375, 425, 768, 1024, 1280, 1440];
  let codeBlockErrors = 0;

  for (const width of viewports) {
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 900,
      deviceScaleFactor: 1,
      mobile: width < 768,
    });
    await send("Page.navigate", { url: `http://localhost:${PORT}/Boosting-Lab/implementation` });
    await new Promise((r) => setTimeout(r, 600));

    const check = await send("Runtime.evaluate", {
      expression: `(() => {
        const b = document.body;
        const pageOverflow = b.scrollWidth > b.clientWidth;
        
        // Find Model Lab code block
        const modelLab = document.getElementById('model-lab');
        const section = modelLab ? modelLab.closest('section, div.doc-section-content') || modelLab.parentElement : null;
        const codePre = document.querySelector('#model-lab ~ div pre, .doc-section-content pre');
        
        return {
          viewport: ${width},
          bodyScrollWidth: b.scrollWidth,
          bodyClientWidth: b.clientWidth,
          pageOverflow,
          codePre: codePre ? {
            clientWidth: codePre.clientWidth,
            scrollWidth: codePre.scrollWidth,
            parentWidth: codePre.parentElement.clientWidth,
            overflowsParent: codePre.offsetWidth > codePre.parentElement.clientWidth
          } : null
        };
      })()`,
      returnByValue: true,
    });

    const res = check.result.value;
    const ok = !res.pageOverflow && (!res.codePre || !res.codePre.overflowsParent);
    if (!ok) codeBlockErrors++;
    console.log(
      `Viewport ${width}px: ` +
        (ok ? "✓ PASS" : "✗ FAIL") +
        ` (body ${res.bodyClientWidth}/${res.bodyScrollWidth}px, code width: ${res.codePre?.clientWidth}px, scroll: ${res.codePre?.scrollWidth}px)`,
    );
  }

  console.log("\n=================================================");
  console.log("VERIFYING ISSUE 2: KATEX FRACTION GEOMETRY & STYLING");
  console.log("=================================================");

  const fracRoutes = [
    { path: "/fundamentals", name: "Fundamentals" },
    { path: "/adaboost", name: "AdaBoost" },
    { path: "/gradient-boosting", name: "Gradient Boosting" },
    { path: "/xgboost", name: "XGBoost" },
    { path: "/algorithms", name: "Algorithms" },
    { path: "/case-study", name: "Case Study" },
  ];

  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  let fractionErrors = 0;
  let totalFractionsChecked = 0;

  for (const r of fracRoutes) {
    await send("Page.navigate", { url: `http://localhost:${PORT}/Boosting-Lab${r.path}` });
    await new Promise((res) => setTimeout(res, 800));

    const fracReport = await send("Runtime.evaluate", {
      expression: `(() => {
        const fracs = Array.from(document.querySelectorAll('.katex .mfrac'));
        return fracs.map((f, i) => {
          const fl = f.querySelector('.frac-line');
          if (!fl) return { valid: false, reason: 'Missing frac-line' };

          const flRect = fl.getBoundingClientRect();
          const flCS = window.getComputedStyle(fl);
          
          // Get numerator and denominator bounding rects
          const vlist = f.querySelector('.vlist');
          const spans = vlist ? Array.from(vlist.children) : [];
          
          // In KaTeX vlist:
          // span 0 is denominator, span 1 is frac-line, span 2 is numerator
          const denSpan = spans[0];
          const flSpan = spans[1];
          const numSpan = spans[2];

          const denContent = denSpan ? (denSpan.querySelector('.mord') || denSpan) : null;
          const numContent = numSpan ? (numSpan.querySelector('.mord') || numSpan) : null;

          const denRect = denContent ? denContent.getBoundingClientRect() : null;
          const numRect = numContent ? numContent.getBoundingClientRect() : null;

          const lineTop = flRect.top;
          const lineBottom = flRect.bottom;

          // Check if frac-line is visible horizontal line
          const hasLineWidth = flRect.width > 0;
          const hasBorder = parseFloat(flCS.borderBottomWidth) >= 0.5 || parseFloat(flCS.height) >= 0.5;

          // Numerator bottom should be above or at the fraction line top (no strikethrough)
          // Denominator top should be below or at the fraction line bottom (no strikethrough)
          const numAboveLine = numRect ? (numRect.top <= lineTop) : true;
          const denBelowLine = denRect ? (denRect.bottom >= lineBottom) : true;
          
          // Clearance gap: does the fraction line strike through the glyph?
          // If the line passes through the middle of the numerator or denominator, that's strikethrough
          const numStrikethrough = numRect ? (lineTop > numRect.top + 3 && lineBottom < numRect.bottom - 3) : false;
          const denStrikethrough = denRect ? (lineTop > denRect.top + 3 && lineBottom < denRect.bottom - 3) : false;
          const noStrikethrough = !numStrikethrough && !denStrikethrough;

          // Check font family includes KaTeX
          const fCS = window.getComputedStyle(f);
          const fontIsKatex = fCS.fontFamily.includes('KaTeX');

          return {
            index: i,
            hasLineWidth,
            hasBorder,
            numAboveLine,
            denBelowLine,
            noStrikethrough,
            fontIsKatex,
            fontFamily: fCS.fontFamily,
            lineRect: { top: flRect.top, width: flRect.width, height: flRect.height },
            numRect: numRect ? { top: numRect.top, bottom: numRect.bottom, height: numRect.height } : null,
            denRect: denRect ? { top: denRect.top, bottom: denRect.bottom, height: denRect.height } : null,
            borderBottomWidth: flCS.borderBottomWidth,
            borderBottomStyle: flCS.borderBottomStyle,
            valid: hasLineWidth && hasBorder && numAboveLine && denBelowLine && noStrikethrough
          };
        });
      })()`,
      returnByValue: true,
    });

    const fracs = fracReport.result.value;
    totalFractionsChecked += fracs.length;
    let routePass = true;
    for (const fr of fracs) {
      if (!fr.valid) {
        routePass = false;
        fractionErrors++;
        console.log(`  ✗ Issue in fraction #${fr.index} on ${r.name}:`, fr);
      }
    }
    console.log(
      `${r.name} (${fracs.length} fractions): ` +
        (routePass ? "✓ ALL FRACTIONS ACCURATE & CRISP" : "✗ FAILED") +
        ` (font: ${fracs[0]?.fontFamily || "N/A"})`,
    );
  }

  console.log("\n=================================================");
  console.log("FINAL TEST SUMMARY");
  console.log(`Code Block Viewport Errors: ${codeBlockErrors}`);
  console.log(`Total Fractions Tested: ${totalFractionsChecked}`);
  console.log(`Fraction Geometry Errors: ${fractionErrors}`);
  console.log("=================================================");

  ws.close();
  chromeProc.kill();
  server.close();

  if (codeBlockErrors > 0 || fractionErrors > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
