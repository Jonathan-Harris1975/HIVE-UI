/* Offline synthetic fixture; screenshot bytes stay in memory, never in CI artifacts. */
import assert from "node:assert/strict";
import { chromium } from "playwright";

let input = "";
for await (const chunk of process.stdin) input += chunk;
const { origin, password, fresh } = JSON.parse(input);
assert.match(origin, /^https:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/);
assert.match(password, /^[A-Za-z0-9_-]{32}$/);
const wsOrigin = origin.replace(/^https:/, "wss:");
const browser = await chromium.launch({
  args: ["--disable-background-networking", "--disable-component-update", "--no-first-run"],
});
try {
  const context = await browser.newContext({
    viewport: { width: 1100, height: 760 }, deviceScaleFactor: 1,
    httpCredentials: { username: "fixture", password, origin },
    ignoreHTTPSErrors: true, serviceWorkers: "block",
  });
  const sameOrigin = (url, expected) => new URL(url).origin === expected;
  const deny = [];
  await context.route("**/*", (route) => {
    if (sameOrigin(route.request().url(), origin)) return route.continue();
    deny.push(true);
    return route.abort();
  });
  await context.routeWebSocket("**/*", (route) => {
    if (sameOrigin(route.url(), wsOrigin)) route.connectToServer();
    else {
      deny.push(true);
      route.close();
    }
  });
  const page = await context.newPage();
  const response = await page.goto(origin + "/", { timeout: 15000, waitUntil: "domcontentloaded" });
  assert.equal(response?.status(), 200, "local authenticated viewer should load");
  const screenshot = async () => {
    const png = await page.screenshot({ timeout: 3000 });
    return page.evaluate(async (png64) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(png64), c => c.charCodeAt(0))]));
      try {
        const screen = new OffscreenCanvas(bitmap.width, bitmap.height);
        const drawer = screen.getContext("2d");
        drawer.drawImage(bitmap, 0, 0);
        const { data } = drawer.getImageData(0, 0, screen.width, screen.height);
        const result = {};
        const add = (key, x, y) => {
          const item = result[key] ??= { x0: x, x1: x, y0: y, y1: y, pixels: 0 };
          item.x0 = Math.min(item.x0, x); item.x1 = Math.max(item.x1, x);
          item.y0 = Math.min(item.y0, y); item.y1 = Math.max(item.y1, y); item.pixels++;
        };
        for (let y = 0; y < screen.height; y += 4) for (let x = 0; x < screen.width * 0.66; x += 4) {
          const i = 4 * (y * screen.width + x);
          const r = data[i], g = data[i + 1], b = data[i + 2];
          if (r > 165 && g < 75 && b < 75) add("empty", x, y);
          if (r < 75 && g > 165 && b < 75) add("typed", x, y);
          if (r < 75 && g < 75 && b > 165) add("collapsed", x, y);
          if (r > 165 && g < 75 && b > 165) add("opened", x, y);
        }
        return Object.fromEntries(Object.entries(result).filter(([, v]) => v.pixels > 250 && v.x1 - v.x0 > 140 && v.y1 - v.y0 > 15));
      } finally { bitmap.close(); }
    }, png.toString("base64"));
  };
  async function waitStates(required, absent) {
    const until = Date.now() + 22000;
    for (;;) {
      const states = await screenshot();
      if (required.every(k => states[k]) && absent.every(k => !states[k])) return states;
      if (Date.now() > until) throw new Error("Stream did not show expected synthetic markers: " + required.join(","));
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  }
  const center = (rect) => ({
    x: (rect.x0 + rect.x1) / 2, y: (rect.y0 + rect.y1) / 2,
  });
  const initial = await waitStates(["empty", "collapsed"], ["typed", "opened"]);
  assert.ok(initial.empty.y1 < initial.collapsed.y0, "fixture controls must appear in order");
  console.log("PASS: observed rendered empty input and collapsed control in Selkies stream");
  if (!fresh) {
    const box = center(initial.empty);
    await page.mouse.click(box.x, box.y);
    await page.keyboard.type("SYNTHETIC-721", { delay: 80 });
    const typed = await waitStates(["typed", "collapsed"], ["empty", "opened"]);
    console.log("PASS: sending the exact dummy string through viewer keyboard changed the remote input");
    const toggle = center(typed.collapsed);
    await page.mouse.click(toggle.x, toggle.y);
    await waitStates(["typed", "opened"], ["empty", "collapsed"]);
    console.log("PASS: a viewer click opened the remote disclosure without changing typed state");
  }
  assert.equal(deny.length, 0, "the viewer attempted a request outside the exact local fixture origin");
} finally {
  await browser.close();
}
