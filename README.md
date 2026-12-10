# 夜场检票 · 剧团合成票务台（fe-sec-040）

读屏播出的票组必须与收件栏一致的多级栏名检票系统，配套 Chrome 可访问性树、键盘、放大与堆限核验。

## 核心不变量

| 规则 | 实现位置 |
| --- | --- |
| 票据身份只存数据（`groupId`/`typeId`），DOM 列位置永不参与出票判断 | `src/app.js` `issueSelected()` |
| 读屏可访问名、收件栏快照、授权校验由同一份状态派生，杜绝“说旧组、收邻票” | `ticketRow()` 的 `aria-label` / `aria-labelledby` 与 `issueSelected()` |
| 只改栏名：仅替换 `state.groupLabels` 显示标签，票种身份与已签快照不变 | 改名按钮处理 |
| 撤档按「场次 + 票种」拒绝该类，同场其他票种与他场同票种照常 | `isRevoked(showId, typeId)` |
| 任何新出票按当前场次授权，跨场强塞请求直接拒绝 | `issueSelected()` 授权闸 |
| 细票种仅展开取得：未展开行 `hidden`，不进入可访问性树 | `detailRow()` / `toggleDetail()` |
| 长票种名放大时换行不溢出 | `table-layout: fixed` + `overflow-wrap: anywhere` |
| 已签收件长期可查，改名/撤档不回写历史快照 | `state.received` 只追加 |

## 数据规模

三场 × 三票组 × 三票种 × 三联 = **81 条票据**（>72 条要求），另含 3 条预置历史签收。

## 运行

```bash
npm install
npm test     # 可访问性与一致性 19 项
npm run perf # 八轮合成流程 + 堆限 17×1048576 B
```

测试使用 Puppeteer 自带 Chrome（headless）。无 root 环境下若缺系统库，可按普通用户解包 Debian `.deb`
后经 `LD_LIBRARY_PATH` 提供（测试启动器已自动拼接 `~/local/...` 路径）。

## 核验要点与实测

- 首次打开目录即可在可访问性树读到历史实收代码（LS-1001 等）。
- 键盘链路：跳过链接 → 场次 Tab（方向键换场）→ 单选（空格）→ 放行（Enter）。
- 读屏名称与收件栏逐字一致；改名后旧名仅存于历史收件快照。
- 放大（视口 640px / DSF 2，等价 200%）长票种名行高增加且无横向溢出。
- `app.js` 实测约 15 KB，低于实收代码上限 **145408 B**。
- 首个可出票票种延时、换场重开实际读取耗时、八轮堆采样写入 `test/report.json`；
  八轮 `usedJSHeapSize` 约 0.85–1.03 MiB，远低于 **17×1048576 B（17 MiB）** 且无持续增长。
