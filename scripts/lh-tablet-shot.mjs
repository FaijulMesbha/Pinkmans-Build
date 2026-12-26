import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";

const CHROME = `${process.env.HOME}/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`;
const BASE = process.env.LH_BASE || "http://localhost:3099";
const out = "/tmp/lh-tablet";
mkdirSync(out, { recursive: true });

const sizes = [
  { name: "land", width: 1480, height: 924 },
  { name: "port", width: 924, height: 1480 },
];
const pages = (process.env.LH_PAGES || "/").split(",");

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ["--no-sandbox", "--hide-scrollbars"],
});
try {
  for (const size of sizes) {
    const page = await browser.newPage();
    await page.setViewport({ width: size.width, height: size.height, deviceScaleFactor: 1 });
    for (const route of pages) {
      await page.goto(BASE + route, { waitUntil: "domcontentloaded", timeout: 60000 });
      await new Promise((r) => setTimeout(r, 2500));
      const slug = route.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "root";
      await page.screenshot({ path: `${out}/${slug}-${size.name}.png` });
      const dims = await page.evaluate(() => ({
        vw: innerWidth,
        vh: innerHeight,
        docW: document.documentElement.scrollWidth,
        docH: document.documentElement.scrollHeight,
        bodyBg: getComputedStyle(document.body).backgroundColor,
      }));
      console.log(route, size.name, JSON.stringify(dims));
    }
    await page.close();
  }
} finally {
  await browser.close();
}
