'use strict';
/* 夜场检票 · 剧团合成票务台
 * 不变量：
 * 1) 票据的票组/票种身份只存在数据里（groupId/typeId），DOM 列位置永不参与出票判断；
 * 2) 读屏可访问名、收件栏快照、授权校验全部由同一份状态派生；
 * 3) 改名只改显示标签；撤档按“场次+票种”拒绝，其他票种照常。 */

const STORE_KEY = 'fe-sec-040-state-v1';

const SHOWS = [
  { id: 'S1', name: '第一场 · 晚七时场' },
  { id: 'S2', name: '第二场 · 晚八时半场' },
  { id: 'S3', name: '第三场 · 夜十时场' },
];

const GROUPS = [
  { id: 'G1', base: '楼下池座票组' },
  { id: 'G2', base: '楼上包厢票组' },
  { id: 'G3', base: '站席加座票组' },
];

/* 刻意使用长票种名，用于验证放大换行 */
const TYPES = [
  { id: 'T1', name: '成人全价单场通看长票种（含衣帽寄存）' },
  { id: 'T2', name: '学生优惠凭证件入场长票种（限本人使用）' },
  { id: 'T3', name: '团体十人以上陪同签免长票种（须团长核章）' },
];

const COPIES_PER_TYPE = 3;
const revokeKey = (showId, typeId) => `${showId}:${typeId}`;

function buildTickets() {
  const tickets = [];
  let seq = 1;
  for (const show of SHOWS) {
    for (const g of GROUPS) {
      for (const t of TYPES) {
        for (let i = 1; i <= COPIES_PER_TYPE; i++) {
          tickets.push({
            id: `${show.id}-${g.id}-${t.id}-${String(i).padStart(2, '0')}`,
            seq: seq++,
            showId: show.id,
            groupId: g.id,
            typeId: t.id,
            detail: `细票种说明（仅展开取得）：${show.name} / ${g.base} / ${t.name} 第 ${i} 联，副券撕角生效。`,
          });
        }
      }
    }
  }
  return tickets;
}

function seedReceipts() {
  const now = Date.now();
  return [
    { no: 'LS-1001', code: 'S1-G1-T1-01', showId: 'S1', groupLabel: GROUPS[0].base, typeName: TYPES[0].name, at: now - 86400000 },
    { no: 'LS-1002', code: 'S2-G2-T2-02', showId: 'S2', groupLabel: GROUPS[1].base, typeName: TYPES[1].name, at: now - 43200000 },
    { no: 'LS-1003', code: 'S3-G3-T3-03', showId: 'S3', groupLabel: GROUPS[2].base, typeName: TYPES[2].name, at: now - 3600000 },
  ];
}

function defaultState() {
  return {
    currentShow: SHOWS[0].id,
    groupLabels: Object.fromEntries(GROUPS.map((g) => [g.id, g.base])),
    revoked: [],
    received: seedReceipts(),
    selectedId: null,
    expanded: [],
    receiptSeq: 1004,
    metrics: { issueCount: 0, lastIssueLatencyMs: null, rounds: 0 },
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return defaultState();
    const s = JSON.parse(raw);
    const d = defaultState();
    return { ...d, ...s, metrics: { ...d.metrics, ...(s.metrics || {}) } };
  } catch {
    return defaultState();
  }
}

const TICKETS = buildTickets();
let state = loadState();
const persist = () => localStorage.setItem(STORE_KEY, JSON.stringify(state));
const $ = (sel) => document.querySelector(sel);
const groupLabel = (gid) => state.groupLabels[gid] || GROUPS.find((g) => g.id === gid).base;
const typeOf = (tid) => TYPES.find((t) => t.id === tid);
const showOf = (sid) => SHOWS.find((s) => s.id === sid);
const isRevoked = (showId, typeId) => state.revoked.includes(revokeKey(showId, typeId));

function setMsg(text, ok) {
  const el = $('#msg');
  el.textContent = text;
  el.className = ok ? 'msg ok' : 'msg err';
}

function renderTabs() {
  const wrap = $('#show-tabs');
  wrap.innerHTML = '';
  SHOWS.forEach((show, i) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'show-tab';
    tab.id = `tab-${show.id}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(show.id === state.currentShow));
    tab.setAttribute('aria-controls', 'ticket-table');
    tab.tabIndex = show.id === state.currentShow ? 0 : -1;
    tab.textContent = show.name;
    tab.addEventListener('click', () => switchShow(show.id));
    tab.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const ni = (i + (e.key === 'ArrowRight' ? 1 : SHOWS.length - 1)) % SHOWS.length;
        switchShow(SHOWS[ni].id);
        $(`#tab-${SHOWS[ni].id}`).focus();
      }
    });
    wrap.appendChild(tab);
  });
}

function switchShow(showId) {
  if (showId === state.currentShow) return;
  state.currentShow = showId;
  /* 换场后旧场次选择不再有效，避免跨场授权出票 */
  const sel = TICKETS.find((t) => t.id === state.selectedId);
  if (!sel || sel.showId !== showId) state.selectedId = null;
  state.expanded = [];
  persist();
  renderAll();
  setMsg(`已切换到「${showOf(showId).name}」，新出票均按本场授权。`, true);
}

function renderHead() {
  GROUPS.forEach((g, i) => { $(`#h-g-${'abc'[i]}`).textContent = groupLabel(g.id); });
  const sub = $('#subhead-row');
  sub.innerHTML = '';
  GROUPS.forEach((g, gi) => {
    TYPES.forEach((t, ti) => {
      const th = document.createElement('th');
      th.scope = 'col';
      th.id = `h-${g.id}-${t.id}`;
      th.innerHTML = `<span class="type-name">${t.name}</span>`;
      sub.appendChild(th);
    });
  });
}

function ticketRow(ticket) {
  const tr = document.createElement('tr');
  tr.id = `row-${ticket.id}`;
  const inCurrent = ticket.showId === state.currentShow;
  const revoked = isRevoked(ticket.showId, ticket.typeId);
  tr.className = inCurrent ? (revoked ? 'row-revoked' : 'row-available') : 'row-other-show';

  const expandTd = document.createElement('td');
  const expBtn = document.createElement('button');
  expBtn.type = 'button';
  expBtn.className = 'expand-btn';
  const open = state.expanded.includes(ticket.id);
  expBtn.setAttribute('aria-expanded', String(open));
  expBtn.setAttribute('aria-controls', `detail-${ticket.id}`);
  expBtn.textContent = open ? '收起' : '展开';
  expBtn.disabled = !inCurrent;
  expBtn.addEventListener('click', () => toggleDetail(ticket.id));
  expandTd.appendChild(expBtn);
  tr.appendChild(expandTd);

  const codeTh = document.createElement('th');
  codeTh.scope = 'row';
  codeTh.id = `code-${ticket.id}`;
  codeTh.textContent = ticket.id;
  tr.appendChild(codeTh);

  /* 9 个票种列：只有票据本票种所在格放单选控件，身份由数据决定，不靠列位置 */
  for (const g of GROUPS) {
    for (const t of TYPES) {
      const td = document.createElement('td');
      td.setAttribute('headers', `h-g-${'abc'[GROUPS.indexOf(g)]} h-${g.id}-${t.id}`);
      if (g.id === ticket.groupId && t.id === ticket.typeId) {
        td.className = 'radio-cell';
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'ticket-pick';
        radio.value = ticket.id;
        radio.checked = state.selectedId === ticket.id;
        radio.disabled = !inCurrent || revoked;
        /* 可访问名与出票/收件使用同一数据源，杜绝“说旧组、收邻票” */
        radio.setAttribute('aria-labelledby', `code-${ticket.id} h-g-${'abc'[GROUPS.indexOf(g)]} h-${g.id}-${t.id}`);
        radio.setAttribute('aria-label',
          `${showOf(ticket.showId).name} ${groupLabel(ticket.groupId)} ${t.name} 票码 ${ticket.id}${revoked ? ' 已撤档禁选' : ''}`);
        radio.addEventListener('change', () => selectTicket(ticket.id));
        td.appendChild(radio);
      }
      tr.appendChild(td);
    }
  }

  const statusTd = document.createElement('td');
  const badge = document.createElement('span');
  if (!inCurrent) {
    badge.className = 'badge badge-muted'; badge.textContent = '他场票据';
  } else if (revoked) {
    badge.className = 'badge badge-warn'; badge.textContent = '本场已撤档';
  } else {
    badge.className = 'badge badge-ok'; badge.textContent = '可出票';
  }
  statusTd.appendChild(badge);
  tr.appendChild(statusTd);

  const actTd = document.createElement('td');
  const actBtn = document.createElement('button');
  actBtn.type = 'button';
  actBtn.className = 'issue-row-btn';
  actBtn.textContent = '选这张';
  actBtn.disabled = !inCurrent || revoked;
  actBtn.setAttribute('aria-label', `选择票码 ${ticket.id}（${groupLabel(ticket.groupId)} ${typeOf(ticket.typeId).name}）`);
  actBtn.addEventListener('click', () => {
    if (!radioDisabled(ticket)) { selectTicket(ticket.id); $('#issue-btn').focus(); }
  });
  actTd.appendChild(actBtn);
  tr.appendChild(actTd);
  return tr;
}

function radioDisabled(ticket) {
  return ticket.showId !== state.currentShow || isRevoked(ticket.showId, ticket.typeId);
}

function detailRow(ticket) {
  const tr = document.createElement('tr');
  tr.id = `detail-${ticket.id}`;
  tr.className = 'detail-row';
  /* 未展开时整行不在可访问性树中：细票种仅按展开取得 */
  tr.hidden = !state.expanded.includes(ticket.id);
  const td = document.createElement('td');
  td.colSpan = 13;
  td.textContent = ticket.detail;
  tr.appendChild(td);
  return tr;
}

function renderTable() {
  const tbody = $('#ticket-tbody');
  tbody.innerHTML = '';
  TICKETS.forEach((ticket) => {
    tbody.appendChild(ticketRow(ticket));
    tbody.appendChild(detailRow(ticket));
  });
}

function toggleDetail(id) {
  const i = state.expanded.indexOf(id);
  if (i >= 0) state.expanded.splice(i, 1); else state.expanded.push(id);
  persist();
  const btn = document.querySelector(`#row-${id} .expand-btn`);
  if (btn) btn.setAttribute('aria-expanded', String(i < 0));
  const d = $(`#detail-${id}`);
  if (d) d.hidden = i >= 0;
  if (btn) btn.textContent = i < 0 ? '收起' : '展开';
}

function selectTicket(id) {
  const ticket = TICKETS.find((t) => t.id === id);
  if (!ticket || radioDisabled(ticket)) return;
  state.selectedId = id;
  persist();
  const out = $('#selection-out');
  out.textContent = `${showOf(ticket.showId).name} ｜ ${groupLabel(ticket.groupId)} ｜ ${typeOf(ticket.typeId).name} ｜ ${ticket.id}`;
  $('#issue-btn').setAttribute('aria-disabled', 'false');
  document.querySelectorAll('input[name="ticket-pick"]').forEach((r) => { r.checked = r.value === id; });
  setMsg(`已选 ${id}，读屏票组与收件栏一致。`, true);
}

function issueSelected() {
  const t0 = performance.now();
  const ticket = TICKETS.find((t) => t.id === state.selectedId);
  if (!ticket) { setMsg('请先选择一张当前场次的票据。', false); return null; }
  /* 授权闸：场次 + 撤档，全部以数据身份判定 */
  if (ticket.showId !== state.currentShow) {
    setMsg(`拒绝出票：${ticket.id} 不属于当前「${showOf(state.currentShow).name}」授权范围。`, false);
    return null;
  }
  if (isRevoked(ticket.showId, ticket.typeId)) {
    setMsg(`拒绝出票：票种「${typeOf(ticket.typeId).name}」已在本场撤档；其他票种仍可办理。`, false);
    return null;
  }
  const receipt = {
    no: `LS-${state.receiptSeq++}`,
    code: ticket.id,
    showId: ticket.showId,
    groupLabel: groupLabel(ticket.groupId),
    typeName: typeOf(ticket.typeId).name,
    at: Date.now(),
  };
  state.received.push(receipt);
  state.metrics.issueCount += 1;
  state.metrics.lastIssueLatencyMs = performance.now() - t0;
  persist();
  renderReceipts();
  setMsg(`放行成功：收件号 ${receipt.no}，实收代码 ${receipt.code}，授权场次 ${showOf(receipt.showId).name}。`, true);
  return receipt;
}

function renderReceipts() {
  const tbody = $('#recv-tbody');
  tbody.innerHTML = '';
  state.received.slice().reverse().forEach((r) => {
    const tr = document.createElement('tr');
    [r.no, r.code, showOf(r.showId).name, r.groupLabel, r.typeName, new Date(r.at).toLocaleString('zh-CN')]
      .forEach((v) => { const td = document.createElement('td'); td.textContent = v; tr.appendChild(td); });
    tbody.appendChild(tr);
  });
}

function renderAdmin() {
  const gs = $('#group-select');
  gs.innerHTML = '';
  GROUPS.forEach((g) => {
    const o = document.createElement('option');
    o.value = g.id; o.textContent = groupLabel(g.id);
    gs.appendChild(o);
  });
  $('#rename-input').value = groupLabel(gs.value);
  gs.onchange = () => { $('#rename-input').value = groupLabel(gs.value); };

  const ts = $('#type-select');
  ts.innerHTML = '';
  GROUPS.forEach((g) => TYPES.forEach((t) => {
    const o = document.createElement('option');
    o.value = `${g.id}:${t.id}`;
    o.textContent = `${groupLabel(g.id)} / ${t.name}`;
    o.dataset.group = g.id; o.dataset.type = t.id;
    ts.appendChild(o);
  }));
}

function bindAdmin() {
  $('#rename-btn').addEventListener('click', () => {
    const gid = $('#group-select').value;
    const name = $('#rename-input').value.trim();
    if (!name) { setMsg('栏名不能为空。', false); return; }
    state.groupLabels[gid] = name; /* 只动标签，groupId 与全部票据不变 */
    persist();
    renderAll();
    setMsg(`栏名已改为「${name}」，票种身份与已签收件均不变。`, true);
  });
  $('#revoke-btn').addEventListener('click', () => {
    const [gid, tid] = $('#type-select').value.split(':');
    const k = revokeKey(state.currentShow, tid);
    if (!state.revoked.includes(k)) state.revoked.push(k);
    if (state.selectedId) {
      const sel = TICKETS.find((t) => t.id === state.selectedId);
      if (sel && sel.showId === state.currentShow && sel.typeId === tid) state.selectedId = null;
    }
    persist();
    renderAll();
    setMsg(`「${showOf(state.currentShow).name}」已撤掉票种「${typeOf(tid).name}」，仅该类被拒。`, true);
  });
  $('#restore-btn').addEventListener('click', () => {
    const [, tid] = $('#type-select').value.split(':');
    state.revoked = state.revoked.filter((k) => k !== revokeKey(state.currentShow, tid));
    persist();
    renderAll();
    setMsg(`票种「${typeOf(tid).name}」已恢复办理。`, true);
  });
  $('#issue-btn').addEventListener('click', issueSelected);
}

function renderAll() {
  renderTabs();
  renderHead();
  renderTable();
  renderReceipts();
  renderAdmin();
  const sel = TICKETS.find((t) => t.id === state.selectedId);
  const out = $('#selection-out');
  if (sel && !radioDisabled(sel)) {
    out.textContent = `${showOf(sel.showId).name} ｜ ${groupLabel(sel.groupId)} ｜ ${typeOf(sel.typeId).name} ｜ ${sel.id}`;
    $('#issue-btn').setAttribute('aria-disabled', 'false');
  } else {
    out.textContent = '未选票据';
    $('#issue-btn').setAttribute('aria-disabled', 'true');
  }
}

/* 测试/自动化钩子 */
window.__app = {
  state: () => state,
  tickets: TICKETS,
  shows: SHOWS,
  groups: GROUPS,
  types: TYPES,
  switchShow,
  selectTicket,
  issueSelected,
  toggleDetail,
  isRevoked,
  groupLabel,
  resetAll: () => { localStorage.removeItem(STORE_KEY); state = defaultState(); renderAll(); },
  markRound: () => { state.metrics.rounds += 1; persist(); },
  heap: () => (performance.memory ? performance.memory.usedJSHeapSize : null),
  HEAP_LIMIT: 17 * 1048576,
};

document.addEventListener('DOMContentLoaded', () => {
  bindAdmin();
  renderAll();
});
