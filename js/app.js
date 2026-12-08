/* 画面の制御: ラボ / サンドボックス / 練習問題 / 早見表 */
{
'use strict';
const { esc } = Topo;
const $ = id => document.getElementById(id);
const KEY = 'az700-handson-v1';

/* ---------- 保存 ---------- */
let store = { envs: { lab: Sim.fresh(), sandbox: Sim.fresh() }, done: {}, quiz: { ans: {}, dom: 'all', idx: 0 }, hist: [] };
try { const raw = localStorage.getItem(KEY); if (raw) { const v = JSON.parse(raw); store = Object.assign(store, v); store.envs = Object.assign({ lab: Sim.fresh(), sandbox: Sim.fresh() }, v.envs || {}); } } catch (e) { /* 保存なしで続行 */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { /* 無視 */ } };

let view = 'labs', labId = null, tab = 'topo';
const mode = () => (view === 'sandbox' ? 'sandbox' : 'lab');
const env = () => store.envs[mode()];
const setEnv = s => { store.envs[mode()] = s; };
const curLab = () => Labs.list.find(l => l.id === labId);

/* ---------- 共通 UI ---------- */
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 2600);
}
function confirmBox(title, text, yes) {
  $('mtitle').textContent = title; $('mtext').textContent = text; $('modal').hidden = false; $('myes').focus();
  const close = () => { $('modal').hidden = true; $('myes').onclick = $('mno').onclick = null; };
  $('myes').onclick = () => { close(); yes(); };
  $('mno').onclick = close;
}
$('modal').addEventListener('click', e => { if (e.target.id === 'modal') $('modal').hidden = true; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('modal').hidden = true; });
new MutationObserver(() => {
  for (const c of document.querySelectorAll('.stack td:not([data-l])')) { let i = 0, p = c; while ((p = p.previousElementSibling)) i += p.colSpan; c.dataset.l = c.closest('table').rows[0].cells[i]?.textContent || ''; }
}).observe(document, { childList: true, subtree: true });

/* ---------- ターミナル ---------- */
const tout = $('tout'), tcmd = $('tcmd');
function print(lines) {
  const frag = document.createDocumentFragment();
  for (const [cls, text] of lines) { const d = document.createElement('div'); d.className = cls; d.textContent = text; frag.appendChild(d); }
  tout.appendChild(frag);
  while (tout.childNodes.length > 1500) tout.removeChild(tout.firstChild);
  tout.scrollTop = tout.scrollHeight;
}
function greet() {
  tout.textContent = '';
  print([['info', mode() === 'sandbox' ? 'サンドボックス: 自由に az コマンドを試せます。' : 'ラボ用の環境です。左の手順に沿ってコマンドを実行しましょう。'],
    ['dim', 'help で対応コマンドの一覧、help network vnet のように絞り込みもできます。↑↓ で履歴、Tab で補完。']]);
  const h = env().history; if (h.length) print([['dim', `(この環境ではこれまでに ${h.length} 個のコマンドを実行済みです)`]]);
}
function runLine(line, quiet) {
  line = line.trim(); if (!line) return;
  if (!quiet) print([['cmd', line]]);
  const w = line.split(/\s+/);
  if (w[0] === 'clear') { tout.textContent = ''; return; }
  if (w[0] === 'help') { print([['out', Sim.help(w.slice(1).join(' ').replace(/^az\s*/, ''))]]); return; }
  if (w[0] === 'history') { print([['out', env().history.map((h, i) => `${String(i + 1).padStart(4)}  ${h}`).join('\n') || '(履歴なし)']]); return; }
  if (w[0] === 'reset') { resetEnv(); return; }
  let r;
  try { r = Sim.exec(env(), line); }
  catch (e) { print([['err', 'シミュレーター内部エラー: ' + e.message]]); return; }
  setEnv(r.state);
  if (!quiet) print(r.lines);
  else if (!r.ok) print([['err', line], ...r.lines]);
}
function runMany(text, quiet) {
  const lines = Sim.splitScript(text);
  const before = doneSet();
  for (const l of lines) runLine(l, quiet);
  if (!quiet) store.hist = [...store.hist.filter(h => !lines.includes(h)), ...lines].slice(-200);
  save(); refresh(before);
}
let hpos = -1;
$('tform').addEventListener('submit', e => { e.preventDefault(); const v = tcmd.value; tcmd.value = ''; hpos = -1; runMany(v); });
tcmd.addEventListener('paste', e => {
  const t = (e.clipboardData || window.clipboardData).getData('text');
  if (/\n/.test(t.trim())) { e.preventDefault(); tcmd.value = ''; runMany(t); }
});
tcmd.addEventListener('keydown', e => {
  const h = store.hist;
  if (e.key === 'ArrowUp' && h.length) { e.preventDefault(); hpos = hpos < 0 ? h.length - 1 : Math.max(0, hpos - 1); tcmd.value = h[hpos]; }
  else if (e.key === 'ArrowDown' && hpos >= 0) { e.preventDefault(); hpos++; if (hpos >= h.length) { hpos = -1; tcmd.value = ''; } else tcmd.value = h[hpos]; }
  else if (e.key === 'Tab') {
    e.preventDefault();
    const v = tcmd.value.replace(/^\s+/, ''); const typed = v.replace(/^az\s*/, '');
    if (/\s-/.test(' ' + typed)) return;
    const cands = Sim.commands().filter(c => c.startsWith(typed.trimEnd()) || c.startsWith(typed));
    if (cands.length === 1) tcmd.value = 'az ' + cands[0] + ' ';
    else if (cands.length > 1) {
      const words = typed.split(/\s+/).filter(Boolean); const next = new Set(cands.map(c => c.split(' ').slice(0, words.length + (typed.endsWith(' ') || !words.length ? 1 : 0)).join(' ')));
      if (next.size === 1) tcmd.value = 'az ' + [...next][0] + ' ';
      print([['dim', cands.slice(0, 12).map(c => 'az ' + c).join('\n') + (cands.length > 12 ? `\n… ほか ${cands.length - 12} 件` : '')]]);
    }
  }
});
$('tclear').onclick = () => { tout.textContent = ''; tcmd.focus(); };
$('treset').onclick = () => resetEnv();
function resetEnv() {
  confirmBox('環境をリセットしますか', `${mode() === 'sandbox' ? 'サンドボックス' : 'ラボ'}の環境にあるリソースをすべて削除して、空の状態に戻します。`, () => {
    setEnv(Sim.fresh()); save(); greet(); refresh(); toast('環境をリセットしました');
  });
}

/* ---------- ラボ ---------- */
const labEnvFor = l => store.envs.lab.labId === l.id;
function doneSet(l = curLab()) {
  if (!l || mode() !== 'lab' || !labEnvFor(l)) return new Set();
  return new Set(l.steps.map((st, i) => { try { return st.ok(store.envs.lab) ? i : -1; } catch (e) { return -1; } }).filter(i => i >= 0));
}
function startLab(l) {
  const go = () => {
    let s = Sim.fresh(); s.labId = l.id; store.envs.lab = s; greet();
    if (l.pre.length) {
      print([['info', `# ラボ ${l.n} の準備: 前提となるリソースを ${l.pre.length} 個のコマンドで作成しています…`]]);
      for (const c of l.pre) { const r = Sim.exec(store.envs.lab, c); store.envs.lab = r.state; print([[r.ok ? 'dim' : 'err', c]]); }
      store.envs.lab.history = [...l.pre]; store.envs.lab.events = []; store.envs.lab.tests = []; store.envs.lab.last = null;
      print([['ok', '✓ 準備ができました。手順 1 から始めましょう。']]);
    } else print([['ok', `✓ ラボ ${l.n} 用の空の環境を用意しました。`]]);
    save(); refresh(); tcmd.focus();
  };
  const s = store.envs.lab;
  if (s.history.length && s.labId !== l.id) confirmBox(`ラボ ${l.n} を開始しますか`, 'ラボ用の環境をリセットして、このラボの前提リソースを作成します。', go);
  else go();
}
function renderLabList() {
  const s = store.envs.lab;
  $('side').innerHTML = `<h2>ハンズオン ラボ</h2>
<p class="meta">AZ-700 の出題範囲に沿った ${Labs.list.length} 本のラボです。az コマンドを打つと、構成図と接続テストで結果をすぐ確かめられます。実際の Azure には接続しないので、料金はかかりません。</p>
<ul class="labs">${Labs.list.map(l => {
    const done = store.done[l.id], cur = s.labId === l.id && !done;
    return `<li class="${done ? 'done' : ''}"><a href="#lab-${l.n}"><span class="no">${done ? '✓' : l.n}</span><span><b>${esc(l.title)}</b><small>${esc(l.domain)} · ${l.steps.length} 手順</small></span><em>${cur ? '進行中' : '約 ' + l.minutes + ' 分'}</em></a></li>`;
  }).join('')}</ul>
<div class="tips"><h3>使い方</h3><ul>
<li>各手順の「コマンドを表示」でヒントが見られます。まずは自分で打ってみて、詰まったら「実行」。</li>
<li>わざとエラーを出すのも勉強になります。メッセージには試験で問われる理由が書いてあります。</li>
<li>「実環境用スクリプト」タブから、成功したコマンドを本物の Azure で試せる形でコピーできます。</li></ul></div>`;
}
function renderLab() {
  const l = curLab(); if (!l) return renderLabList();
  const active = labEnvFor(l), ds = doneSet(l), n = ds.size, all = n === l.steps.length;
  const first = l.steps.findIndex((_, i) => !ds.has(i));
  $('side').innerHTML = `<button class="back" type="button" data-go="#labs">← ラボ一覧</button>
<h2>ラボ ${l.n}: ${esc(l.title)}</h2>
<p class="meta">AZ-700: ${esc(l.domain)}<br>書籍の関連テーマ: ${esc(l.book)}</p>
<div class="intro">${l.intro}</div>
${active ? '' : `<div class="start"><p>${l.pre.length ? `前提となる環境 (${l.pre.length} コマンド分) を自動で作成してから始めます。` : '空の環境から始めます。'}</p><button class="btn" type="button" data-start>このラボを開始</button></div>`}
${active ? `<div class="prog"><span>${n} / ${l.steps.length} 完了</span><span class="bar"><i style="width:${n / l.steps.length * 100}%"></i></span></div>` : ''}
${all && active ? `<div class="complete">ラボ ${l.n} を完了しました。下の「試験のポイント」を確認したら、次のラボへ進みましょう。${l.n < Labs.list.length ? ` <a href="#lab-${l.n + 1}">ラボ ${l.n + 1} へ</a>` : ''}</div>` : ''}
<ol class="steps">${l.steps.map((st, i) => `<li class="${ds.has(i) ? 'done' : (active && i === first ? 'cur' : '')}">
<h4>${esc(st.t)}</h4>${st.d ? `<p>${st.d}</p>` : ''}
<details${active && i === first && !ds.has(i) ? '' : ''}><summary>コマンドを表示</summary><div class="cmdbox">${esc(st.cmd.join('\n'))}</div>
<div class="cmdact"><button type="button" data-run="${i}"${active ? '' : ' disabled'}>実行</button><button type="button" data-fill="${i}">入力欄へ</button></div></details></li>`).join('')}</ol>
<div class="tips"><h3>試験のポイント</h3><ul>${l.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>
${active ? '<p><button class="btn ghost" type="button" data-start>このラボを最初からやり直す</button></p>' : ''}`;
}
$('side').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const l = curLab();
  if (b.dataset.go) location.hash = b.dataset.go;
  else if (b.hasAttribute('data-start') && l) { if (labEnvFor(l)) confirmBox('最初からやり直しますか', 'このラボの環境を作り直します。', () => { store.envs.lab.history = []; startLab(l); }); else startLab(l); }
  else if (b.dataset.run !== undefined && l) runMany(l.steps[+b.dataset.run].cmd.join('\n'));
  else if (b.dataset.fill !== undefined && l) { tcmd.value = l.steps[+b.dataset.fill].cmd[0]; tcmd.focus(); if (innerWidth < 900) $('term').scrollIntoView({ behavior: 'smooth', block: 'end' }); }
  else if (b.dataset.preset) loadPreset(b.dataset.preset);
  else if (b.dataset.tpl) { tcmd.value = b.dataset.tpl; tcmd.focus(); }
});

/* ---------- サンドボックス ---------- */
const PRESETS = {
  empty: { t: '空の環境', cmds: [] },
  hub: { t: 'ハブ & スポーク (ピアリング済み)', lab: 'lab4', upto: 0 },
  fw: { t: 'ハブの Firewall 経由でスポーク間通信', lab: 'lab4', upto: 9 },
  vpn: { t: 'サイト間 VPN + ゲートウェイ転送', lab: 'lab7', upto: 5 },
  lb: { t: 'Load Balancer + Web サーバー 2 台', lab: 'lab8', upto: 9 },
  agw: { t: 'Application Gateway (パス ベース)', lab: 'lab9', upto: 7 },
};
function presetCmds(p) {
  if (p.cmds) return p.cmds;
  const l = Labs.list.find(x => x.id === p.lab);
  return [...l.pre, ...l.steps.slice(0, p.upto).flatMap(st => st.cmd.filter(c => !/test-connectivity|list |show-effective|backend-health|^curl/.test(c)))];
}
function loadPreset(k) {
  const p = PRESETS[k];
  confirmBox(`「${p.t}」を読み込みますか`, 'サンドボックスの現在の環境は置き換えられます。', () => {
    let s = Sim.fresh(); for (const c of presetCmds(p)) s = Sim.exec(s, c).state;
    s.events = []; s.tests = []; store.envs.sandbox = s; save(); greet(); refresh();
    print([['ok', `✓ ${p.t} を読み込みました (${s.history.length} コマンド)。「リソース」タブで中身を確認できます。`]]);
  });
}
const TPL = [
  ['VNet を作る', 'az network vnet create -g rg-lab -n vnet1 --address-prefixes 10.0.0.0/16 --subnet-name default --subnet-prefixes 10.0.0.0/24'],
  ['サブネットを追加', 'az network vnet subnet create -g rg-lab --vnet-name vnet1 -n snet2 --address-prefixes 10.0.1.0/24'],
  ['VM を作る', 'az vm create -g rg-lab -n vm1 --image Ubuntu2204 --vnet-name vnet1 --subnet default --public-ip-address "" --nsg "" --admin-username azureuser --generate-ssh-keys'],
  ['NSG 規則', 'az network nsg rule create -g rg-lab --nsg-name nsg1 -n allow-https --priority 100 --protocol Tcp --destination-port-ranges 443'],
  ['ピアリング', 'az network vnet peering create -g rg-lab -n a-to-b --vnet-name vnet1 --remote-vnet vnet2 --allow-vnet-access'],
  ['UDR', 'az network route-table route create -g rg-lab --route-table-name rt1 -n default --address-prefix 0.0.0.0/0 --next-hop-type VirtualAppliance --next-hop-ip-address 10.0.100.4'],
  ['有効なルート', 'az network nic show-effective-route-table -g rg-lab -n vm1VMNic -o table'],
  ['接続テスト', 'az network watcher test-connectivity -g rg-lab --source-resource vm1 --dest-address 10.0.1.4 --dest-port 22'],
];
function renderSandbox() {
  $('side').innerHTML = `<h2>サンドボックス</h2>
<p class="meta">ラボとは別の環境です。好きな構成を作って、接続テストで確かめましょう。まずは <code>az group create -n rg-lab -l japaneast</code> から。</p>
<h3>構成を読み込む</h3><div class="palette">${Object.entries(PRESETS).map(([k, p]) => `<button type="button" data-preset="${k}">${esc(p.t)}</button>`).join('')}</div>
<h3>コマンドのひな形</h3><div class="palette">${TPL.map(([t, c]) => `<button type="button" data-tpl="${esc(c)}">${esc(t)}<small>${esc(c.slice(0, 64))}…</small></button>`).join('')}</div>
<h3>やってみよう</h3><ol class="chal">
<li>アドレス空間が重なる VNet 同士をピアリングして、エラーを確かめる。</li>
<li>GatewaySubnet に /30 を指定する。AzureFirewallSubnet を /27 で作る。</li>
<li>NSG の優先度を 50 や 5000 にしてみる。同じ優先度の規則を 2 つ作る。</li>
<li>0.0.0.0/0 を Firewall に向ける UDR を作り、インターネット宛ての接続テストで SNAT がどう変わるか見る。</li>
<li>ルート テーブルを <code>--disable-bgp-route-propagation true</code> で作り、スポークからオンプレミスへの経路が消えることを確かめる。</li>
<li>VM の NIC と サブネットの両方に NSG を付け、片方だけで許可したときの結果を比べる。</li></ol>`;
}

/* ---------- 作業エリア ---------- */
function renderTopo() {
  const p = $('pane-topo');
  if (mode() === 'lab' && curLab() && !labEnvFor(curLab())) { p.innerHTML = `<div class="empty-topo"><div><b>ラボ ${curLab().n} はまだ始まっていません</b>左の「このラボを開始」を押すと、前提の環境がここに描かれます。</div></div>`; renderTopo.fit = null; return; }
  const r = Topo.render(env());
  if (!r) { p.innerHTML = `<div class="empty-topo"><div><b>まだ VNet がありません</b>${mode() === 'lab' && curLab() && !labEnvFor(curLab()) ? '左の「このラボを開始」を押すと環境が用意されます。' : 'ターミナルで VNet を作ると、ここに構成図が描かれます。'}</div></div>`; return; }
  p.innerHTML = r.svg;
  const svg = p.querySelector('svg'); const fit = () => { const avail = p.clientWidth - 32; svg.style.width = Math.min(r.w, Math.max(avail, r.w * 0.62)) + 'px'; };
  fit(); renderTopo.fit = fit;
}
const topoRO = new ResizeObserver(() => renderTopo.fit && renderTopo.fit()); topoRO.observe($('pane-topo'));
function renderRes() {
  const s = env(), sec = [];
  const T = (title, rows, cols) => rows.length ? sec.push(`<h2>${title}</h2><div class="scroll"><table class="stack"><thead><tr>${cols.map(c => `<th>${c[0]}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${cols.map(c => `<td>${esc(c[1](r) ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`) : 0;
  T('仮想ネットワークとサブネット', Object.values(s.vnets).flatMap(v => [{ v, sn: null }, ...Object.values(v.subnets).map(sn => ({ v, sn }))]),
    [['VNet', r => r.sn ? '' : r.v.name], ['サブネット', r => r.sn ? r.sn.name : '(アドレス空間)'], ['範囲', r => r.sn ? r.sn.prefix : r.v.prefixes.join(', ')], ['NSG', r => r.sn && r.sn.nsg], ['ルート テーブル', r => r.sn && r.sn.rt], ['NAT', r => r.sn && r.sn.nat]]);
  T('VNet ピアリング', s.peerings, [['名前', p => p.name], ['VNet → リモート', p => `${p.vnet} → ${p.remote}`], ['状態', p => Sim.peerState(s, p)], ['設定', p => [p.allowVnetAccess && 'VNetアクセス', p.allowForwarded && '転送許可', p.allowGwTransit && 'GW転送', p.useRemoteGw && 'リモートGW使用'].filter(Boolean).join(', ')]]);
  T('仮想マシン', Object.values(s.vms), [['名前', v => v.name], ['場所', v => `${v.vnet}/${v.subnet}`], ['プライベート IP', v => v.ip], ['パブリック IP', v => v.pip ? s.pips[v.pip].ip : ''], ['NIC の NSG', v => v.nicNsg]]);
  T('ネットワーク セキュリティ グループ', Object.values(s.nsgs).flatMap(n => n.rules.length ? n.rules.map(r => ({ n, r })) : [{ n, r: null }]),
    [['NSG', x => x.n.name], ['規則', x => x.r ? x.r.name : '(カスタム規則なし)'], ['優先度', x => x.r && x.r.priority], ['方向', x => x.r && x.r.direction], ['許可/拒否', x => x.r && x.r.access], ['送信元 → 宛先:ポート', x => x.r && `${x.r.src.join(' ')} → ${x.r.dst.join(' ')}:${x.r.ports.join(',')}`]]);
  T('ルート テーブル', Object.values(s.rts).flatMap(t => t.routes.length ? t.routes.map(r => ({ t, r })) : [{ t, r: null }]),
    [['テーブル', x => x.t.name + (x.t.disableBgp ? ' (BGP 伝達なし)' : '')], ['ルート', x => x.r && x.r.name], ['プレフィックス', x => x.r && x.r.prefix], ['次ホップ', x => x.r && `${x.r.type} ${x.r.ip}`]]);
  T('Azure Firewall', Object.values(s.fws).flatMap(f => f.rules.length ? f.rules.map(r => ({ f, r })) : [{ f, r: null }]),
    [['Firewall', x => `${x.f.name} (${x.f.ip || '未配置'})`], ['コレクション', x => x.r && `${x.r.collection} (${x.r.priority}, ${x.r.action})`], ['ルール', x => x.r && x.r.name], ['内容', x => x.r && `${x.r.protocols.join('/')} ${x.r.src.join(' ')} → ${x.r.dst.join(' ')}:${x.r.ports.join(',')}`]]);
  T('ゲートウェイと接続', [...Object.values(s.gws).map(g => ({ k: 'ゲートウェイ', n: g.name, d: `${g.type} ${g.sku} ${g.vpnType || ''} / ${g.vnet} / ${g.ip}` })), ...Object.values(s.lngs).map(l => ({ k: 'ローカル GW', n: l.name, d: `${l.gwIp} / ${l.prefixes.join(', ')}` })), ...Object.values(s.conns).map(c => ({ k: '接続', n: c.name, d: `${c.gw} ⇄ ${c.lng}` }))],
    [['種類', x => x.k], ['名前', x => x.n], ['詳細', x => x.d]]);
  T('送信・管理', [...Object.values(s.nats).map(n => ({ k: 'NAT Gateway', n: n.name, d: n.pips.map(p => s.pips[p].ip).join(', ') })), ...Object.values(s.bastions).map(b => ({ k: 'Bastion', n: b.name, d: `${b.sku}${b.tunneling ? ' / トンネリング有効' : ''} / ${b.vnet}` })), ...Object.values(s.pips).map(p => ({ k: 'パブリック IP', n: p.name, d: `${p.ip} → ${p.usedBy || '未使用'}` }))],
    [['種類', x => x.k], ['名前', x => x.n], ['詳細', x => x.d]]);
  T('ロード バランサー', Object.values(s.lbs || {}).flatMap(l => [
      ...Object.entries(l.pools).map(([k, v]) => ({ l, a: 'プール ' + k, b: v.map(nic => nic.replace(/VMNic$/, '')).join(', ') || '(メンバーなし)' })),
      ...Object.entries(l.probes).map(([k, p]) => ({ l, a: 'プローブ ' + k, b: `${p.protocol} ${p.port}${p.path ? ' ' + p.path : ''}` })),
      ...l.rules.map(r => ({ l, a: '規則 ' + r.name, b: `${r.protocol} ${r.fport} → ${r.bport} / ${r.pool}${r.probe ? ' / ' + r.probe : ''}` }))]),
    [['名前', x => `${x.l.name} (${x.l.pip ? 'パブリック ' + (s.pips[x.l.pip] || {}).ip : '内部 ' + x.l.ip})`], ['項目', x => x.a], ['内容', x => x.b]]);
  T('Application Gateway', Object.values(s.agws || {}).flatMap(a => [
      ...Object.entries(a.pools).map(([k, v]) => ({ a, k: 'プール ' + k, b: v.join(', ') || '(空)' })),
      ...a.rules.map(r => ({ a, k: `ルール ${r.name} (優先度 ${r.priority})`, b: r.type === 'PathBasedRouting' ? `パス ベース: ${r.pathMap}` : `基本 → ${r.pool}` })),
      ...Object.values(a.pathMaps).flatMap(m => [...m.rules.map(r => ({ a, k: `パス ${m.name}/${r.name}`, b: `${r.paths.join(', ')} → ${r.pool}` })), { a, k: `パス ${m.name} (既定)`, b: m.defPool }])]),
    [['名前', x => `${x.a.name} (${x.a.sku}, ${(s.pips[x.a.pip] || {}).ip})`], ['項目', x => x.k], ['内容', x => x.b]]);
  T('プライベート DNS', Object.values(s.zones).flatMap(z => [...Object.values(z.links).map(l => ({ z: z.name, a: 'リンク ' + l.name, b: `${l.vnet}${l.reg ? ' (自動登録)' : ' (解決のみ)'}` })), ...Sim.zoneRecords(s, z).map(r => ({ z: z.name, a: 'A ' + r.name, b: r.ips.join(', ') + (r.auto ? ' (自動)' : '') }))]),
    [['ゾーン', x => x.z], ['項目', x => x.a], ['値', x => x.b]]);
  $('pane-res').innerHTML = sec.join('') || '<p class="muted">まだリソースがありません。</p>';
}
function renderScript() {
  const s = env(), h = s.history;
  const rgs = Object.keys(s.rgs);
  const text = ['#!/usr/bin/env bash', '# AZ-700 ハンズオン — シミュレーターで成功したコマンド', 'set -euo pipefail', '', ...h, '', '# 後片付け (課金を止める)', ...rgs.map(g => `# az group delete -n ${g} --yes --no-wait`)].join('\n');
  $('pane-script').innerHTML = `<div class="warn">実際の Azure で実行すると課金されます。特に Azure Firewall・VPN Gateway・Bastion は時間単位の料金が高めです。終わったらリソース グループごと削除しましょう。接続テストには VM に Network Watcher 拡張機能が必要です。</div>
<p><button class="btn" type="button" id="copy">スクリプトをコピー</button> <span class="muted" id="copied"></span></p><pre class="script">${esc(text)}</pre>`;
  $('copy').onclick = async () => { try { await navigator.clipboard.writeText(text); $('copied').textContent = 'コピーしました'; } catch (e) { $('copied').textContent = 'コピーできませんでした。テキストを選択してコピーしてください。'; } };
}
function renderWork() {
  ['topo', 'res', 'script'].forEach(k => { $('pane-' + k).hidden = k !== tab; document.querySelector(`[data-tab=${k}]`).setAttribute('aria-selected', String(k === tab)); });
  if (tab === 'topo') renderTopo(); else if (tab === 'res') renderRes(); else renderScript();
  const s = env(); const l = s.labId && Labs.list.find(x => x.id === s.labId);
  $('envname').textContent = mode() === 'sandbox' ? '環境: サンドボックス' : l ? `環境: ラボ ${l.n}` : '環境: ラボ (未開始)';
}
document.querySelector('.wtabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; renderWork(); } });

function refresh(before) {
  const l = curLab();
  if (view === 'lab' && l) {
    const after = doneSet(l);
    if (before) {
      const fresh = [...after].filter(i => !before.has(i));
      if (fresh.length) toast(after.size === l.steps.length ? `ラボ ${l.n} 完了!` : `手順 ${Math.max(...fresh) + 1} 完了`);
      if (after.size === l.steps.length && !store.done[l.id]) { store.done[l.id] = true; save(); }
    }
    renderLab();
  } else if (view === 'labs') renderLabList();
  else if (view === 'sandbox') renderSandbox();
  renderWork();
}

/* ---------- 練習問題 ---------- */
function quizList() { const d = store.quiz.dom; return Quiz.Q.map((q, i) => Object.assign({ i }, q)).filter(q => d === 'all' || q.d === d); }
function renderQuiz() {
  const qs = quizList(), qz = store.quiz; if (qz.idx >= qs.length) qz.idx = 0;
  const q = qs[qz.idx], ans = qz.ans[q.i];
  const doms = [['all', 'すべて'], ...Object.entries(Quiz.D)];
  const stat = k => { const list = Quiz.Q.map((x, i) => ({ x, i })).filter(o => k === 'all' || o.x.d === k); const a = list.filter(o => qz.ans[o.i] !== undefined); const c = a.filter(o => qz.ans[o.i] === o.x.a); return { n: list.length, a: a.length, c: c.length }; };
  $('quiz').innerHTML = `<div class="doc qz"><h1>練習問題</h1><p class="lead">AZ-700 の 5 つの分野から ${Quiz.Q.length} 問。答えるとすぐに解説が出ます。</p>
<div class="qtop" role="group" aria-label="分野">${doms.map(([k, t]) => `<button type="button" data-dom="${k}" aria-pressed="${qz.dom === k}">${esc(t)}</button>`).join('')}</div>
<div class="qcard"><div class="qn">${esc(Quiz.D[q.d])} · ${qz.idx + 1} / ${qs.length}</div><h2>${esc(q.q)}</h2>
<div class="choices">${q.c.map((c, i) => `<button type="button" data-ans="${i}" ${ans !== undefined ? 'disabled' : ''} class="${ans === undefined ? '' : i === q.a ? 'right' : i === ans ? 'wrong' : ''}"><b>${'ABCD'[i]}</b><span>${esc(c)}</span></button>`).join('')}</div>
${ans !== undefined ? `<div class="expl"><b>${ans === q.a ? '正解です' : `不正解。正解は ${'ABCD'[q.a]}`}</b>${esc(q.e)}</div>` : ''}
<div class="qnav"><button class="btn ghost" type="button" data-q="-1"${qz.idx === 0 ? ' disabled' : ''}>← 前の問題</button><button class="btn" type="button" data-q="1">${qz.idx + 1 < qs.length ? '次の問題 →' : '最初に戻る'}</button></div></div>
<div class="score">${doms.map(([k, t]) => { const x = stat(k); return `<div>${esc(t)}<b>${x.c} / ${x.n}</b><span class="muted">回答 ${x.a} 問</span><span class="bar"><i style="width:${x.n ? x.c / x.n * 100 : 0}%"></i></span></div>`; }).join('')}</div>
<p><button class="btn ghost" type="button" data-qreset>回答をすべてリセット</button></p></div>`;
}
$('quiz').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return; const qz = store.quiz, qs = quizList();
  if (b.dataset.dom) { qz.dom = b.dataset.dom; qz.idx = 0; }
  else if (b.dataset.ans !== undefined) qz.ans[qs[qz.idx].i] = +b.dataset.ans;
  else if (b.dataset.q) qz.idx = (qz.idx + +b.dataset.q + qs.length) % qs.length;
  else if (b.hasAttribute('data-qreset')) { confirmBox('回答をリセットしますか', 'すべての練習問題の回答記録を消去します。', () => { qz.ans = {}; qz.idx = 0; save(); renderQuiz(); }); return; }
  save(); renderQuiz();
});
$('reference').addEventListener('click', e => { const a = e.target.closest('[data-jump]'); if (a) { e.preventDefault(); $(a.dataset.jump).scrollIntoView({ behavior: 'smooth' }); } });

/* ---------- ルーティング ---------- */
function route() {
  document.getElementById('toast').hidden = true;
  const h = location.hash.slice(1) || 'labs';
  const m = /^lab-(\d+)$/.exec(h);
  const prevMode = mode();
  if (m && Labs.list[+m[1] - 1]) { view = 'lab'; labId = Labs.list[+m[1] - 1].id; }
  else if (['labs', 'sandbox', 'quiz', 'reference'].includes(h)) { view = h; if (h === 'labs') labId = null; }
  else { view = 'labs'; labId = null; }
  const ws = view === 'labs' || view === 'lab' || view === 'sandbox';
  $('ws').hidden = !ws; $('quiz').hidden = view !== 'quiz'; $('reference').hidden = view !== 'reference';
  document.querySelectorAll('[data-nav]').forEach(a => { const on = a.dataset.nav === view || (view === 'lab' && a.dataset.nav === 'labs'); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  if (ws) { if (prevMode !== mode() || !tout.childNodes.length) greet(); refresh(); $('side').scrollTop = 0; }
  if (view === 'quiz') renderQuiz();
}
addEventListener('hashchange', route);
route();
}
