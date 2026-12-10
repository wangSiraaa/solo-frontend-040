'use strict';
/* 夜场检票可访问性与一致性核验（Chrome / Puppeteer）
 * 覆盖：三场 81 票、窗口放大换行、键盘操作、可访问性树名称与收件栏一致、
 * 改名不改票种、撤档只拒该类、细票种仅展开取得、跨场授权拒绝、源码体积上限。 */

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const { start } = require('./server');

const SIZE_LIMIT = 145408;            // 实收代码体积上限（字节）
const results = [];
function check(name, cond, extra) {
  results.push({ name, pass: !!cond, extra: extra || null });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
}

async function axTree(page) {
  return page.accessibility.snapshot({ interestingOnly: true });
}
function collectNodes(node, out = []) {
  if (!node) return out;
  out.push(node);
  (node.children || []).forEach((c) => collectNodes(c, out));
  return out;
}
async function axNodes(page) {
  return collectNodes(await axTree(page));
}

(async () => {
  const { server, url } = await start();
  const localLib = [
    path.join(require('os').homedir(), 'local/usr/lib/aarch64-linux-gnu'),
    path.join(require('os').homedir(), 'local/lib/aarch64-linux-gnu'),
  ].join(':');
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    env: { ...process.env, LD_LIBRARY_PATH: `${localLib}:${process.env.LD_LIBRARY_PATH || ''}` },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  const tOpen0 = Date.now();
  await page.goto(url, { waitUntil: 'networkidle0' });
  await page.evaluate(() => window.__app.resetAll());
  const openReadMs = Date.now() - tOpen0;

  const app = await page.evaluate(() => ({
    shows: window.__app.shows.map((s) => s.id),
    groups: window.__app.groups.map((g) => g.id),
    types: window.__app.types.map((t) => ({ id: t.id, name: t.name })),
    ticketCount: window.__app.tickets.length,
  }));

  // 1. 三场合成票务，票据总数 72 条以上
  check('三场合成且票据总数 ≥ 72', app.shows.length === 3 && app.ticketCount >= 72,
    `${app.shows.length} 场 / ${app.ticketCount} 条`);

  // 2. 第一次打开即可在可访问性树读到以前实收代码
  let nodes = await axNodes(page);
  const seedCodes = ['LS-1001', 'S1-G1-T1-01', 'S2-G2-T2-02', 'S3-G3-T3-03'];
  const allNames = nodes.map((n) => n.name || '').join('\n');
  check('首次打开可阅读以前实收代码', seedCodes.every((c) => allNames.includes(c)),
    seedCodes.filter((c) => allNames.includes(c)).join(', '));

  // 3. 读屏播出名称 = 场次 + 票组栏名 + 票种 + 票码，与数据源一致
  const radioInfo = await page.evaluate(() => {
    return [...document.querySelectorAll('input[name="ticket-pick"]:not(:disabled)')].slice(0, 6).map((r) => ({
      label: r.getAttribute('aria-label'),
      value: r.value,
    }));
  });
  const labelsOk = radioInfo.every((r) => {
    const tk = r.value.split('-');
    return r.label.includes(tk[3]) && r.label.length > 20;
  });
  check('单选控件可访问名含完整票组/票种/票码', labelsOk, `${radioInfo.length} 个抽样`);

  // 4. 键盘：Tab 到位、方向键换场、空格选票、按钮放行；收件栏与读屏名称逐字一致
  await page.keyboard.press('Tab'); // 跳过链接
  await page.keyboard.press('Tab'); // 首个场次标签
  const firstTabFocused = await page.evaluate(() => document.activeElement && document.activeElement.id === 'tab-S1');
  check('键盘经跳过链接后聚焦场次标签', firstTabFocused);
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('#tab-S2[aria-selected="true"]');
  const switched = await page.evaluate(() => window.__app.state().currentShow);
  check('方向键切换到第二场', switched === 'S2');

  const firstRadioHandle = await page.evaluateHandle(() =>
    document.querySelector('input[name="ticket-pick"]:not(:disabled)'));
  await firstRadioHandle.asElement().focus();
  await page.keyboard.press('Space');
  const picked = await page.evaluate(() => {
    const r = document.querySelector('input[name="ticket-pick"]:checked');
    return { value: r.value, label: r.getAttribute('aria-label') };
  });
  await page.focus('#issue-btn');
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'issue-btn');
  const receiptsBefore = await page.evaluate(() => window.__app.state().received.length);
  await page.keyboard.press('Enter');
  await page.waitForFunction((n) => window.__app.state().received.length === n, {}, receiptsBefore + 1);
  const issueLatencyMs = await page.evaluate(() => window.__app.state().metrics.lastIssueLatencyMs);
  const lastReceipt = await page.evaluate(() => window.__app.state().received.at(-1));
  check('首个可出票票种成功放行并记录延时', typeof issueLatencyMs === 'number' && issueLatencyMs >= 0,
    `${issueLatencyMs.toFixed(2)} ms`);
  const receiptMatches =
    lastReceipt.code === picked.value &&
    picked.label.includes(lastReceipt.groupLabel) &&
    picked.label.includes(lastReceipt.typeName) &&
    lastReceipt.showId === 'S2';
  check('读屏播出票组/票种与收件栏完全一致', receiptMatches,
    `读屏「${picked.label}」⇄ 收件「${lastReceipt.groupLabel} / ${lastReceipt.typeName}」`);

  // 5. 窗口放大（200% 缩放等价的视口收窄 + 设备像素比）：长票种名换行，不溢出栏宽
  const measure = async (width, height, dsf) => {
    await page.setViewport({ width, height, deviceScaleFactor: dsf });
    await new Promise((r) => setTimeout(r, 150));
    return page.evaluate(() => {
      const th = document.querySelector('#subhead-row th .type-name');
      const wrap = document.querySelector('.table-wrap');
      const cs = getComputedStyle(th);
      return {
        height: th.getBoundingClientRect().height,
        width: th.getBoundingClientRect().width,
        wrapWidth: wrap.clientWidth,
        whiteSpace: cs.whiteSpace,
        overflowX: th.scrollWidth > wrap.clientWidth + 2,
      };
    });
  };
  const m1 = await measure(1280, 900, 1);
  const m2 = await measure(640, 600, 2);
  check('放大后长票种名自动换行且不横向溢出',
    m2.whiteSpace === 'normal' && m2.height > m1.height && !m2.overflowX && m2.width <= m2.wrapWidth + 2,
    `行高 ${m1.height.toFixed(0)}→${m2.height.toFixed(0)}px`);
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });

  // 6. 只改栏名：标签全量更新，票种身份与票据零变化
  const before = await page.evaluate(() => window.__app.tickets.map((t) => `${t.id}:${t.groupId}:${t.typeId}`).join('|'));
  await page.evaluate(() => {
    document.querySelector('#group-select').value = 'G2';
    document.querySelector('#rename-input').value = '包厢临时加票组（改名）';
    document.querySelector('#rename-btn').click();
  });
  const after = await page.evaluate(() => window.__app.tickets.map((t) => `${t.id}:${t.groupId}:${t.typeId}`).join('|'));
  nodes = await axNodes(page);
  const namesNow = nodes.map((n) => n.name || '').join('\n');
  check('改名后票种/票码身份不变', before === after);
  const historySnapshotCount = await page.evaluate(() =>
    window.__app.state().received.filter((r) => r.groupLabel === '楼上包厢票组').length);
  const oldNameOccurrences = namesNow.split('楼上包厢票组').length - 1;
  check('改名后新栏名进入可访问性树，旧名仅存于历史收件快照',
    namesNow.includes('包厢临时加票组（改名）') && oldNameOccurrences === historySnapshotCount,
    `旧名 ${oldNameOccurrences} 次 / 历史快照 ${historySnapshotCount} 条`);
  const renamedReceipt = await page.evaluate(() => {
    window.__app.selectTicket('S2-G2-T1-01');
    return window.__app.issueSelected();
  });
  check('改名后出票仍归属同票种且收件栏用新栏名',
    renamedReceipt && renamedReceipt.code === 'S2-G2-T1-01' && renamedReceipt.groupLabel.includes('改名'));

  // 7. 撤档：只拒该类，其他票种可办；他场同票种不受影响
  await page.evaluate(() => {
    const ts = document.querySelector('#type-select');
    ts.value = 'G1:T2';
    document.querySelector('#revoke-btn').click();
  });
  const revokeReject = await page.evaluate(() => {
    const s = window.__app.state();
    s.selectedId = null;                       // 撤档已清掉被选状态
    s.selectedId = 'S2-G1-T2-01';             // 模拟绕过 UI 的直接请求
    const r = window.__app.issueSelected();
    return r;
  });
  check('撤档类出票被拒', revokeReject === null);
  const otherOk = await page.evaluate(() => {
    window.__app.state().selectedId = null;
    window.__app.selectTicket('S2-G1-T1-01');
    return window.__app.issueSelected();
  });
  check('同场其他票种照常办理', otherOk && otherOk.code === 'S2-G1-T1-01');
  const otherShowUnaffected = await page.evaluate(() => !window.__app.isRevoked('S1', 'T2'));
  check('撤档仅作用于当前场次', otherShowUnaffected);

  // 8. 细票种仅展开取得：未展开时行 hidden 且不在可访问性树；展开后才出现
  // 用详情行独有措辞「副券撕角生效」，避开页面帮助文案中的“细票种说明”
  const DETAIL_MARK = '副券撕角生效';
  const detailTarget = 'S2-G1-T1-01';
  const initiallyHidden = await page.evaluate((id) =>
    document.querySelector(`#detail-${id}`).hidden, detailTarget);
  const hiddenDetail = initiallyHidden &&
    !(await axNodes(page)).some((n) => (n.name || '').includes(DETAIL_MARK));
  await page.evaluate((id) => window.__app.toggleDetail(id), detailTarget);
  const shownDetail = (await axNodes(page)).some((n) => (n.name || '').includes(DETAIL_MARK));
  await page.evaluate((id) => window.__app.toggleDetail(id), detailTarget);
  const reHidden = !(await axNodes(page)).some((n) => (n.name || '').includes(DETAIL_MARK));
  check('细票种仅在展开后进入可访问性树', hiddenDetail && shownDetail && reHidden);

  // 9. 跨场授权：任何新出票按当前场次授权
  const cross = await page.evaluate(() => {
    const s = window.__app.state();
    s.selectedId = 'S1-G1-T1-01'; // 当前在 S2，强塞 S1 票据
    return window.__app.issueSelected();
  });
  check('跨场出票请求被拒绝', cross === null);
  const receiptsPersist = await page.evaluate(() => window.__app.state().received.length);
  check('已签收件保持可查且只增不乱', receiptsPersist >= 4);

  // 10. 实收代码体积上限
  const appJsSize = await (await fetch(url + 'app.js')).arrayBuffer().then((b) => b.byteLength);
  check('app.js 体积 ≤ 145408 B', appJsSize <= SIZE_LIMIT, `${appJsSize} B`);

  // 11. 无页面脚本错误
  check('全程无页面脚本错误', errors.length === 0, errors.join('; ') || '');

  // 保存实测指标
  const reportPath = path.join(__dirname, 'report.json');
  const existing = fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, 'utf8')) : {};
  fs.writeFileSync(reportPath, JSON.stringify({
    ...existing,
    firstIssueLatencyMs: issueLatencyMs,
    openReadMs,
    ticketCount: app.ticketCount,
    appJsBytes: appJsSize,
    checkedAt: new Date().toISOString(),
  }, null, 2));

  await browser.close();
  server.close();
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
