'use strict';
/* 八轮重复合成流程 + 堆限 17×1048576 B 核验
 * 每轮：三场循环换场 → 展开/收起 → 改名 → 撤档/恢复 → 每票组各出一张票，
 * 每轮结束强制 GC 后采样，要求 usedJSHeapSize 始终低于堆限且无持续增长。 */

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const { start } = require('./server');

const ROUNDS = 8;
const HEAP_LIMIT = 17 * 1048576;

(async () => {
  const { server, url } = await start();
  const localLib = [
    path.join(require('os').homedir(), 'local/usr/lib/aarch64-linux-gnu'),
    path.join(require('os').homedir(), 'local/lib/aarch64-linux-gnu'),
  ].join(':');
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--js-flags=--expose-gc --max-old-space-size=128'],
    env: { ...process.env, LD_LIBRARY_PATH: `${localLib}:${process.env.LD_LIBRARY_PATH || ''}` },
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(url, { waitUntil: 'networkidle0' });
  await page.evaluate(() => window.__app.resetAll());

  const samples = [];
  let reopenReadMs = null;
  for (let round = 1; round <= ROUNDS; round++) {
    await page.evaluate(async (r) => {
      const app = window.__app;
      const s = app.state();
      for (const show of app.shows) {
        app.switchShow(show.id);
        // 细票种展开后收起，不留隐藏节点
        const first = app.tickets.find((t) => t.showId === show.id);
        app.toggleDetail(first.id);
        app.toggleDetail(first.id);
        // 临时加票式改名，再改回
        s.groupLabels.G1 = `${app.groups[0].base}（第${r}轮临时名）`;
        // 撤掉 T3 再恢复（只拒该类的完整周期）
        s.revoked.push(`${show.id}:T3`);
        s.revoked = s.revoked.filter((k) => k !== `${show.id}:T3`);
        // 每个票组各出一张可出票
        for (const g of app.groups) {
          const tk = app.tickets.find((t) =>
            t.showId === show.id && t.groupId === g.id && t.typeId === 'T1' && !app.isRevoked(show.id, t.typeId));
          app.selectTicket(tk.id);
          app.issueSelected();
        }
      }
      s.groupLabels.G1 = app.groups[0].base;
      app.markRound();
    }, round);

    // 换场再打开：末轮在 S3，reload 后回 S1 并测量实际读取耗时
    if (round === ROUNDS) {
      await page.evaluate(() => window.__app.switchShow('S3'));
      const t0 = Date.now();
      await page.reload({ waitUntil: 'networkidle0' });
      await page.evaluate(() => window.__app.switchShow('S1'));
      await page.waitForSelector('#tab-S1[aria-selected="true"]');
      reopenReadMs = Date.now() - t0;
    }

    const heap = await page.evaluate(() => {
      if (typeof gc === 'function') gc();
      return window.__app.heap();
    });
    samples.push(heap);
    console.log(`轮次 ${String(round).padStart(2, '0')}  usedJSHeapSize=${(heap / 1048576).toFixed(2)} MiB`);
  }

  const finalState = await page.evaluate(() => ({
    rounds: window.__app.state().metrics.rounds,
    issueCount: window.__app.state().metrics.issueCount,
    received: window.__app.state().received.length,
    latency: window.__app.state().metrics.lastIssueLatencyMs,
  }));

  const underLimit = samples.every((h) => h < HEAP_LIMIT);
  const firstAvg = (samples[0] + samples[1]) / 2;
  const lastAvg = (samples.at(-1) + samples.at(-2)) / 2;
  const noLeak = lastAvg - firstAvg < 2 * 1048576; // 末两轮均值相对前两轮增长 < 2 MiB

  console.log('');
  console.log(underLimit ? 'PASS  八轮堆采样均低于 17×1048576 B' : 'FAIL  存在超过堆限的采样');
  console.log(noLeak ? 'PASS  堆使用无持续增长（泄漏）' : 'FAIL  堆持续增长');
  console.log(`INFO  出票 ${finalState.issueCount} 条，收件栏 ${finalState.received} 条，换场重开读取 ${reopenReadMs} ms`);

  const reportPath = path.join(__dirname, 'report.json');
  const existing = fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, 'utf8')) : {};
  fs.writeFileSync(reportPath, JSON.stringify({
    ...existing,
    reopenReadMs,
    rounds: ROUNDS,
    heapSamples: samples,
    heapLimitBytes: HEAP_LIMIT,
    issueCount: finalState.issueCount,
    receivedCount: finalState.received,
  }, null, 2));

  await browser.close();
  server.close();
  process.exit(underLimit && noLeak ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
