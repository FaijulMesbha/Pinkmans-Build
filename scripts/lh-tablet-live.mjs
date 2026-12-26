import puppeteer from "puppeteer-core";
import { mkdirSync, readFileSync } from "node:fs";

const CHROME = `${process.env.HOME}/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`;
const BASE = "http://127.0.0.1:3081";
const out = "/tmp/lh-tablet";
mkdirSync(out, { recursive: true });
const token = readFileSync("/tmp/lh-cookies.txt", "utf8")
  .split("\n").find((l) => l.includes("lh_device"))?.trim().split("\t").pop();

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, args: ["--no-sandbox", "--hide-scrollbars"],
});
const routes = ["/", "/inbox", "/tasks", "/memory", "/graph", "/personal", "/academic"];
try {
  for (const size of [{ name: "land", width: 1480, height: 924 }, { name: "port", width: 924, height: 1480 }]) {
    const page = await browser.newPage();
    await page.setViewport(size);
    await page.setCookie({ name: "lh_device", value: token, domain: "127.0.0.1", path: "/" });
    for (const route of routes) {
      await page.goto(BASE + route, { waitUntil: "domcontentloaded", timeout: 60000 });
      await new Promise((r) => setTimeout(r, 2500));
      const slug = route === "/" ? "today" : route.slice(1);
      await page.screenshot({ path: `${out}/v-${slug}-${size.name}.png` });
      const overflow = await page.evaluate(() => ({
        x: document.documentElement.scrollWidth - innerWidth,
        y: document.documentElement.scrollHeight - innerHeight,
      }));
      console.log(slug, size.name, JSON.stringify(overflow));
    }
    // Chat: click the first session row in the sidebar.
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 60000 });
    await new Promise((r) => setTimeout(r, 2500));
    const clicked = await page.evaluate(() => {
      const btn = [...document.querySelectorAll("button")].find((b) => /Orcas/.test(b.textContent || ""));
      if (btn) { btn.click(); return true; }
      return false;
    });
    if (clicked) {
      await new Promise((r) => setTimeout(r, 3500));
      await page.screenshot({ path: `${out}/v-chat-${size.name}.png` });
      const info = await page.evaluate(() => {
        const h = document.querySelector('[data-testid="chat-header"]') || document.querySelector("header");
        const r = h?.getBoundingClientRect();
        return { url: location.pathname, hdr: r && { top: r.top, h: r.height, w: r.width }, vw: innerWidth, vh: innerHeight };
      });
      console.log("chat", size.name, JSON.stringify(info));
      // Dock geometry if a question is open.
      const dock = await page.evaluate(() => {
        const d = document.querySelector('[data-testid="question-dock"]');
        if (!d) return null;
        const r = d.getBoundingClientRect();
        return { top: r.top, h: r.height, w: r.width };
      });
      console.log("dock", size.name, JSON.stringify(dock));
    }
    await page.close();
  }
} finally { await browser.close(); }
