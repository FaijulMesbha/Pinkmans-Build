import puppeteer from "puppeteer-core";
import { readFileSync } from "node:fs";

const CHROME = `${process.env.HOME}/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`;
const token = readFileSync("/tmp/lh-cookies.txt", "utf8")
  .split("\n").find((l) => l.includes("lh_device"))?.trim().split("\t").pop();
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--hide-scrollbars"] });
const page = await browser.newPage();
try {
  await page.setViewport({ width: 1480, height: 924 });
  await page.setCookie({ name: "lh_device", value: token, domain: "127.0.0.1", path: "/" });
  await page.goto("http://127.0.0.1:3081/chat/chat_mw7n81e1_8e7c9806", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise((r) => setTimeout(r, 4000));
  const info = await page.evaluate(() => {
    const dock = document.querySelector('[data-testid="question-dock"]');
    const chain = [];
    let el = dock;
    for (let i = 0; el && i < 6; i++, el = el.parentElement) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      chain.push({
        tag: el.tagName + (el.dataset.testid ? `[${el.dataset.testid}]` : ""),
        cls: (el.className || "").toString().slice(0, 140),
        rect: { top: Math.round(r.top), h: Math.round(r.height), w: Math.round(r.width) },
        pos: cs.position, overflow: cs.overflow, maxH: cs.maxHeight, display: cs.display,
        scrollH: el.scrollHeight, clientH: el.clientHeight,
      });
    }
    const main = document.querySelector("main");
    const mr = main?.getBoundingClientRect();
    return {
      scrollY: window.scrollY,
      docH: document.documentElement.scrollHeight,
      main: mr && { top: mr.top, h: mr.height },
      chain,
    };
  });
  console.log(JSON.stringify(info, null, 1));
  await new Promise((r) => setTimeout(r, 1000));
  await page.screenshot({ path: "/tmp/lh-tablet/chat-dock-measured.png" });
} finally { await browser.close(); }
