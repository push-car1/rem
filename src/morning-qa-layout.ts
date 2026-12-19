import { spawnSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { createQaDirectory } from "./morning-qa-storage.ts";
import { directory } from "./paths.ts";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Frame widths are independent of the host window's minimum size. Measure the
// actual rendered grid, not CSS strings or the simulated controls fixture.
function layoutPage(html: string) {
  const src = html.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return `<!doctype html><meta charset="utf-8">
  <iframe width="1280" height="900" srcdoc="${src}"></iframe>
  <iframe width="390" height="844" srcdoc="${src}"></iframe>
  <script>
  window.onload = () => {
    const readings = Array.from(document.querySelectorAll('iframe'), frame => {
      const doc = frame.contentDocument;
      const root = doc.documentElement;
      const buttons = Array.from(doc.querySelectorAll('button.agent'));
      const columns = new Set(buttons.map(button => button.getBoundingClientRect().left)).size;
      const fits = root.scrollWidth <= root.clientWidth && buttons.length === 6 &&
        buttons.every(button => button.clientWidth > 0 && button.scrollWidth <= button.clientWidth);
      return frame.contentWindow.innerWidth + 'px: ' + columns + ' columns, ' + (fits ? 'fits' : 'check layout');
    });
    document.body.textContent = readings.join('; ');
  };
  </script>`;
}

export function measureLayout(html: string) {
  const browser = [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].find(existsSync);
  if (!browser) throw new Error("No local Chromium or Chrome installed");
  const root = createQaDirectory("layout");
  try {
    const profile = directory(join(root, "profile"), true);
    const page = join(root, "index.html");
    writeFileSync(page, layoutPage(html), { flag: "wx", mode: 0o600 });
    const result = spawnSync(
      browser,
      [
        "--headless",
        "--dump-dom",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--host-resolver-rules=MAP * ~NOTFOUND",
        `--user-data-dir=${profile}`,
        pathToFileURL(page).href,
      ],
      {
        cwd: root,
        env: { HOME: root, TMPDIR: root, PATH: "/usr/bin:/bin" },
        timeout: 15000,
        encoding: "utf8",
        maxBuffer: 1024 * 1024,
      },
    );
    const reading = result.stdout?.match(/<body>([^<]+)<\/body>/)?.[1]?.trim();
    if (result.status !== 0 || !reading)
      throw new Error(
        `Browser measurement unavailable (${result.error?.name ?? result.signal ?? result.status})`,
      );
    return reading;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
