/* シミュレーターの状態からネットワーク トポロジ図 (SVG) を描く */
(function (root) {
'use strict';
const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const W = 300, GX = 84, GY = 64, PAD = 24, TOP = 44, HEAD = 48, CH = 26, CW = (W - 32) / 2 - 3;

function chipsFor(s, v, sn) {
  const out = [];
  Object.values(s.vms).filter(x => x.vnet === v.name && x.subnet === sn.name).forEach(x => out.push({ id: x.name, k: 'vm', t: x.name, ip: x.ip, pip: !!x.pip, nsg: !!x.nicNsg }));
  Object.values(s.fws).filter(x => x.vnet === v.name && x.subnet === sn.name).forEach(x => out.push({ id: x.name, k: 'fw', t: x.name, ip: x.ip }));
  Object.values(s.gws).filter(x => x.vnet === v.name && x.subnet === sn.name).forEach(x => out.push({ id: x.name, k: 'gw', t: x.name, ip: x.ip }));
  Object.values(s.bastions).filter(x => x.vnet === v.name && x.subnet === sn.name).forEach(x => out.push({ id: x.name, k: 'bas', t: x.name, ip: x.ip }));
  Object.values(s.agws || {}).filter(x => x.vnet === v.name && x.subnet === sn.name).forEach(x => out.push({ id: x.name, k: 'agw', t: x.name, ip: x.ip }));
  Object.values(s.lbs || {}).filter(x => x.vnet === v.name && x.subnet === sn.name).forEach(x => out.push({ id: x.name, k: 'lb', t: x.name, ip: x.ip }));
  return out;
}
const badges = sn => [sn.nsg && ['nsg', 'NSG ' + sn.nsg], sn.rt && ['rt', 'UDR ' + sn.rt], sn.nat && ['nat', 'NAT ' + sn.nat]].filter(Boolean);

function render(s) {
  const vnets = Object.values(s.vnets);
  if (!vnets.length) return null;
  const deg = v => s.peerings.filter(p => p.vnet === v.name || p.remote === v.name).length;
  const sorted = vnets.map((v, i) => [v, i]).sort((a, b) => deg(b[0]) - deg(a[0]) || a[1] - b[1]).map(x => x[0]);
  const order = sorted.length >= 2 && deg(sorted[0]) > 0 ? [sorted[1], sorted[0], ...sorted.slice(2)] : vnets;
  const cols = Math.min(3, order.length);
  const pos = {}, boxes = {}, parts = [];

  // カードの高さ
  const cards = order.map(v => {
    const subs = Object.values(v.subnets).map(sn => {
      const ch = chipsFor(s, v, sn), b = badges(sn);
      return { sn, ch, b, h: 28 + (b.length ? 20 : 0) + Math.ceil(ch.length / 2) * (CH + 6) + 6 };
    });
    return { v, subs, h: HEAD + subs.reduce((n, x) => n + x.h + 8, 0) + (subs.length ? 6 : 34) };
  });
  const rows = []; cards.forEach((c, i) => { (rows[Math.floor(i / cols)] = rows[Math.floor(i / cols)] || []).push(c); });
  let y = TOP;
  rows.forEach((row, ri) => {
    const rh = Math.max(...row.map(c => c.h));
    row.forEach((c, ci) => { c.x = PAD + ci * (W + GX); c.y = y; c.row = ri; c.col = ci; boxes[c.v.name] = { x: c.x, y: c.y, w: W, h: c.h }; });
    y += rh + GY;
  });
  const needNet = s.last && s.last.path.includes('internet');
  const lng = Object.values(s.lngs)[0];
  const pubLbs = Object.values(s.lbs || {}).filter(l => l.pip);
  const side = needNet || lng || pubLbs.length;
  const totalW = PAD * 2 + cols * W + (cols - 1) * GX + (side ? GX + 150 : 0);
  let totalH = y - GY + PAD;

  // 外部ノード
  const ex = PAD + cols * (W + GX);
  let sy = TOP;
  if (needNet) { pos.internet = { x: ex, y: sy, w: 150, h: 58 }; sy += 58 + 26; }
  pubLbs.forEach(l => { pos[l.name] = { x: ex, y: sy, w: 150, h: 64 }; sy += 64 + 22; });
  totalH = Math.max(totalH, sy + PAD);
  if (lng) {
    const gwv = Object.values(s.gws).find(g => Object.values(s.conns).some(c => c.gw === g.name && c.lng === lng.name));
    const gy = gwv && boxes[gwv.vnet] ? boxes[gwv.vnet].y + boxes[gwv.vnet].h - 80 : TOP + (needNet ? 90 : 0);
    pos.onprem = { x: ex, y: Math.max(gy, sy), w: 150, h: 76 };
    totalH = Math.max(totalH, pos.onprem.y + 76 + PAD);
  }

  // ピアリング線 (カードの下に描く)
  const done = new Set();
  for (const p of s.peerings) {
    const k = [p.vnet, p.remote].sort().join('|'); if (done.has(k) || !boxes[p.vnet] || !boxes[p.remote]) continue; done.add(k);
    const a = boxes[p.vnet], b = boxes[p.remote], st = Sim.peerState(s, p);
    const both = s.peerings.filter(x => (x.vnet === p.vnet && x.remote === p.remote) || (x.vnet === p.remote && x.remote === p.vnet));
    const tags = [];
    if (both.some(x => x.allowGwTransit)) tags.push('GW 転送');
    if (both.some(x => x.allowForwarded)) tags.push('転送許可');
    const cls = st === 'Connected' ? 'peer ok' : 'peer half';
    let d, lx, ly;
    if (a.y === b.y) {
      const [l, r] = a.x < b.x ? [a, b] : [b, a];
      if (r.x - (l.x + l.w) <= GX + 1) { const yy = l.y + HEAD / 2; d = `M${l.x + l.w} ${yy}H${r.x}`; lx = (l.x + l.w + r.x) / 2; ly = yy; }
      else { const yy = l.y - 18; d = `M${l.x + l.w / 2} ${l.y}V${yy}H${r.x + r.w / 2}V${r.y}`; lx = (l.x + r.x + r.w) / 2; ly = yy; }
    } else {
      const [t, bt] = a.y < b.y ? [a, b] : [b, a];
      const x1 = t.x + t.w / 2, x2 = bt.x + bt.w / 2, y1 = t.y + t.h, y2 = bt.y, my = y1 + (y2 - y1) / 2;
      d = `M${x1} ${y1}V${my}H${x2}V${y2}`; lx = (x1 + x2) / 2; ly = my;
    }
    parts.push(`<path class="${cls}" d="${d}"/>`);
    parts.push(`<text class="plbl" x="${lx}" y="${ly - 7}" text-anchor="middle">${esc(st)}</text>`);
    if (tags.length) parts.push(`<text class="plbl sm" x="${lx}" y="${ly + 15}" text-anchor="middle">${esc(tags.join(' · '))}</text>`);
  }
  // VPN 接続線
  if (lng) for (const c of Object.values(s.conns)) {
    const g = s.gws[c.gw]; if (!g || !boxes[g.vnet]) continue; const b = boxes[g.vnet], o = pos.onprem;
    parts.push(`<path class="vpn" d="M${b.x + b.w} ${b.y + b.h - 30}H${(b.x + b.w + o.x) / 2}V${o.y + o.h / 2}H${o.x}"/>`);
    parts.push(`<text class="plbl sm" x="${(b.x + b.w + o.x) / 2 + 6}" y="${o.y + o.h / 2 - 8}">IPsec</text>`);
  }

  // カード
  for (const c of cards) {
    const v = c.v;
    parts.push(`<g class="vnet"><rect class="card" x="${c.x}" y="${c.y}" width="${W}" height="${c.h}" rx="10"/>`);
    parts.push(`<path class="cardhead" d="M${c.x} ${c.y + 10}a10 10 0 0 1 10 -10h${W - 20}a10 10 0 0 1 10 10v${HEAD - 10}h-${W}z"/>`);
    parts.push(`<text class="vname" x="${c.x + 14}" y="${c.y + 21}">${esc(v.name)}</text>`);
    parts.push(`<text class="vpfx" x="${c.x + 14}" y="${c.y + 38}">${esc(v.prefixes.join(', '))} · ${esc(v.location)}</text>`);
    let yy = c.y + HEAD + 8;
    if (!c.subs.length) parts.push(`<text class="empty" x="${c.x + 14}" y="${yy + 16}">サブネットなし</text>`);
    for (const x of c.subs) {
      const special = /^(GatewaySubnet|AzureFirewallSubnet|AzureBastionSubnet|AzureFirewallManagementSubnet|RouteServerSubnet)$/.test(x.sn.name);
      parts.push(`<rect class="sub${special ? ' special' : ''}" x="${c.x + 8}" y="${yy}" width="${W - 16}" height="${x.h}" rx="6"/>`);
      parts.push(`<text class="sname" x="${c.x + 18}" y="${yy + 18}">${esc(x.sn.name)}</text><text class="spfx" x="${c.x + W - 18}" y="${yy + 18}" text-anchor="end">${esc(x.sn.prefix)}</text>`);
      let by = yy + 28;
      if (x.b.length) {
        let bx = c.x + 18;
        for (const [k, t] of x.b) { const tw = Math.min(t.length * 6.4 + 12, W - 40); parts.push(`<rect class="badge ${k}" x="${bx}" y="${by - 2}" width="${tw}" height="16" rx="8"/><text class="btxt" x="${bx + 6}" y="${by + 10}">${esc(t)}</text>`); bx += tw + 4; }
        by += 20;
      }
      x.ch.forEach((ch, i) => {
        const cx = c.x + 16 + (i % 2) * (CW + 6), cy = by + Math.floor(i / 2) * (CH + 6);
        pos[ch.id] = { x: cx, y: cy, w: CW, h: CH };
        const icon = { vm: 'VM', fw: 'FW', gw: 'GW', bas: 'BA', agw: 'AG', lb: 'LB' }[ch.k];
        parts.push(`<g class="chip ${ch.k}"><rect x="${cx}" y="${cy}" width="${CW}" height="${CH}" rx="5"/><rect class="ico" x="${cx + 4}" y="${cy + 4}" width="22" height="${CH - 8}" rx="3"/><text class="itxt" x="${cx + 15}" y="${cy + 17}" text-anchor="middle">${icon}</text>` +
          `<text class="ctxt" x="${cx + 31}" y="${cy + 12}">${esc(ch.t.length > 15 ? ch.t.slice(0, 14) + '…' : ch.t)}</text><text class="cip" x="${cx + 31}" y="${cy + 22}">${esc(ch.ip || '')}${ch.pip ? ' +PIP' : ''}${ch.nsg ? ' +NSG' : ''}</text></g>`);
      });
      yy += x.h + 8;
    }
    parts.push('</g>');
  }
  if (pos.internet) { const p = pos.internet; parts.push(`<g class="ext net"><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="29"/><text x="${p.x + p.w / 2}" y="${p.y + 34}" text-anchor="middle">インターネット</text></g>`); }
  for (const l of pubLbs) {
    const p = pos[l.name], members = Object.values(l.pools).flat().map(nic => Object.values(s.vms).find(v => v.nic === nic)).filter(v => v && pos[v.name]);
    members.forEach(v => { const c = pos[v.name]; parts.push(`<path class="lbline" d="M${p.x} ${p.y + p.h / 2}L${c.x + c.w} ${c.y + c.h / 2}"/>`); });
    parts.push(`<g class="ext lbx"><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="8"/><text x="${p.x + 12}" y="${p.y + 22}">LB ${esc(l.name.length > 13 ? l.name.slice(0, 12) + '…' : l.name)}</text><text class="sm" x="${p.x + 12}" y="${p.y + 40}">${esc(s.pips[l.pip] ? s.pips[l.pip].ip : '')}</text><text class="sm" x="${p.x + 12}" y="${p.y + 56}">プール ${members.length} 台 · 規則 ${l.rules.length}</text></g>`);
  }
  if (pos.onprem) { const p = pos.onprem; parts.push(`<g class="ext onp"><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="8"/><text x="${p.x + 12}" y="${p.y + 24}">オンプレミス</text><text class="sm" x="${p.x + 12}" y="${p.y + 44}">${esc(lng.prefixes.join(', '))}</text><text class="sm" x="${p.x + 12}" y="${p.y + 62}">VPN 装置 ${esc(lng.gwIp)}</text></g>`); }

  // 直近のテスト経路
  if (s.last && s.last.path.length) {
    const nodes = s.last.path.map(id => pos[id]).filter(Boolean);
    const pts = nodes.map((p, i) => [!s.last.ok && i === nodes.length - 1 && nodes.length > 1 ? p.x + p.w - 12 : p.x + p.w / 2, p.y + p.h / 2]);
    if (pts.length) {
      const cls = s.last.ok ? 'trace ok' : 'trace ng';
      if (pts.length > 1) parts.push(`<polyline class="${cls}" points="${pts.map(p => p.join(',')).join(' ')}" marker-end="url(#${s.last.ok ? 'arr-ok' : 'arr-ng'})"/>`);
      const [lx, ly] = pts[pts.length - 1];
      if (!s.last.ok) parts.push(`<g class="xmark"><circle cx="${lx + (pts.length > 1 ? 0 : CW / 2 + 12)}" cy="${ly}" r="11"/><path d="M${lx - 5 + (pts.length > 1 ? 0 : CW / 2 + 12)} ${ly - 5}l10 10m0 -10l-10 10"/></g>`);
      else parts.push(`<circle class="okdot" cx="${lx}" cy="${ly}" r="6"/>`);
    }
  }
  const defs = `<defs><marker id="arr-ok" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="mk ok" d="M0 0L10 5L0 10z"/></marker><marker id="arr-ng" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="mk ng" d="M0 0L10 5L0 10z"/></marker></defs>`;
  return { svg: `<svg viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" role="img" aria-label="ネットワーク トポロジ">${defs}${parts.join('')}</svg>`, w: totalW, h: totalH };
}
root.Topo = { render, esc };
})(typeof window !== 'undefined' ? window : globalThis);
