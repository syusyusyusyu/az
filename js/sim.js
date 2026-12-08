/* Azure ネットワーク シミュレーター (az CLI のサブセット)
 * 状態はすべてプレーンな JSON。exec() は状態のコピーに対してコマンドを実行し、
 * 成功したときだけ新しい状態を返す (ARM のデプロイが失敗したら何も変わらないのと同じ)。 */
(function (root) {
'use strict';

/* ---------- IPv4 ---------- */
const N = {
  ip(s) { const p = String(s).split('.'); if (p.length !== 4) return null; let n = 0;
    for (const x of p) { if (!/^\d{1,3}$/.test(x) || +x > 255) return null; n = n * 256 + +x; } return n; },
  str(n) { return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'); },
  cidr(c) { const m = /^([\d.]+)\/(\d{1,2})$/.exec(String(c).trim()); if (!m) return null;
    const len = +m[2], ip = N.ip(m[1]); if (ip === null || len > 32) return null;
    const size = 2 ** (32 - len), net = ip - (ip % size);
    return { net, len, size, str: N.str(net) + '/' + len, aligned: net === ip }; },
  has(c, n) { return n >= c.net && n < c.net + c.size; },
  contains(o, i) { return i.net >= o.net && i.net + i.size <= o.net + o.size; },
  overlap(a, b) { return a.net < b.net + b.size && b.net < a.net + a.size; },
};
const PRIV = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'];
const isPrivate = ip => PRIV.some(p => N.has(N.cidr(p), N.ip(ip)));
const SUBS = '/subscriptions/00000000-0000-0000-0000-000000000000';
const rid = (rg, type, name) => `${SUBS}/resourceGroups/${rg}/providers/${type}/${name}`;
const lastSeg = v => String(v).split('/').filter(Boolean).pop();

class AzError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (c, m) => { throw new AzError(c, m); };

function fresh() {
  return { rgs: {}, vnets: {}, nsgs: {}, rts: {}, peerings: [], pips: {}, vms: {}, nats: {}, bastions: {},
    fws: {}, gws: {}, lngs: {}, conns: {}, zones: {}, events: [], tests: [], history: [], seq: 0, last: null };
}

/* ---------- 引数 ---------- */
const SHORT = { g: 'resource-group', n: 'name', l: 'location', o: 'output', f: 'firewall-name', z: 'zone-name', a: 'ipv4-address', h: 'help' };
function tokenize(line) {
  const out = []; let cur = '', q = null, has = false;
  for (const c of line) {
    if (q) { if (c === q) q = null; else cur += c; continue; }
    if (c === '"' || c === "'") { q = c; has = true; continue; }
    if (/\s/.test(c)) { if (cur || has) out.push(cur); cur = ''; has = false; continue; }
    cur += c;
  }
  if (q) fail('ParseError', '引用符が閉じられていません');
  if (cur || has) out.push(cur);
  return out;
}
function parse(tokens) {
  const words = [], opts = {}; let key = null;
  for (const t of tokens) {
    if (/^--?[a-zA-Z]/.test(t)) {
      let k = t.startsWith('--') ? t.slice(2) : (SHORT[t.slice(1)] || t.slice(1)); let v;
      if (k.includes('=')) { v = k.slice(k.indexOf('=') + 1); k = k.slice(0, k.indexOf('=')); }
      key = k.toLowerCase(); opts[key] = opts[key] || [];
      if (v !== undefined) opts[key].push(v);
      continue;
    }
    if (key === null) words.push(t); else opts[key].push(t);
  }
  return { words, opts };
}
function mkOpts(opts) {
  const has = k => Object.prototype.hasOwnProperty.call(opts, k);
  const o = {
    has,
    str(k, d) { if (!has(k)) return d; if (!opts[k].length) fail('InvalidArgumentValue', `argument --${k}: expected one argument`); return opts[k][0]; },
    req(k) { if (!has(k)) fail('MissingArgument', `the following arguments are required: --${k}`); return o.str(k); },
    pick(...ks) { const k = ks.find(has); return k ? o.str(k) : undefined; },
    reqPick(...ks) { const k = ks.find(has); if (!k) fail('MissingArgument', `the following arguments are required: --${ks[0]}`); return o.str(k); },
    list(...ks) { const k = ks.find(has); if (!k) return null; return opts[k].flatMap(v => v.split(/\s+/)).filter(x => x !== ''); },
    bool(k, d) { if (!has(k)) return d; const v = opts[k][0]; if (v === undefined) return true;
      if (/^(true|1|yes|on)$/i.test(v)) return true; if (/^(false|0|no|off)$/i.test(v)) return false;
      fail('InvalidArgumentValue', `--${k} には true / false を指定してください`); },
  };
  return o;
}
const okName = n => { if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(n)) fail('InvalidResourceName', `Resource name ${n} is invalid. 英数字・ピリオド・アンダースコア・ハイフンを使用してください。`); return n; };

/* ---------- 共通ヘルパー ---------- */
const rgOf = (s, o) => { const g = o.req('resource-group'); if (!s.rgs[g]) fail('ResourceGroupNotFound', `Resource group '${g}' could not be found.`); return g; };
const rgOpt = (s, o) => { const g = o.str('resource-group'); if (g && !s.rgs[g]) fail('ResourceGroupNotFound', `Resource group '${g}' could not be found.`); return g; };
const notExists = (coll, n, type) => { if (coll[n]) fail('ResourceAlreadyExists', `${type} '${n}' は既に存在します。設定を変えるには update コマンドを使います。`); };
const need = (coll, n, type) => { const r = coll[lastSeg(n)]; if (!r) fail('ResourceNotFound', `The Resource '${type}/${n}' was not found.`); return r; };
const vnetOf = (s, n) => need(s.vnets, n, 'Microsoft.Network/virtualNetworks');
const subnetOf = (s, v, n) => { const sn = v.subnets[n]; if (!sn) fail('NotFound', `Subnet '${n}' not found in virtual network '${v.name}'.`); return sn; };
const gwIn = (s, vnet) => Object.values(s.gws).find(g => g.vnet === vnet && g.type === 'Vpn') || Object.values(s.gws).find(g => g.vnet === vnet);
const rev = (s, p) => s.peerings.find(x => x.vnet === p.remote && x.remote === p.vnet);
const peerState = (s, p) => !s.vnets[p.remote] ? 'Disconnected' : rev(s, p) ? 'Connected' : 'Initiated';
const newPip = s => { s.seq++; return `20.89.${(s.seq * 37) % 240 + 10}.${(s.seq * 53) % 240 + 10}`; };

const SPECIAL = {
  GatewaySubnet: { max: 29, rec: 27, label: 'VPN / ExpressRoute ゲートウェイ' },
  AzureFirewallSubnet: { max: 26, label: 'Azure Firewall' },
  AzureFirewallManagementSubnet: { max: 26, label: 'Azure Firewall 管理' },
  AzureBastionSubnet: { max: 26, label: 'Azure Bastion' },
  RouteServerSubnet: { max: 26, label: 'Azure Route Server' },
};

function usedIps(s, vnet, subnet) {
  const ips = [];
  for (const v of Object.values(s.vms)) if (v.vnet === vnet && v.subnet === subnet) ips.push(v.ip);
  for (const r of [...Object.values(s.fws), ...Object.values(s.gws), ...Object.values(s.bastions)]) if (r.vnet === vnet && r.subnet === subnet && r.ip) ips.push(r.ip);
  return new Set(ips);
}
function allocIp(s, vnet, sn, want) {
  const c = N.cidr(sn.prefix), used = usedIps(s, vnet, sn.name);
  if (want) {
    const n = N.ip(want);
    if (n === null || !N.has(c, n)) fail('PrivateIPAddressNotInSubnet', `IP ${want} はサブネット ${sn.name} (${sn.prefix}) の範囲外です。`);
    const off = n - c.net;
    if (off < 4 || off === c.size - 1) fail('PrivateIPAddressInReservedRange', `${want} は Azure の予約済みアドレスです (各サブネットの先頭4つと最後の1つは使用不可)。`);
    if (used.has(want)) fail('PrivateIPAddressInUse', `${want} は既に使用されています。`);
    return want;
  }
  for (let off = 4; off < c.size - 1; off++) { const ip = N.str(c.net + off); if (!used.has(ip)) return ip; }
  fail('SubnetIsFull', `サブネット ${sn.name} に空きアドレスがありません。`);
}
function checkPrefixes(list) {
  const cs = list.map(p => { const c = N.cidr(p);
    if (!c) fail('InvalidAddressPrefixFormat', `Address prefix ${p} の形式が正しくありません (例: 10.0.0.0/16)。`);
    if (!c.aligned) fail('InvalidAddressPrefix', `${p} はネットワークアドレスではありません。${c.str} を指定してください。`);
    return c; });
  for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++)
    if (N.overlap(cs[i], cs[j])) fail('NetcfgOverlappingAddressSpace', `アドレス空間 ${cs[i].str} と ${cs[j].str} が重複しています。`);
  return cs;
}
function checkSubnet(v, name, prefix, except) {
  const c = N.cidr(prefix);
  if (!c) fail('InvalidAddressPrefixFormat', `Address prefix ${prefix} の形式が正しくありません。`);
  if (!c.aligned) fail('InvalidAddressPrefix', `${prefix} はネットワークアドレスではありません。${c.str} を指定してください。`);
  if (c.len > 29) fail('InvalidSubnetSize', `サブネット ${prefix} は小さすぎます。Azure の IPv4 サブネットは /29 以上が必要です (5 アドレスが予約されるため)。`);
  if (!v.prefixes.some(p => N.contains(N.cidr(p), c))) fail('NetcfgSubnetRangeOutsideVnet', `Subnet '${name}' is not valid because its IP address range is outside the IP address range of virtual network '${v.name}' (${v.prefixes.join(', ')}).`);
  for (const sn of Object.values(v.subnets)) if (sn.name !== except && N.overlap(N.cidr(sn.prefix), c))
    fail('NetcfgSubnetRangesOverlap', `Subnet '${name}' (${c.str}) overlaps with subnet '${sn.name}' (${sn.prefix}).`);
  const sp = SPECIAL[name];
  if (sp && c.len > sp.max) fail('InvalidSubnetSize', `${name} (${sp.label}) には /${sp.max} 以上のサイズが必要です。指定: /${c.len}`);
  return c;
}

/* ---------- ルーティング ---------- */
function gatewayVnetFor(s, vnet) {
  if (gwIn(s, vnet)) return vnet;
  for (const p of s.peerings.filter(p => p.vnet === vnet && p.useRemoteGw)) {
    const r = rev(s, p); if (r && r.allowGwTransit && gwIn(s, p.remote)) return p.remote;
  }
  return null;
}
function effRoutes(s, vnet, subnet) {
  const v = s.vnets[vnet], sn = v && v.subnets[subnet], rt = sn && sn.rt ? s.rts[sn.rt] : null, R = [];
  v.prefixes.forEach(p => R.push({ source: 'Default', prefix: p, type: 'VnetLocal', ip: '' }));
  for (const p of s.peerings.filter(p => p.vnet === vnet)) {
    const r = rev(s, p);
    if (r && s.vnets[p.remote] && p.allowVnetAccess && r.allowVnetAccess) s.vnets[p.remote].prefixes.forEach(x => R.push({ source: 'Default', prefix: x, type: 'VNetPeering', ip: '' }));
  }
  const gv = gatewayVnetFor(s, vnet);
  if (gv && !(rt && rt.disableBgp)) {
    const gw = gwIn(s, gv);
    for (const c of Object.values(s.conns).filter(c => c.gw === gw.name)) {
      const l = s.lngs[c.lng]; if (l) l.prefixes.forEach(x => R.push({ source: 'VirtualNetworkGateway', prefix: x, type: 'VirtualNetworkGateway', ip: gw.ip }));
    }
  }
  R.push({ source: 'Default', prefix: '0.0.0.0/0', type: 'Internet', ip: '' });
  PRIV.forEach(p => R.push({ source: 'Default', prefix: p, type: 'None', ip: '' }));
  if (rt) rt.routes.forEach(r => R.push({ source: 'User', prefix: r.prefix, type: r.type, ip: r.ip || '', name: r.name }));
  const rank = { User: 3, VirtualNetworkGateway: 2, Default: 1 }, best = {};
  R.forEach(r => { const k = N.cidr(r.prefix).str; if (!best[k] || rank[r.source] > rank[best[k].source]) best[k] = r; });
  R.forEach(r => { r.state = best[N.cidr(r.prefix).str] === r ? 'Active' : 'Invalid'; });
  return R;
}
function lookup(routes, ip) {
  const n = N.ip(ip); let best = null;
  for (const r of routes) { if (r.state !== 'Active') continue; const c = N.cidr(r.prefix);
    if (N.has(c, n) && (!best || c.len > best.len)) best = Object.assign({ len: c.len }, r); }
  return best;
}
const vnetTag = (s, vnet, subnet) => effRoutes(s, vnet, subnet)
  .filter(r => r.state === 'Active' && (['VnetLocal', 'VNetPeering', 'VirtualNetworkGateway'].includes(r.type) || r.source === 'User'))
  .map(r => N.cidr(r.prefix));

/* ---------- NSG ---------- */
const TAGS = ['VirtualNetwork', 'Internet', 'AzureLoadBalancer', 'AzureCloud', 'Storage', 'Sql', 'AzureMonitor', 'GatewayManager', 'AzureBastion', 'AzureFrontDoor.Backend'];
const D = (name, priority, direction, access, src, dst) => ({ name, priority, direction, access, protocol: '*', src: [src], srcPorts: ['*'], dst: [dst], ports: ['*'], def: true });
const DEFAULTS = [
  D('AllowVnetInBound', 65000, 'Inbound', 'Allow', 'VirtualNetwork', 'VirtualNetwork'),
  D('AllowAzureLoadBalancerInBound', 65001, 'Inbound', 'Allow', 'AzureLoadBalancer', '*'),
  D('DenyAllInBound', 65500, 'Inbound', 'Deny', '*', '*'),
  D('AllowVnetOutBound', 65000, 'Outbound', 'Allow', 'VirtualNetwork', 'VirtualNetwork'),
  D('AllowInternetOutBound', 65001, 'Outbound', 'Allow', '*', 'Internet'),
  D('DenyAllOutBound', 65500, 'Outbound', 'Deny', '*', '*'),
];
function normPrefix(p) {
  if (p === '*' || /^any$/i.test(p)) return '*';
  const t = TAGS.find(x => x.toLowerCase() === p.toLowerCase()); if (t) return t;
  if (N.ip(p) !== null) return p;
  const c = N.cidr(p); if (c) return p;
  fail('SecurityRuleInvalidAddressPrefix', `Security rule has invalid Address prefix. Value provided: ${p}`);
}
function normPorts(list) {
  return list.map(p => { if (p === '*' || /^\d{1,5}$/.test(p) && +p <= 65535) return p;
    const m = /^(\d{1,5})-(\d{1,5})$/.exec(p); if (m && +m[1] <= +m[2] && +m[2] <= 65535) return p;
    fail('SecurityRuleInvalidPortRange', `Security rule has invalid Port range. Value provided: ${p}`); });
}
const portHit = (ports, port) => ports.some(p => { if (p === '*' || +p === port) return true; const m = /^(\d+)-(\d+)$/.exec(p); return m && port >= +m[1] && port <= +m[2]; });
function addrHit(list, ip, tag) {
  const n = N.ip(ip);
  return list.some(p => {
    if (p === '*') return true;
    if (p === 'VirtualNetwork') return tag.some(c => N.has(c, n));
    if (p === 'Internet') return !isPrivate(ip) && !tag.some(c => N.has(c, n));
    if (p === 'AzureLoadBalancer') return ip === '168.63.129.16';
    if (TAGS.includes(p)) return false;
    const c = N.cidr(p.includes('/') ? p : p + '/32'); return c && N.has(c, n);
  });
}
function evalNsg(nsg, dir, pkt, tag) {
  const rules = [...nsg.rules.filter(r => r.direction === dir), ...DEFAULTS.filter(r => r.direction === dir)].sort((a, b) => a.priority - b.priority);
  for (const r of rules) {
    if (r.protocol !== '*' && r.protocol !== pkt.proto) continue;
    if (addrHit(r.src, pkt.src, tag) && addrHit(r.dst, pkt.dst, tag) && portHit(r.ports, pkt.port)) return r;
  }
}
const ruleTxt = r => `${r.name} (優先度 ${r.priority}, ${r.access})`;

/* ---------- Azure Firewall ---------- */
function evalFw(fw, pkt) {
  const cols = {}; fw.rules.forEach(r => (cols[r.collection] = cols[r.collection] || []).push(r));
  const ordered = Object.values(cols).sort((a, b) => a[0].priority - b[0].priority);
  for (const col of ordered) for (const r of col) {
    const pr = r.protocols.map(x => x.toUpperCase());
    if (!pr.includes('ANY') && !pr.includes(pkt.proto.toUpperCase())) continue;
    if (addrHit(r.src, pkt.src, []) && addrHit(r.dst, pkt.dst, []) && portHit(r.ports, pkt.port)) return r;
  }
  return null;
}

/* ---------- DNS ---------- */
function zoneRecords(s, z) {
  const out = Object.entries(z.records).map(([name, ips]) => ({ name, ips, auto: false }));
  const reg = Object.values(z.links).filter(l => l.reg).map(l => l.vnet);
  for (const v of Object.values(s.vms)) if (reg.includes(v.vnet) && !out.some(r => r.name === v.name.toLowerCase())) out.push({ name: v.name.toLowerCase(), ips: [v.ip], auto: true });
  return out;
}
function resolve(s, vm, name) {
  const q = name.toLowerCase().replace(/\.$/, '');
  if (!q.includes('.')) {
    const t = Object.values(s.vms).find(v => v.name.toLowerCase() === q && v.vnet === vm.vnet);
    if (t) return { ip: t.ip, how: `Azure 提供の DNS (168.63.129.16) が同じ VNet 内のホスト名 ${q} を ${t.ip} に解決` };
    const other = Object.values(s.vms).find(v => v.name.toLowerCase() === q);
    return { ip: null, how: other ? `Azure 提供の名前解決は同じ VNet 内だけで有効です。${q} は ${other.vnet} にあるため解決できません (NXDOMAIN)。プライベート DNS ゾーンを使いましょう` : `${q} を解決できません (NXDOMAIN)` };
  }
  const zones = Object.values(s.zones).filter(z => q === z.name || q.endsWith('.' + z.name)).sort((a, b) => b.name.length - a.name.length);
  for (const z of zones) {
    if (!Object.values(z.links).some(l => l.vnet === vm.vnet)) continue;
    const host = q === z.name ? '@' : q.slice(0, -(z.name.length + 1));
    const r = zoneRecords(s, z).find(x => x.name === host);
    if (r) return { ip: r.ips[0], how: `プライベート DNS ゾーン ${z.name} (${vm.vnet} にリンク済み) が ${q} を ${r.ips[0]} に解決 (${r.auto ? '自動登録' : '手動の A レコード'})` };
    return { ip: null, how: `ゾーン ${z.name} に ${host} のレコードがありません (NXDOMAIN)` };
  }
  if (zones.length) return { ip: null, how: `プライベート DNS ゾーン ${zones[0].name} が ${vm.vnet} にリンクされていないため解決できません (NXDOMAIN)。仮想ネットワーク リンクを作成してください` };
  if (/\.(internal|local|lan|corp)$/.test(q)) return { ip: null, how: `${q} を解決できません (NXDOMAIN)` };
  let h = 7; for (const c of q) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const ip = `13.107.${(h >>> 8) % 240 + 4}.${h % 240 + 4}`;
  return { ip, how: `パブリック DNS が ${q} を ${ip} に解決` };
}

/* ---------- 接続テスト (Network Watcher 風) ---------- */
function owner(s, ip) {
  const v = Object.values(s.vms).find(x => x.ip === ip); if (v) return { kind: 'vm', name: v.name, vnet: v.vnet, subnet: v.subnet, vm: v };
  const f = Object.values(s.fws).find(x => x.ip === ip); if (f) return { kind: 'fw', name: f.name, vnet: f.vnet, subnet: f.subnet };
  return null;
}
function nsgCheck(s, st, target, dir, pkt) {
  const v = target.vm, sn = s.vnets[v.vnet].subnets[v.subnet], tag = vnetTag(s, v.vnet, v.subnet);
  const order = dir === 'Inbound' ? [['サブネット', sn.nsg], ['NIC', v.nicNsg]] : [['NIC', v.nicNsg], ['サブネット', sn.nsg]];
  for (const [where, name] of order) {
    if (!name) continue; const nsg = s.nsgs[name]; if (!nsg) continue;
    const r = evalNsg(nsg, dir, pkt, tag);
    const label = `${dir === 'Inbound' ? '受信' : '送信'} NSG ${nsg.name} (${where}: ${v.name})`;
    if (r.access === 'Deny') return { ok: false, msg: `${label} → ${ruleTxt(r)} で拒否` };
    st.push(['out', `· ${label} → ${ruleTxt(r)} で許可`]);
  }
  if (!sn.nsg && !v.nicNsg) st.push(['out', `· ${v.name} には NSG が関連付けられていません (すべて許可)`]);
  return { ok: true };
}
function testConn(s, srcName, dest, port, proto) {
  const vm = s.vms[lastSeg(srcName)]; if (!vm) fail('ResourceNotFound', `仮想マシン '${srcName}' が見つかりません。`);
  const st = [], path = [vm.name]; let dstIp = dest, dstVm = null;
  const end = (ok, code, msg) => { st.push([ok ? 'ok' : 'err', (ok ? '✓ ' : '✗ ') + msg]); return { ok, code, steps: st, path, dstIp, dstVm }; };
  if (N.ip(dest) === null) {
    const r = resolve(s, vm, dest);
    if (!r.ip) return end(false, 'DNS', `名前解決: ${r.how}`);
    st.push(['out', `· 名前解決: ${r.how}`]); dstIp = r.ip;
  }
  const pkt = { src: vm.ip, dst: dstIp, port, proto };
  st.push(['info', `${vm.name} (${vm.ip}) → ${dstIp}:${port}/${proto.toUpperCase()}`]);
  const out = nsgCheck(s, st, { vm }, 'Outbound', pkt);
  if (!out.ok) return end(false, 'NSG_OUT', out.msg);

  let pos = { vnet: vm.vnet, subnet: vm.subnet }, viaFw = null;
  for (let ttl = 0; ttl < 4; ttl++) {
    const routes = effRoutes(s, pos.vnet, pos.subnet), r = lookup(routes, dstIp);
    const where = `${pos.vnet}/${pos.subnet}`;
    if (!r || r.type === 'None') {
      const hint = Object.values(s.vnets).some(v => v.prefixes.some(p => N.has(N.cidr(p), N.ip(dstIp))))
        ? '宛先 VNet と直接ピアリングされていません (VNet ピアリングは推移しません)。' : '';
      return end(false, 'NO_ROUTE', `ルート [${where}]: ${dstIp} の次ホップは None (${r ? r.prefix : 'ルートなし'})。パケットは破棄されます。${hint}`);
    }
    st.push(['out', `· ルート [${where}]: ${dstIp} → ${r.prefix} 次ホップ ${r.type}${r.ip ? ' ' + r.ip : ''} (${r.source === 'User' ? 'UDR ' + r.name : r.source})`]);

    if (r.type === 'VnetLocal' || r.type === 'VNetPeering') {
      const t = owner(s, dstIp);
      if (!t) return end(false, 'NO_HOST', `${dstIp} を持つリソースがありません。`);
      if (r.type === 'VNetPeering' && vm.vnet !== pos.vnet) {
        const rp = s.peerings.find(p => p.vnet === t.vnet && p.remote === pos.vnet);
        if (!rp || !rp.allowForwarded) return end(false, 'FORWARDED', `${t.vnet} 側のピアリング ${rp ? rp.name : ''} で「転送されたトラフィックを許可 (allowForwardedTraffic)」が無効です。${pos.vnet} から転送されたパケットは破棄されます。`);
        st.push(['out', `· ピアリング ${rp.name}: 転送されたトラフィックを許可 = true`]);
      }
      if (t.kind === 'fw') { path.push(t.name); return end(true, 'OK', `${t.name} に到達しました。`); }
      dstVm = t.name;
      const inn = nsgCheck(s, st, t, 'Inbound', pkt);
      path.push(t.name);
      if (!inn.ok) return end(false, 'NSG_IN', inn.msg);
      // 戻りの経路 (ステートフル機器を経由した場合は対称である必要がある)
      const back = lookup(effRoutes(s, t.vnet, t.subnet), vm.ip);
      if (!back || back.type === 'None') return end(false, 'RETURN', `戻りの経路: ${t.name} から ${vm.ip} へのルートがありません (次ホップ None)。`);
      if (viaFw && !(back.type === 'VirtualAppliance' && back.ip === viaFw.ip))
        return end(false, 'ASYM', `非対称ルーティング: 戻りのトラフィックが ${viaFw.name} を経由しません (${back.prefix} → ${back.type})。ステートフルなファイアウォールで破棄されます。${t.subnet} 側にも UDR が必要です。`);
      if (!viaFw && back.type === 'VirtualAppliance') return end(false, 'ASYM', `非対称ルーティング: 戻りだけが ${back.ip} を経由します。往路と復路をそろえてください。`);
      if (viaFw && vm.vnet !== viaFw.vnet) {
        const bp = s.peerings.find(p => p.vnet === vm.vnet && p.remote === viaFw.vnet);
        if (!bp || !bp.allowForwarded) return end(false, 'FORWARDED', `戻りの経路: ${vm.vnet} 側のピアリング ${bp ? bp.name : ''} で「転送されたトラフィックを許可」が無効です。`);
      }
      return end(true, 'OK', `到達可能 (Reachable) — ${t.name} (${dstIp}) の ${port}/${proto.toUpperCase()} に接続できました。`);
    }

    if (r.type === 'VirtualAppliance') {
      const fw = Object.values(s.fws).find(f => f.ip === r.ip);
      if (!fw) return end(false, 'NO_NVA', `次ホップ ${r.ip} に仮想アプライアンスがありません (Azure Firewall のプライベート IP か、IP 転送を有効にした NVA を指定します)。`);
      if (viaFw) return end(false, 'LOOP', 'ルーティング ループが発生しました。');
      const r2 = lookup(routes, fw.ip);
      if (!r2 || !['VnetLocal', 'VNetPeering'].includes(r2.type)) return end(false, 'NO_ROUTE', `ファイアウォール ${fw.ip} へ到達する経路がありません (ハブとのピアリングを確認)。`);
      path.push(fw.name);
      const m = evalFw(fw, pkt);
      if (!m) return end(false, 'FW_DENY', `Azure Firewall ${fw.name}: 一致するルールがないため既定で拒否されました。`);
      if (m.action !== 'Allow') return end(false, 'FW_DENY', `Azure Firewall ${fw.name}: ルール ${m.collection}/${m.name} (${m.action}) で拒否されました。`);
      st.push(['out', `· Azure Firewall ${fw.name}: ネットワーク ルール ${m.collection}/${m.name} で許可`]);
      viaFw = fw; pos = { vnet: fw.vnet, subnet: fw.subnet };
      continue;
    }

    if (r.type === 'Internet') {
      if (isPrivate(dstIp)) return end(false, 'NO_ROUTE', `${dstIp} はプライベート IP のため、インターネットには送出されず破棄されます。`);
      let snat;
      if (viaFw) snat = `Azure Firewall ${viaFw.name} のパブリック IP ${s.pips[viaFw.pip].ip}`;
      else {
        const sn = s.vnets[vm.vnet].subnets[vm.subnet];
        if (sn.nat && s.nats[sn.nat]) { const n = s.nats[sn.nat]; snat = `NAT Gateway ${n.name} のパブリック IP ${n.pips.map(p => s.pips[p].ip).join(', ')}`; }
        else if (vm.pip) snat = `VM のパブリック IP ${s.pips[vm.pip].ip}`;
      }
      if (!snat) return end(false, 'NO_OUTBOUND', `送信接続の手段がありません。このサブネットはプライベート サブネット (既定の送信アクセスなし) です。NAT Gateway・パブリック IP・Azure Firewall などの明示的な送信方法を構成してください。`);
      path.push('internet');
      st.push(['out', `· SNAT: ${snat}`]);
      return end(true, 'OK', `到達可能 (Reachable) — インターネット上の ${dstIp}:${port} に接続できました。`);
    }

    if (r.type === 'VirtualNetworkGateway') {
      const gv = gatewayVnetFor(s, pos.vnet), gw = gv && gwIn(s, gv);
      if (!gw) return end(false, 'NO_GW', '仮想ネットワーク ゲートウェイが見つかりません。');
      const conn = Object.values(s.conns).find(c => c.gw === gw.name && s.lngs[c.lng].prefixes.some(p => N.has(N.cidr(p), N.ip(dstIp))));
      path.push(gw.name);
      if (!conn) return end(false, 'NO_GW', `${gw.name} に ${dstIp} 宛ての接続がありません。`);
      path.push('onprem');
      st.push(['out', `· VPN ゲートウェイ ${gw.name} → 接続 ${conn.name} (IPsec) → ローカル ネットワーク ゲートウェイ ${conn.lng}`]);
      return end(true, 'OK', `到達可能 (Reachable) — オンプレミス ネットワークの ${dstIp}:${port} に到達しました (オンプレミス側の機器はシミュレーション)。`);
    }
    return end(false, 'NO_ROUTE', `次ホップ ${r.type} への転送はこのシミュレーターでは扱っていません。`);
  }
  return end(false, 'LOOP', 'ホップ数の上限に達しました。');
}

/* ---------- 出力 ---------- */
function table(rows, cols) {
  const w = s => [...String(s)].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);
  const data = rows.map(r => cols.map(([, f]) => { const v = f(r); return v === undefined || v === null ? '' : String(v); }));
  const widths = cols.map(([h], i) => Math.max(w(h), ...data.map(d => w(d[i]))));
  const line = a => a.map((x, i) => x + ' '.repeat(widths[i] - w(x))).join('  ').trimEnd();
  return [line(cols.map(c => c[0])), line(widths.map(n => '-'.repeat(n))), ...data.map(line)].join('\n');
}
const asTable = o => (o.str('output', 'json') || '').toLowerCase() === 'table';
const listOut = (o, rows, cols, json) => asTable(o) ? table(rows, cols) : rows.map(json);

/* ---------- コマンド ---------- */
const C = {};
const def = (key, desc, run) => { C[key] = { desc, run }; };

def('group create', 'リソース グループを作成', (s, o) => {
  const n = okName(o.req('name')), l = o.req('location').toLowerCase().replace(/\s/g, '');
  s.rgs[n] = { name: n, location: l };
  return { out: { id: `${SUBS}/resourceGroups/${n}`, location: l, name: n, properties: { provisioningState: 'Succeeded' } } };
});
def('group list', 'リソース グループの一覧', (s, o) => ({ out: listOut(o, Object.values(s.rgs), [['Name', r => r.name], ['Location', r => r.location], ['Status', () => 'Succeeded']], r => ({ name: r.name, location: r.location })) }));
def('group delete', 'リソース グループと中のリソースをすべて削除', (s, o) => {
  const g = o.req('name'); if (!s.rgs[g]) fail('ResourceGroupNotFound', `Resource group '${g}' could not be found.`);
  for (const k of ['vnets', 'nsgs', 'rts', 'pips', 'vms', 'nats', 'bastions', 'fws', 'gws', 'lngs', 'conns', 'zones'])
    for (const [n, r] of Object.entries(s[k])) if (r.rg === g) delete s[k][n];
  s.peerings = s.peerings.filter(p => p.rg !== g && s.vnets[p.vnet]);
  delete s.rgs[g];
  return { notes: [`${g} を削除しました。実環境では課金を止めるために、ラボの最後にこのコマンドを実行します。`] };
});

/* VNet */
def('network vnet create', '仮想ネットワークを作成', (s, o) => {
  const g = rgOf(s, o), n = okName(o.req('name')); notExists(s.vnets, n, 'Virtual network');
  const pf = checkPrefixes(o.list('address-prefixes', 'address-prefix') || ['10.0.0.0/16']).map(c => c.str);
  const v = { name: n, rg: g, location: (o.str('location') || s.rgs[g].location).toLowerCase(), prefixes: pf, subnets: {} };
  const notes = [];
  if (o.has('subnet-name')) {
    const sn = o.str('subnet-name'), sp = (o.list('subnet-prefixes', 'subnet-prefix') || ['10.0.0.0/24'])[0];
    const c = checkSubnet(v, sn, sp); v.subnets[sn] = { name: sn, prefix: c.str, nsg: null, rt: null, nat: null };
  }
  if (pf.some(p => !PRIV.some(x => N.contains(N.cidr(x), N.cidr(p))))) notes.push('RFC 1918 以外のアドレス空間です。オンプレミスやインターネットのアドレスと重複しないよう注意しましょう。');
  s.vnets[n] = v;
  return { out: { newVNet: { name: n, location: v.location, addressSpace: { addressPrefixes: pf }, subnets: Object.values(v.subnets).map(x => ({ name: x.name, addressPrefix: x.prefix })), provisioningState: 'Succeeded' } }, notes };
});
def('network vnet update', 'アドレス空間などを変更', (s, o) => {
  rgOf(s, o); const v = vnetOf(s, o.req('name'));
  const pl = o.list('address-prefixes', 'address-prefix');
  if (pl) {
    const pf = checkPrefixes(pl);
    for (const sn of Object.values(v.subnets)) if (!pf.some(c => N.contains(c, N.cidr(sn.prefix)))) fail('NetcfgAddressSpaceNotContainingSubnets', `サブネット ${sn.name} (${sn.prefix}) が新しいアドレス空間に含まれません。`);
    for (const p of s.peerings.filter(p => p.vnet === v.name || p.remote === v.name)) {
      const other = s.vnets[p.vnet === v.name ? p.remote : p.vnet]; if (!other) continue;
      for (const a of pf) for (const b of other.prefixes) if (N.overlap(a, N.cidr(b))) fail('VnetAddressSpacesOverlap', `ピアリング先 ${other.name} (${b}) と重複します。`);
    }
    v.prefixes = pf.map(c => c.str);
  }
  const peered = s.peerings.some(p => p.vnet === v.name);
  return { out: { name: v.name, addressSpace: { addressPrefixes: v.prefixes } }, notes: peered ? ['ピアリング済みの VNet のアドレス空間を変更したら、各ピアリングで az network vnet peering sync を実行して同期します。'] : [] };
});
def('network vnet list', '仮想ネットワークの一覧', (s, o) => {
  const g = rgOpt(s, o); const rows = Object.values(s.vnets).filter(v => !g || v.rg === g);
  return { out: listOut(o, rows, [['Name', v => v.name], ['ResourceGroup', v => v.rg], ['Location', v => v.location], ['AddressPrefixes', v => v.prefixes.join(' ')], ['Subnets', v => Object.keys(v.subnets).length]],
    v => ({ name: v.name, resourceGroup: v.rg, location: v.location, addressSpace: { addressPrefixes: v.prefixes } })) };
});
def('network vnet show', '仮想ネットワークの詳細', (s, o) => {
  rgOf(s, o); const v = vnetOf(s, o.req('name'));
  return { out: { name: v.name, location: v.location, addressSpace: { addressPrefixes: v.prefixes },
    subnets: Object.values(v.subnets).map(sn => ({ name: sn.name, addressPrefix: sn.prefix, networkSecurityGroup: sn.nsg, routeTable: sn.rt, natGateway: sn.nat })),
    virtualNetworkPeerings: s.peerings.filter(p => p.vnet === v.name).map(p => ({ name: p.name, peeringState: peerState(s, p) })) } };
});
def('network vnet check-ip-address', 'IP アドレスが使用可能か確認', (s, o) => {
  rgOf(s, o); const v = vnetOf(s, o.req('name')); const ip = o.req('ip-address'); const n = N.ip(ip);
  if (n === null) fail('InvalidArgumentValue', `${ip} は IPv4 アドレスではありません。`);
  const sn = Object.values(v.subnets).find(x => N.has(N.cidr(x.prefix), n));
  if (!sn) return { out: { available: false }, notes: [`${ip} はどのサブネットにも属していません。`] };
  const c = N.cidr(sn.prefix), off = n - c.net, used = usedIps(s, v.name, sn.name);
  const reserved = off < 4 || off === c.size - 1, avail = !reserved && !used.has(ip);
  const free = []; for (let i = 4; i < c.size - 1 && free.length < 5; i++) { const a = N.str(c.net + i); if (!used.has(a)) free.push(a); }
  const why = ['ネットワーク アドレス', '既定のゲートウェイ', 'Azure DNS 用に予約', 'Azure DNS 用に予約'][off] || (off === c.size - 1 ? 'ブロードキャスト アドレス' : '');
  return { out: avail ? { available: true } : { available: false, availableIPAddresses: free },
    notes: reserved ? [`${ip} は ${sn.name} の ${why} として Azure に予約されています。各サブネットでは先頭 4 つと最後の 1 つ、計 5 アドレスが使えません。`] : used.has(ip) ? [`${ip} は使用中です。`] : [] };
});

/* Subnet */
function applyAssoc(s, o, v, sn) {
  if (o.has('network-security-group') || o.has('nsg')) {
    const x = o.pick('network-security-group', 'nsg');
    if (!x) sn.nsg = null;
    else {
      if (sn.name === 'AzureFirewallSubnet') fail('NsgNotAllowed', 'AzureFirewallSubnet には NSG を関連付けできません。');
      if (sn.name === 'GatewaySubnet') fail('NsgNotSupported', 'GatewaySubnet への NSG の関連付けはサポートされていません。');
      sn.nsg = need(s.nsgs, x, 'Microsoft.Network/networkSecurityGroups').name;
    }
  }
  if (o.has('route-table')) {
    const x = o.str('route-table');
    if (!x) sn.rt = null;
    else { if (sn.name === 'AzureBastionSubnet') fail('UdrNotAllowed', 'AzureBastionSubnet にはルート テーブルを関連付けできません。'); sn.rt = need(s.rts, x, 'Microsoft.Network/routeTables').name; }
  }
  if (o.has('nat-gateway')) {
    const x = o.str('nat-gateway');
    if (!x) sn.nat = null;
    else { if (sn.name === 'GatewaySubnet') fail('NatGatewayNotSupported', 'GatewaySubnet では NAT Gateway を使用できません。'); sn.nat = need(s.nats, x, 'Microsoft.Network/natGateways').name; }
  }
}
const snOut = sn => ({ name: sn.name, addressPrefix: sn.prefix, networkSecurityGroup: sn.nsg && { name: sn.nsg }, routeTable: sn.rt && { name: sn.rt }, natGateway: sn.nat && { name: sn.nat }, provisioningState: 'Succeeded' });
def('network vnet subnet create', 'サブネットを作成', (s, o) => {
  rgOf(s, o); const v = vnetOf(s, o.req('vnet-name')); const n = okName(o.req('name'));
  if (v.subnets[n]) fail('ResourceAlreadyExists', `サブネット ${n} は既に存在します。`);
  const c = checkSubnet(v, n, o.reqPick('address-prefixes', 'address-prefix'));
  const sn = { name: n, prefix: c.str, nsg: null, rt: null, nat: null }; applyAssoc(s, o, v, sn);
  v.subnets[n] = sn;
  const notes = [`利用可能な IP: ${c.size - 5} 個 (${c.size} − Azure 予約 5)`];
  if (n === 'GatewaySubnet' && c.len > 27) notes.push('GatewaySubnet は /27 以上が推奨です (将来の ExpressRoute 共存や拡張のため)。');
  if (/^(gatewaysubnet|azurefirewallsubnet|azurebastionsubnet)$/i.test(n) && !SPECIAL[n]) notes.push('特別なサブネットの名前は大文字・小文字も含めて正確に指定する必要があります。');
  return { out: snOut(sn), notes };
});
def('network vnet subnet update', 'サブネットに NSG / ルート テーブル / NAT Gateway を関連付け', (s, o) => {
  rgOf(s, o); const v = vnetOf(s, o.req('vnet-name')); const sn = subnetOf(s, v, o.req('name'));
  const p = o.pick('address-prefixes', 'address-prefix');
  if (p) { if (usedIps(s, v.name, sn.name).size) fail('InUseSubnetCannotBeUpdated', `サブネット ${sn.name} は使用中のためアドレス範囲を変更できません。`); sn.prefix = checkSubnet(v, sn.name, p, sn.name).str; }
  applyAssoc(s, o, v, sn);
  return { out: snOut(sn) };
});
def('network vnet subnet list', 'サブネットの一覧', (s, o) => {
  rgOf(s, o); const v = vnetOf(s, o.req('vnet-name'));
  return { out: listOut(o, Object.values(v.subnets), [['Name', x => x.name], ['AddressPrefix', x => x.prefix], ['NSG', x => x.nsg], ['RouteTable', x => x.rt], ['NatGateway', x => x.nat]], snOut) };
});

/* Peering */
function setPeerFlags(s, o, p, local) {
  const gw = (k, v) => {
    if (k === 'useRemoteGw' && v) {
      if (!gwIn(s, p.remote)) fail('RemoteVnetHasNoGateways', `リモート VNet ${p.remote} に仮想ネットワーク ゲートウェイがないため、useRemoteGateways を有効にできません。`);
      if (gwIn(s, local)) fail('VnetAlreadyHasGateways', `${local} には自身のゲートウェイがあるため、リモート ゲートウェイを使用できません。`);
    }
    p[k] = v;
  };
  const map = { allowvirtualnetworkaccess: 'allowVnetAccess', allowforwardedtraffic: 'allowForwarded', allowgatewaytransit: 'allowGwTransit', useremotegateways: 'useRemoteGw' };
  [['allow-vnet-access', 'allowVnetAccess'], ['allow-forwarded-traffic', 'allowForwarded'], ['allow-gateway-transit', 'allowGwTransit'], ['use-remote-gateways', 'useRemoteGw']]
    .forEach(([k, f]) => { if (o.has(k)) gw(f, o.bool(k)); });
  for (const kv of o.list('set') || []) {
    const [k, v] = kv.split('='); const f = map[(k || '').toLowerCase()];
    if (!f) fail('InvalidArgumentValue', `--set ${kv}: 未対応のプロパティです (allowForwardedTraffic などを指定)。`);
    gw(f, /^true$/i.test(v));
  }
}
const peerOut = (s, p) => ({ name: p.name, peeringState: peerState(s, p), remoteVirtualNetwork: { id: rid(s.vnets[p.remote] ? s.vnets[p.remote].rg : p.rg, 'Microsoft.Network/virtualNetworks', p.remote) },
  allowVirtualNetworkAccess: p.allowVnetAccess, allowForwardedTraffic: p.allowForwarded, allowGatewayTransit: p.allowGwTransit, useRemoteGateways: p.useRemoteGw });
def('network vnet peering create', 'VNet ピアリングを作成 (片方向)', (s, o) => {
  const g = rgOf(s, o), n = okName(o.req('name')), v = vnetOf(s, o.req('vnet-name')), rv = lastSeg(o.req('remote-vnet')), r = vnetOf(s, rv);
  if (r.name === v.name) fail('InvalidArgumentValue', '同じ VNet 同士はピアリングできません。');
  if (s.peerings.some(p => p.vnet === v.name && p.name === n)) fail('ResourceAlreadyExists', `ピアリング ${n} は既に存在します。`);
  if (s.peerings.some(p => p.vnet === v.name && p.remote === r.name)) fail('PeeringAlreadyExists', `${v.name} から ${r.name} へのピアリングは既に存在します。`);
  for (const a of v.prefixes) for (const b of r.prefixes) if (N.overlap(N.cidr(a), N.cidr(b)))
    fail('VnetAddressSpacesOverlap', `Cannot create or update peering because address space of virtual network ${v.name} (${a}) overlaps with ${r.name} (${b}). アドレス空間が重複する VNet はピアリングできません。`);
  for (const p of s.peerings.filter(p => p.vnet === v.name && s.vnets[p.remote])) for (const a of s.vnets[p.remote].prefixes) for (const b of r.prefixes)
    if (N.overlap(N.cidr(a), N.cidr(b))) fail('VnetAddressSpaceOverlapsWithAlreadyPeeredVnet', `${r.name} のアドレス空間 ${b} が、既にピアリング済みの ${p.remote} (${a}) と重複しています。`);
  const p = { name: n, rg: g, vnet: v.name, remote: r.name, allowVnetAccess: true, allowForwarded: false, allowGwTransit: false, useRemoteGw: false };
  setPeerFlags(s, o, p, v.name);
  s.peerings.push(p);
  const st = peerState(s, p);
  return { out: peerOut(s, p), notes: [st === 'Initiated' ? `状態は Initiated です。${r.name} → ${v.name} 側のピアリングも作成すると Connected になります。` : `両方向のピアリングがそろったので Connected になりました。`] };
});
def('network vnet peering update', 'ピアリングの設定を変更 (--set allowForwardedTraffic=true など)', (s, o) => {
  rgOf(s, o); const v = vnetOf(s, o.req('vnet-name')), n = o.req('name');
  const p = s.peerings.find(x => x.vnet === v.name && x.name === n); if (!p) fail('NotFound', `ピアリング ${n} が ${v.name} にありません。`);
  setPeerFlags(s, o, p, v.name);
  return { out: peerOut(s, p) };
});
def('network vnet peering list', 'ピアリングの一覧と状態', (s, o) => {
  rgOf(s, o); const v = vnetOf(s, o.req('vnet-name'));
  return { out: listOut(o, s.peerings.filter(p => p.vnet === v.name), [['Name', p => p.name], ['RemoteVnet', p => p.remote], ['PeeringState', p => peerState(s, p)], ['AllowVnetAccess', p => p.allowVnetAccess], ['AllowForwardedTraffic', p => p.allowForwarded], ['AllowGatewayTransit', p => p.allowGwTransit], ['UseRemoteGateways', p => p.useRemoteGw]], p => peerOut(s, p)) };
});
def('network vnet peering sync', 'アドレス空間変更後にピアリングを同期', (s, o) => { rgOf(s, o); vnetOf(s, o.req('vnet-name')); return { notes: ['ピアリングを同期しました。'] }; });

/* NSG */
def('network nsg create', 'ネットワーク セキュリティ グループを作成', (s, o) => {
  const g = rgOf(s, o), n = okName(o.req('name')); notExists(s.nsgs, n, 'NSG');
  s.nsgs[n] = { name: n, rg: g, rules: [] };
  return { out: { NewNSG: { name: n, defaultSecurityRules: DEFAULTS.map(r => r.name), securityRules: [], provisioningState: 'Succeeded' } }, notes: ['既定の規則 (優先度 65000〜65500) が自動で入ります。カスタム規則は 100〜4096 の優先度で追加します。'] };
});
const capWord = (v, list, k) => { const x = list.find(a => a.toLowerCase() === String(v).toLowerCase()); if (!x) fail('InvalidArgumentValue', `--${k} '${v}' は無効です。使用できる値: ${list.join(', ')}`); return x; };
function ruleFrom(o, base) {
  const r = Object.assign({ direction: 'Inbound', access: 'Allow', protocol: '*', src: ['*'], srcPorts: ['*'], dst: ['*'], ports: ['80'] }, base || {});
  if (o.has('priority')) { const p = +o.str('priority'); if (!Number.isInteger(p) || p < 100 || p > 4096) fail('SecurityRuleInvalidPriority', `優先度は 100〜4096 の整数で指定します。指定値: ${o.str('priority')}`); r.priority = p; }
  if (o.has('direction')) r.direction = capWord(o.str('direction'), ['Inbound', 'Outbound'], 'direction');
  if (o.has('access')) r.access = capWord(o.str('access'), ['Allow', 'Deny'], 'access');
  if (o.has('protocol')) { const p = capWord(o.str('protocol'), ['Tcp', 'Udp', 'Icmp', 'Esp', 'Ah', '*'], 'protocol'); r.protocol = p; }
  const sa = o.list('source-address-prefixes', 'source-address-prefix'); if (sa) r.src = sa.map(normPrefix);
  const da = o.list('destination-address-prefixes', 'destination-address-prefix'); if (da) r.dst = da.map(normPrefix);
  const dp = o.list('destination-port-ranges', 'destination-port-range'); if (dp) r.ports = normPorts(dp);
  const sp = o.list('source-port-ranges', 'source-port-range'); if (sp) r.srcPorts = normPorts(sp);
  return r;
}
const ruleOut = r => ({ name: r.name, priority: r.priority, direction: r.direction, access: r.access, protocol: r.protocol, sourceAddressPrefixes: r.src, sourcePortRanges: r.srcPorts, destinationAddressPrefixes: r.dst, destinationPortRanges: r.ports });
const ruleCols = [['Name', r => r.name], ['Priority', r => r.priority], ['Direction', r => r.direction], ['Access', r => r.access], ['Protocol', r => r.protocol], ['SourceAddress', r => r.src.join(' ')], ['DestAddress', r => r.dst.join(' ')], ['DestPort', r => r.ports.join(' ')]];
def('network nsg rule create', 'NSG にセキュリティ規則を追加', (s, o) => {
  rgOf(s, o); const nsg = need(s.nsgs, o.req('nsg-name'), 'Microsoft.Network/networkSecurityGroups'); const n = okName(o.req('name'));
  if (nsg.rules.some(r => r.name === n)) fail('ResourceAlreadyExists', `規則 ${n} は既に存在します。`);
  o.req('priority');
  const r = ruleFrom(o, { name: n });
  const dup = nsg.rules.find(x => x.priority === r.priority && x.direction === r.direction);
  if (dup) fail('SecurityRuleConflict', `Rules '${dup.name}' and '${n}' have the same Priority (${r.priority}) and Direction (${r.direction}). 同じ方向で優先度は一意にします。`);
  nsg.rules.push(r);
  const notes = [];
  if (!o.has('destination-port-ranges') && !o.has('destination-port-range')) notes.push('--destination-port-ranges を省略したため、既定値の 80 が使われました。');
  return { out: ruleOut(r), notes };
});
def('network nsg rule update', 'セキュリティ規則を変更', (s, o) => {
  rgOf(s, o); const nsg = need(s.nsgs, o.req('nsg-name'), 'Microsoft.Network/networkSecurityGroups'); const n = o.req('name');
  const i = nsg.rules.findIndex(r => r.name === n); if (i < 0) fail('NotFound', `規則 ${n} がありません。`);
  const r = ruleFrom(o, nsg.rules[i]);
  const dup = nsg.rules.find(x => x !== nsg.rules[i] && x.priority === r.priority && x.direction === r.direction);
  if (dup) fail('SecurityRuleConflict', `規則 '${dup.name}' と優先度・方向が重複します。`);
  nsg.rules[i] = r; return { out: ruleOut(r) };
});
def('network nsg rule delete', 'セキュリティ規則を削除', (s, o) => {
  rgOf(s, o); const nsg = need(s.nsgs, o.req('nsg-name'), 'Microsoft.Network/networkSecurityGroups'); const n = o.req('name');
  if (!nsg.rules.some(r => r.name === n)) fail('NotFound', `規則 ${n} がありません。`);
  nsg.rules = nsg.rules.filter(r => r.name !== n); return {};
});
def('network nsg rule list', 'セキュリティ規則の一覧 (--include-default で既定規則も)', (s, o) => {
  rgOf(s, o); const nsg = need(s.nsgs, o.req('nsg-name'), 'Microsoft.Network/networkSecurityGroups');
  const rows = [...nsg.rules, ...(o.has('include-default') ? DEFAULTS : [])].sort((a, b) => a.direction.localeCompare(b.direction) || a.priority - b.priority);
  return { out: listOut(o, rows, ruleCols, ruleOut) };
});
def('network nsg list', 'NSG の一覧', (s, o) => ({ out: listOut(o, Object.values(s.nsgs), [['Name', n => n.name], ['ResourceGroup', n => n.rg], ['Rules', n => n.rules.length],
  ['Subnets', n => Object.values(s.vnets).flatMap(v => Object.values(v.subnets).filter(x => x.nsg === n.name).map(x => `${v.name}/${x.name}`)).join(' ')],
  ['NICs', n => Object.values(s.vms).filter(v => v.nicNsg === n.name).map(v => v.nic).join(' ')]], n => ({ name: n.name, securityRules: n.rules.map(ruleOut) })) }));

/* Route table */
def('network route-table create', 'ルート テーブルを作成', (s, o) => {
  const g = rgOf(s, o), n = okName(o.req('name')); notExists(s.rts, n, 'Route table');
  s.rts[n] = { name: n, rg: g, routes: [], disableBgp: o.bool('disable-bgp-route-propagation', false) };
  return { out: { name: n, disableBgpRoutePropagation: s.rts[n].disableBgp, routes: [], provisioningState: 'Succeeded' } };
});
def('network route-table update', 'BGP ルート伝達の有効/無効などを変更', (s, o) => {
  rgOf(s, o); const rt = need(s.rts, o.req('name'), 'Microsoft.Network/routeTables');
  if (o.has('disable-bgp-route-propagation')) rt.disableBgp = o.bool('disable-bgp-route-propagation');
  return { out: { name: rt.name, disableBgpRoutePropagation: rt.disableBgp } };
});
const HOPS = ['VirtualAppliance', 'VirtualNetworkGateway', 'VnetLocal', 'Internet', 'None'];
def('network route-table route create', 'ユーザー定義ルート (UDR) を追加', (s, o) => {
  rgOf(s, o); const rt = need(s.rts, o.req('route-table-name'), 'Microsoft.Network/routeTables'); const n = okName(o.req('name'));
  if (rt.routes.some(r => r.name === n)) fail('ResourceAlreadyExists', `ルート ${n} は既に存在します。`);
  const c = checkPrefixes([o.req('address-prefix')])[0];
  const type = capWord(o.req('next-hop-type'), HOPS, 'next-hop-type');
  const ip = o.str('next-hop-ip-address');
  if (type === 'VirtualAppliance' && (!ip || N.ip(ip) === null)) fail('InvalidNextHopIpAddress', '次ホップの種類が VirtualAppliance の場合は --next-hop-ip-address が必要です。');
  if (type !== 'VirtualAppliance' && ip) fail('NextHopIpAddressNotAllowed', `次ホップの種類 ${type} では --next-hop-ip-address を指定できません。`);
  if (rt.routes.some(r => N.cidr(r.prefix).str === c.str)) fail('RouteConflict', `${c.str} のルートが既にあります。`);
  const r = { name: n, prefix: c.str, type, ip: ip || '' }; rt.routes.push(r);
  return { out: { name: n, addressPrefix: c.str, nextHopType: type, nextHopIpAddress: ip || null, provisioningState: 'Succeeded' } };
});
def('network route-table route list', 'ルートの一覧', (s, o) => {
  rgOf(s, o); const rt = need(s.rts, o.req('route-table-name'), 'Microsoft.Network/routeTables');
  return { out: listOut(o, rt.routes, [['Name', r => r.name], ['AddressPrefix', r => r.prefix], ['NextHopType', r => r.type], ['NextHopIpAddress', r => r.ip]], r => ({ name: r.name, addressPrefix: r.prefix, nextHopType: r.type, nextHopIpAddress: r.ip || null })) };
});

/* Public IP / NAT */
def('network public-ip create', 'パブリック IP アドレスを作成', (s, o) => {
  const g = rgOf(s, o), n = okName(o.req('name')); notExists(s.pips, n, 'Public IP');
  const sku = capWord(o.str('sku', 'Standard'), ['Basic', 'Standard'], 'sku');
  if (sku === 'Basic') fail('BasicSkuPublicIpRetired', 'Basic SKU のパブリック IP は 2025 年 9 月 30 日に廃止されました。Standard SKU を使用してください。');
  s.pips[n] = { name: n, rg: g, sku, ip: newPip(s), usedBy: null };
  return { out: { publicIp: { name: n, ipAddress: s.pips[n].ip, publicIPAllocationMethod: 'Static', sku: { name: sku }, provisioningState: 'Succeeded' } } };
});
def('network public-ip list', 'パブリック IP の一覧', (s, o) => ({ out: listOut(o, Object.values(s.pips), [['Name', p => p.name], ['IpAddress', p => p.ip], ['Sku', p => p.sku], ['AssociatedTo', p => p.usedBy]], p => ({ name: p.name, ipAddress: p.ip })) }));
function takePip(s, name, who) {
  const p = need(s.pips, name, 'Microsoft.Network/publicIPAddresses');
  if (p.usedBy) fail('PublicIPAddressInUse', `パブリック IP ${p.name} は既に ${p.usedBy} で使用されています。`);
  p.usedBy = who; return p.name;
}
def('network nat gateway create', 'NAT Gateway を作成', (s, o) => {
  const g = rgOf(s, o), n = okName(o.req('name')); notExists(s.nats, n, 'NAT gateway');
  const list = o.list('public-ip-addresses', 'public-ip-address') || [];
  if (!list.length) fail('MissingArgument', 'NAT Gateway には --public-ip-addresses (または --public-ip-prefixes) が必要です。');
  if (list.length > 16) fail('TooManyPublicIps', 'NAT Gateway に関連付けられるパブリック IP は最大 16 個です。');
  const pips = list.map(p => takePip(s, p, n));
  s.nats[n] = { name: n, rg: g, pips, idle: +o.str('idle-timeout', '4') };
  return { out: { name: n, publicIpAddresses: pips.map(p => ({ name: p, ip: s.pips[p].ip })), idleTimeoutInMinutes: s.nats[n].idle, sku: { name: 'Standard' } },
    notes: [`パブリック IP 1 個あたり 64,512 個の SNAT ポートを提供します。サブネットに関連付けると、そのサブネットの送信トラフィックはすべて NAT Gateway 経由になります。`] };
});

/* VM / NIC */
const ENDPOINT_SUBNETS = ['GatewaySubnet', 'AzureFirewallSubnet', 'AzureBastionSubnet', 'AzureFirewallManagementSubnet', 'RouteServerSubnet'];
def('vm create', '仮想マシンを作成 (NIC・IP の割り当てを確認)', (s, o) => {
  const g = rgOf(s, o), n = okName(o.req('name')); notExists(s.vms, n, 'Virtual machine');
  o.req('image');
  const v = vnetOf(s, o.req('vnet-name')); const snName = lastSeg(o.req('subnet')); const sn = subnetOf(s, v, snName);
  if (ENDPOINT_SUBNETS.includes(sn.name)) fail('SubnetReservedForService', `${sn.name} は専用サブネットのため VM を配置できません。`);
  const ip = allocIp(s, v.name, sn, o.str('private-ip-address'));
  const vm = { name: n, rg: g, vnet: v.name, subnet: sn.name, ip, nic: `${n}VMNic`, pip: null, nicNsg: null, size: o.str('size', 'Standard_B1s') };
  const notes = [`NIC ${vm.nic} に ${sn.name} (${sn.prefix}) から ${ip} を割り当てました。先頭 4 アドレスは Azure 予約のため .4 から使われます。`];
  const pipArg = o.has('public-ip-address') ? o.str('public-ip-address') : `${n}PublicIP`;
  if (pipArg) {
    if (!s.pips[pipArg]) s.pips[pipArg] = { name: pipArg, rg: g, sku: 'Standard', ip: newPip(s), usedBy: null };
    vm.pip = takePip(s, pipArg, vm.nic);
    if (!o.has('public-ip-address')) notes.push(`--public-ip-address を省略したため、パブリック IP ${pipArg} が作成されました。不要なら --public-ip-address "" を指定します。`);
  }
  const nsgArg = o.has('nsg') ? o.str('nsg') : `${n}NSG`;
  if (nsgArg) {
    if (!s.nsgs[nsgArg]) {
      s.nsgs[nsgArg] = { name: nsgArg, rg: g, rules: [{ name: 'default-allow-ssh', priority: 1000, direction: 'Inbound', access: 'Allow', protocol: 'Tcp', src: ['*'], srcPorts: ['*'], dst: ['*'], ports: ['22'] }] };
      if (!o.has('nsg')) notes.push(`--nsg を省略したため、SSH を許可する NSG ${nsgArg} が NIC に作成・関連付けされました。不要なら --nsg "" を指定します。`);
    }
    vm.nicNsg = nsgArg;
  }
  s.vms[n] = vm;
  return { out: { id: rid(g, 'Microsoft.Compute/virtualMachines', n), location: v.location, powerState: 'VM running', privateIpAddress: ip, publicIpAddress: vm.pip ? s.pips[vm.pip].ip : '', resourceGroup: g }, notes };
});
def('vm show', 'VM の詳細 (--query id -o tsv で ID のみ)', (s, o) => {
  rgOf(s, o); const vm = need(s.vms, o.req('name'), 'Microsoft.Compute/virtualMachines'); const id = rid(vm.rg, 'Microsoft.Compute/virtualMachines', vm.name);
  if ((o.str('query') || '') === 'id') return { out: (o.str('output', 'json') === 'tsv') ? id : JSON.stringify(id) };
  return { out: { id, name: vm.name, hardwareProfile: { vmSize: vm.size }, networkProfile: { networkInterfaces: [{ id: rid(vm.rg, 'Microsoft.Network/networkInterfaces', vm.nic) }] } } };
});
def('vm list', 'VM の一覧', (s, o) => ({ out: listOut(o, Object.values(s.vms).filter(v => !o.str('resource-group') || v.rg === o.str('resource-group')), [['Name', v => v.name], ['ResourceGroup', v => v.rg], ['Location', v => s.vnets[v.vnet] ? s.vnets[v.vnet].location : ''], ['VNet', v => v.vnet], ['Subnet', v => v.subnet]], v => ({ name: v.name, resourceGroup: v.rg })) }));
def('vm list-ip-addresses', 'VM の IP アドレス一覧', (s, o) => ({ out: listOut(o, Object.values(s.vms).filter(v => !o.str('resource-group') || v.rg === o.str('resource-group')), [['VirtualMachine', v => v.name], ['PrivateIPAddresses', v => v.ip], ['PublicIPAddresses', v => v.pip ? s.pips[v.pip].ip : '']],
  v => ({ virtualMachine: { name: v.name, network: { privateIpAddresses: [v.ip], publicIpAddresses: v.pip ? [{ ipAddress: s.pips[v.pip].ip }] : [] } } })) }));
const vmByNic = (s, n) => { const vm = Object.values(s.vms).find(v => v.nic === lastSeg(n)); if (!vm) fail('ResourceNotFound', `NIC '${n}' が見つかりません (VM 名 + VMNic、例: vm1VMNic)。`); return vm; };
def('network nic update', 'NIC に NSG を関連付け', (s, o) => {
  rgOf(s, o); const vm = vmByNic(s, o.req('name'));
  if (o.has('network-security-group')) { const x = o.str('network-security-group'); vm.nicNsg = x ? need(s.nsgs, x, 'Microsoft.Network/networkSecurityGroups').name : null; }
  return { out: { name: vm.nic, networkSecurityGroup: vm.nicNsg && { name: vm.nicNsg }, ipConfigurations: [{ privateIPAddress: vm.ip }] } };
});
def('network nic show-effective-route-table', 'NIC の有効なルートを表示', (s, o) => {
  rgOf(s, o); const vm = vmByNic(s, o.req('name')); const R = effRoutes(s, vm.vnet, vm.subnet);
  return { out: listOut(o, R, [['Source', r => r.source], ['State', r => r.state], ['Address Prefix', r => r.prefix], ['Next Hop Type', r => r.type], ['Next Hop IP', r => r.ip]],
    r => ({ source: r.source, state: r.state, addressPrefix: [r.prefix], nextHopType: r.type, nextHopIpAddress: r.ip ? [r.ip] : [] })),
    notes: ['同じプレフィックスでは UDR (User) > BGP (VirtualNetworkGateway) > システム (Default) の順に優先され、負けたルートは Invalid になります。宛先の選択はまず最長一致です。'] };
});
def('network nic list-effective-nsg', 'NIC に適用される NSG 規則 (サブネット + NIC)', (s, o) => {
  rgOf(s, o); const vm = vmByNic(s, o.req('name')); const sn = s.vnets[vm.vnet].subnets[vm.subnet]; const lines = [];
  const show = (lbl, name) => {
    if (!name) { lines.push(['note', `${lbl}: NSG なし`]); return; }
    const nsg = s.nsgs[name]; lines.push(['info', `${lbl}: ${name}`]);
    lines.push(['out', table([...nsg.rules, ...DEFAULTS].sort((a, b) => a.direction.localeCompare(b.direction) || a.priority - b.priority), ruleCols)]);
  };
  show(`サブネット ${vm.subnet} の関連付け`, sn.nsg); show(`NIC ${vm.nic} の関連付け`, vm.nicNsg);
  lines.push(['note', '受信はサブネット NSG → NIC NSG、送信は NIC NSG → サブネット NSG の順に評価され、両方で許可された通信だけが通ります。']);
  return { lines };
});

/* Bastion */
def('network bastion create', 'Azure Bastion を作成', (s, o) => {
  const g = rgOf(s, o), n = okName(o.req('name')); notExists(s.bastions, n, 'Bastion');
  const v = vnetOf(s, o.req('vnet-name')); const sn = v.subnets.AzureBastionSubnet;
  if (!sn) fail('AzureBastionSubnetNotFound', `${v.name} に AzureBastionSubnet (/26 以上) がありません。`);
  if (Object.values(s.bastions).some(b => b.vnet === v.name)) fail('ResourceAlreadyExists', `${v.name} には既に Bastion があります。`);
  const sku = capWord(o.str('sku', 'Standard'), ['Developer', 'Basic', 'Standard', 'Premium'], 'sku');
  const tun = o.bool('enable-tunneling', false);
  if (tun && ['Developer', 'Basic'].includes(sku)) fail('FeatureNotSupportedForSku', 'ネイティブ クライアント (トンネリング) は Standard 以上の SKU が必要です。');
  const b = { name: n, rg: g, vnet: v.name, subnet: sn.name, sku, tunneling: tun, pip: null, ip: null };
  b.pip = takePip(s, o.req('public-ip-address'), n); b.ip = allocIp(s, v.name, sn);
  s.bastions[n] = b;
  return { out: { name: n, sku: { name: sku }, enableTunneling: tun, provisioningState: 'Succeeded' }, notes: ['Bastion を使うと VM にパブリック IP を付けずにブラウザーやネイティブ クライアントから RDP/SSH できます。ピアリングされた VNet の VM にも接続できます。'] };
});
def('network bastion ssh', 'Bastion 経由で VM に SSH (ネイティブ クライアント)', (s, o) => {
  rgOf(s, o); const b = need(s.bastions, o.req('name'), 'Microsoft.Network/bastionHosts');
  const vm = need(s.vms, lastSeg(o.req('target-resource-id')), 'Microsoft.Compute/virtualMachines');
  o.req('auth-type'); o.req('username');
  if (!b.tunneling) fail('TunnelingNotEnabled', `${b.name} でネイティブ クライアント サポート (--enable-tunneling true) が無効です。`);
  const peered = vm.vnet === b.vnet || s.peerings.some(p => p.vnet === b.vnet && p.remote === vm.vnet && rev(s, p));
  if (!peered) fail('TargetNotReachable', `${vm.name} は ${b.vnet} と同じ VNet にも、ピアリングされた VNet にもありません。`);
  const st = []; const r = nsgCheck(s, st, { vm }, 'Inbound', { src: b.ip, dst: vm.ip, port: 22, proto: 'Tcp' });
  s.last = { path: [b.name, vm.name], ok: r.ok };
  if (!r.ok) fail('ConnectionFailed', `SSH 接続に失敗しました: ${r.msg} (Bastion のサブネット ${b.ip} からの 22/TCP を許可してください)`);
  return { lines: [...st, ['ok', `✓ Bastion ${b.name} (${b.ip}) → ${vm.name} (${vm.ip}):22 に接続しました`], ['out', `Welcome to Ubuntu 22.04 LTS\n${o.str('username')}@${vm.name}:~$ exit\nlogout`]] };
});

/* Azure Firewall */
def('network firewall create', 'Azure Firewall を作成', (s, o) => {
  const g = rgOf(s, o), n = okName(o.req('name')); notExists(s.fws, n, 'Azure Firewall');
  const tier = capWord(o.str('tier', 'Standard'), ['Basic', 'Standard', 'Premium'], 'tier');
  s.fws[n] = { name: n, rg: g, tier, vnet: null, subnet: null, ip: null, pip: null, rules: [] };
  return { out: { name: n, sku: { name: 'AZFW_VNet', tier }, provisioningState: 'Succeeded' }, notes: ['次に ip-config create で VNet の AzureFirewallSubnet とパブリック IP を割り当てます。'] };
});
def('network firewall ip-config create', 'Firewall を VNet (AzureFirewallSubnet) に配置', (s, o) => {
  rgOf(s, o); const fw = need(s.fws, o.req('firewall-name'), 'Microsoft.Network/azureFirewalls'); o.req('name');
  if (fw.ip) fail('ResourceAlreadyExists', `${fw.name} は既に構成済みです。`);
  const v = vnetOf(s, o.req('vnet-name')); const sn = v.subnets.AzureFirewallSubnet;
  if (!sn) fail('AzureFirewallSubnetNotFound', `${v.name} に AzureFirewallSubnet (/26) がありません。`);
  fw.pip = takePip(s, o.req('public-ip-address'), fw.name); fw.vnet = v.name; fw.subnet = sn.name; fw.ip = allocIp(s, v.name, sn);
  return { out: { name: o.str('name'), privateIPAddress: fw.ip, publicIPAddress: s.pips[fw.pip].ip, provisioningState: 'Succeeded' }, notes: [`Firewall のプライベート IP は ${fw.ip} です。UDR の次ホップ (VirtualAppliance) にこの IP を指定します。`] };
});
def('network firewall network-rule create', 'Firewall のネットワーク ルールを追加', (s, o) => {
  rgOf(s, o); const fw = need(s.fws, o.req('firewall-name'), 'Microsoft.Network/azureFirewalls'); const col = o.req('collection-name'); const n = okName(o.req('name'));
  const ex = fw.rules.find(r => r.collection === col);
  let pri, act;
  if (ex) { pri = ex.priority; act = ex.action; }
  else {
    if (!o.has('priority') || !o.has('action')) fail('MissingArgument', '新しいルール コレクションには --priority と --action が必要です。');
    pri = +o.str('priority'); if (!(pri >= 100 && pri <= 65000)) fail('InvalidArgumentValue', 'コレクションの優先度は 100〜65000 です。');
    act = capWord(o.str('action'), ['Allow', 'Deny'], 'action');
  }
  if (fw.rules.some(r => r.collection === col && r.name === n)) fail('ResourceAlreadyExists', `ルール ${n} は既に存在します。`);
  const protocols = (o.list('protocols') || []).map(p => capWord(p, ['TCP', 'UDP', 'ICMP', 'Any'], 'protocols'));
  if (!protocols.length) fail('MissingArgument', 'the following arguments are required: --protocols');
  const r = { collection: col, priority: pri, action: act, name: n, protocols,
    src: (o.list('source-addresses') || fail('MissingArgument', 'the following arguments are required: --source-addresses')).map(normPrefix),
    dst: (o.list('destination-addresses') || fail('MissingArgument', 'the following arguments are required: --destination-addresses')).map(normPrefix),
    ports: normPorts(o.list('destination-ports') || fail('MissingArgument', 'the following arguments are required: --destination-ports')) };
  fw.rules.push(r);
  return { out: { name: n, collection: col, priority: pri, action: act, protocols, sourceAddresses: r.src, destinationAddresses: r.dst, destinationPorts: r.ports } };
});
def('network firewall list', 'Firewall の一覧', (s, o) => ({ out: listOut(o, Object.values(s.fws), [['Name', f => f.name], ['Tier', f => f.tier], ['VNet', f => f.vnet], ['PrivateIP', f => f.ip], ['PublicIP', f => f.pip ? s.pips[f.pip].ip : ''], ['Rules', f => f.rules.length]], f => ({ name: f.name, privateIp: f.ip })) }));

/* VPN */
const GW_SKUS = ['Basic', 'VpnGw1', 'VpnGw2', 'VpnGw3', 'VpnGw4', 'VpnGw5', 'VpnGw1AZ', 'VpnGw2AZ', 'VpnGw3AZ', 'VpnGw4AZ', 'VpnGw5AZ', 'Standard', 'HighPerformance', 'UltraPerformance', 'ErGw1AZ', 'ErGw2AZ', 'ErGw3AZ', 'ErGwScale'];
def('network vnet-gateway create', '仮想ネットワーク ゲートウェイ (VPN / ExpressRoute) を作成', (s, o) => {
  const g = rgOf(s, o), n = okName(o.req('name')); notExists(s.gws, n, 'Virtual network gateway');
  const v = vnetOf(s, o.req('vnet')); const sn = v.subnets.GatewaySubnet;
  if (!sn) fail('GatewaySubnetNotFound', `${v.name} に GatewaySubnet がありません。名前は正確に "GatewaySubnet" にします。`);
  const type = capWord(o.str('gateway-type', 'Vpn'), ['Vpn', 'ExpressRoute'], 'gateway-type');
  if (Object.values(s.gws).some(x => x.vnet === v.name && x.type === type)) fail('ResourceAlreadyExists', `${v.name} には既に ${type} ゲートウェイがあります。`);
  if (s.peerings.some(p => p.vnet === v.name && p.useRemoteGw)) fail('VnetUsesRemoteGateways', `${v.name} はピアリングでリモート ゲートウェイを使用しているため、ゲートウェイを作成できません。`);
  const sku = capWord(o.str('sku', 'VpnGw1'), GW_SKUS, 'sku');
  const vpnType = capWord(o.str('vpn-type', 'RouteBased'), ['RouteBased', 'PolicyBased'], 'vpn-type');
  const pl = o.list('public-ip-addresses', 'public-ip-address') || [];
  if (!pl.length) fail('MissingArgument', 'the following arguments are required: --public-ip-addresses');
  const gw = { name: n, rg: g, vnet: v.name, subnet: sn.name, type, sku, vpnType, pip: null, ip: null, asn: +o.str('asn', '65515') };
  gw.pip = takePip(s, pl[0], n); gw.ip = allocIp(s, v.name, sn);
  s.gws[n] = gw;
  return { out: o.has('no-wait') ? undefined : { vnetGateway: { name: n, gatewayType: type, vpnType, sku: { name: sku }, bgpSettings: { asn: gw.asn }, provisioningState: 'Succeeded' } },
    notes: ['実環境ではゲートウェイの作成に 30〜45 分ほどかかります (--no-wait で待たずに戻れます)。', vpnType === 'PolicyBased' ? 'PolicyBased はトンネル数などの制限が大きく、P2S や VNet 間接続には RouteBased が必要です。' : 'RouteBased: P2S・複数サイト・VNet 間接続に対応します。'] };
});
def('network local-gateway create', 'ローカル ネットワーク ゲートウェイ (オンプレミス側) を作成', (s, o) => {
  const g = rgOf(s, o), n = okName(o.req('name')); notExists(s.lngs, n, 'Local network gateway');
  const ip = o.req('gateway-ip-address'); if (N.ip(ip) === null) fail('InvalidArgumentValue', `${ip} は IPv4 アドレスではありません。`);
  const pf = checkPrefixes(o.list('local-address-prefixes') || fail('MissingArgument', 'the following arguments are required: --local-address-prefixes')).map(c => c.str);
  for (const v of Object.values(s.vnets)) for (const a of v.prefixes) for (const b of pf) if (N.overlap(N.cidr(a), N.cidr(b))) fail('AddressSpaceOverlap', `オンプレミスのアドレス ${b} が VNet ${v.name} (${a}) と重複しています。`);
  s.lngs[n] = { name: n, rg: g, gwIp: ip, prefixes: pf };
  return { out: { name: n, gatewayIpAddress: ip, localNetworkAddressSpace: { addressPrefixes: pf }, provisioningState: 'Succeeded' } };
});
def('network vpn-connection create', 'サイト間 VPN 接続を作成', (s, o) => {
  const g = rgOf(s, o), n = okName(o.req('name')); notExists(s.conns, n, 'Connection');
  const gw = need(s.gws, o.req('vnet-gateway1'), 'Microsoft.Network/virtualNetworkGateways');
  if (gw.type !== 'Vpn') fail('InvalidGatewayType', `${gw.name} は VPN ゲートウェイではありません。`);
  const l = need(s.lngs, o.req('local-gateway2'), 'Microsoft.Network/localNetworkGateways'); o.req('shared-key');
  s.conns[n] = { name: n, rg: g, gw: gw.name, lng: l.name, bgp: o.bool('enable-bgp', false) };
  return { out: { resource: { name: n, connectionType: 'IPsec', connectionStatus: 'Connected', virtualNetworkGateway1: { name: gw.name }, localNetworkGateway2: { name: l.name } } },
    notes: [`オンプレミスのプレフィックス ${l.prefixes.join(', ')} が ${gw.vnet} のルートに VirtualNetworkGateway として追加されます。`] };
});

/* Private DNS */
def('network private-dns zone create', 'プライベート DNS ゾーンを作成', (s, o) => {
  const g = rgOf(s, o), n = o.req('name').toLowerCase(); notExists(s.zones, n, 'Private DNS zone');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(n)) fail('InvalidZoneName', `${n} はゾーン名として無効です (2 ラベル以上、例: contoso.internal)。`);
  s.zones[n] = { name: n, rg: g, records: {}, links: {} };
  return { out: { name: n, numberOfRecordSets: 1, provisioningState: 'Succeeded' }, notes: n.endsWith('.local') ? ['.local はマルチキャスト DNS と競合するため推奨されません。'] : [] };
});
def('network private-dns link vnet create', 'ゾーンを VNet にリンク (自動登録の有無)', (s, o) => {
  rgOf(s, o); const z = need(s.zones, o.reqPick('zone-name').toLowerCase(), 'Microsoft.Network/privateDnsZones'); const n = okName(o.req('name'));
  const v = vnetOf(s, o.req('virtual-network')); if (!o.has('registration-enabled')) fail('MissingArgument', 'the following arguments are required: --registration-enabled');
  const reg = o.bool('registration-enabled');
  if (z.links[n]) fail('ResourceAlreadyExists', `リンク ${n} は既に存在します。`);
  if (Object.values(z.links).some(l => l.vnet === v.name)) fail('Conflict', `${v.name} は既に ${z.name} にリンクされています。`);
  if (reg) { const other = Object.values(s.zones).find(x => Object.values(x.links).some(l => l.vnet === v.name && l.reg)); if (other) fail('Conflict', `${v.name} は既にゾーン ${other.name} で自動登録が有効です。自動登録できるゾーンは VNet ごとに 1 つだけです。`); }
  z.links[n] = { name: n, vnet: v.name, reg };
  return { out: { name: n, registrationEnabled: reg, virtualNetwork: { id: rid(v.rg, 'Microsoft.Network/virtualNetworks', v.name) }, virtualNetworkLinkState: 'Completed' },
    notes: [reg ? `${v.name} 内の VM の A レコードが ${z.name} に自動登録されます。` : `${v.name} から ${z.name} の名前を解決できるようになります (登録はしない)。`] };
});
def('network private-dns record-set a add-record', 'A レコードを追加', (s, o) => {
  rgOf(s, o); const z = need(s.zones, o.reqPick('zone-name').toLowerCase(), 'Microsoft.Network/privateDnsZones');
  const n = o.reqPick('record-set-name', 'name').toLowerCase(); const ip = o.reqPick('ipv4-address');
  if (N.ip(ip) === null) fail('InvalidArgumentValue', `${ip} は IPv4 アドレスではありません。`);
  (z.records[n] = z.records[n] || []).includes(ip) || z.records[n].push(ip);
  return { out: { name: n, fqdn: `${n}.${z.name}.`, aRecords: z.records[n].map(a => ({ ipv4Address: a })), ttl: 3600 } };
});
def('network private-dns record-set list', 'ゾーンのレコード一覧 (自動登録を含む)', (s, o) => {
  rgOf(s, o); const z = need(s.zones, o.reqPick('zone-name').toLowerCase(), 'Microsoft.Network/privateDnsZones');
  const rows = [{ name: '@', type: 'SOA', ips: ['—'], auto: false }, ...zoneRecords(s, z).map(r => Object.assign({ type: 'A' }, r))];
  return { out: listOut(o, rows, [['Name', r => r.name], ['Type', r => r.type], ['Records', r => r.ips.join(' ')], ['AutoRegistered', r => r.type === 'A' ? r.auto : '']], r => ({ name: r.name, type: r.type, records: r.ips, isAutoRegistered: r.auto })) };
});
def('network private-dns link vnet list', 'ゾーンの VNet リンク一覧', (s, o) => {
  rgOf(s, o); const z = need(s.zones, o.reqPick('zone-name').toLowerCase(), 'Microsoft.Network/privateDnsZones');
  return { out: listOut(o, Object.values(z.links), [['Name', l => l.name], ['VirtualNetwork', l => l.vnet], ['RegistrationEnabled', l => l.reg]], l => ({ name: l.name, registrationEnabled: l.reg })) };
});

/* Network Watcher */
def('network watcher test-connectivity', '接続をテスト (NSG・ルート・Firewall・DNS を追跡)', (s, o) => {
  rgOpt(s, o);
  const src = o.req('source-resource');
  let dest = o.str('dest-address');
  if (!dest) { const dr = o.str('dest-resource'); if (!dr) fail('MissingArgument', '--dest-address か --dest-resource のどちらかが必要です。'); dest = need(s.vms, lastSeg(dr), 'Microsoft.Compute/virtualMachines').ip; }
  const port = +o.req('dest-port'); if (!(port >= 1 && port <= 65535)) fail('InvalidArgumentValue', '--dest-port は 1〜65535 です。');
  const proto = capWord(o.str('protocol', 'Tcp'), ['Tcp', 'Icmp', 'Http', 'Https'], 'protocol');
  const r = testConn(s, src, dest, port, proto === 'Icmp' ? 'Icmp' : 'Tcp');
  const dName = o.str('dest-resource') ? lastSeg(o.str('dest-resource')) : (r.dstVm || null);
  s.tests.push({ src: lastSeg(src), dst: (o.str('dest-address') || dName || '').toLowerCase(), dstIp: r.dstIp, dstVm: r.dstVm || dName, port, ok: r.ok, code: r.code });
  s.last = { path: r.path, ok: r.ok };
  return { lines: [...r.steps, ['out', JSON.stringify({ connectionStatus: r.ok ? 'Reachable' : 'Unreachable', probesSent: 66, probesFailed: r.ok ? 0 : 66, avgLatencyInMs: r.ok ? 1 + r.path.length : null }, null, 2)]] };
});

/* ---------- 実行 ---------- */
const META = ['help', 'clear', 'reset', 'history'];
function help(prefix) {
  const keys = Object.keys(C).filter(k => !prefix || k.startsWith(prefix));
  return table(keys.map(k => ({ k, d: C[k].desc })), [['コマンド', r => 'az ' + r.k], ['説明', r => r.d]]);
}
function substitute(s, line) {
  return line.replace(/\$\((az [^()]*)\)/g, (_, inner) => {
    const r = run(s, inner, true); if (!r.ok) throw new AzError('SubstitutionFailed', `$(${inner}) の実行に失敗しました。`);
    const t = r.lines.find(l => l[0] === 'out'); return t ? t[1].replace(/^"|"$/g, '') : '';
  });
}
function run(s, line, inner) {
  const tokens = tokenize(line);
  if (tokens[0] !== 'az') fail('CommandNotFound', `'${tokens[0]}' は使えません。コマンドは az から始めます (help で一覧)。`);
  tokens.shift();
  const { words, opts } = parse(tokens);
  let key = null;
  for (let i = words.length; i > 0; i--) { const k = words.slice(0, i).join(' '); if (C[k]) { key = k; break; } }
  if (!key) {
    const pre = words.join(' ');
    const near = Object.keys(C).filter(k => k.startsWith(pre) || pre.startsWith(k.split(' ').slice(0, 2).join(' ')));
    if (opts.help || !words.length || near.length && Object.keys(C).some(k => k.startsWith(pre + ' '))) return { ok: true, lines: [['out', help(pre)]] };
    fail('CommandNotFound', `'${pre}' は az のコマンドではないか、このシミュレーターでは未対応です。${near.length ? '近いコマンド: ' + near.slice(0, 4).map(k => 'az ' + k).join(', ') : 'help で一覧を表示します。'}`);
  }
  if (words.length > key.split(' ').length) fail('UnrecognizedArguments', `unrecognized arguments: ${words.slice(key.split(' ').length).join(' ')}`);
  if (opts.help) return { ok: true, lines: [['out', `az ${key}\n    ${C[key].desc}`]] };
  const o = mkOpts(opts);
  const r = C[key].run(s, o) || {};
  if (!inner) s.events.push(key);
  const lines = [];
  if (o.has('query') && key !== 'vm show') lines.push(['note', '--query はこのシミュレーターでは無視されます。']);
  const fmt = (o.str('output', 'json') || '').toLowerCase();
  if (r.out !== undefined && fmt !== 'none') lines.push(['out', typeof r.out === 'string' ? r.out : JSON.stringify(r.out, null, 2)]);
  if (r.lines) lines.push(...r.lines);
  (r.notes || []).forEach(n => lines.push(['note', n]));
  return { ok: true, key, lines };
}
function exec(state, line) {
  const t = JSON.parse(JSON.stringify(state));
  try {
    const l = substitute(t, line.trim());
    const r = run(t, l, false);
    if (r.key) t.history.push(line.trim());
    return { ok: true, state: r.key ? t : state, lines: r.lines, key: r.key };
  } catch (e) {
    if (e instanceof AzError) {
      // 失敗した ssh / 接続テストの経路表示だけは残す
      if (t.last && JSON.stringify(t.last) !== JSON.stringify(state.last)) { const k = JSON.parse(JSON.stringify(state)); k.last = t.last; return { ok: false, state: k, lines: [['err', `ERROR: (${e.code}) ${e.message}`]] }; }
      return { ok: false, state, lines: [['err', `ERROR: (${e.code}) ${e.message}`]] };
    }
    throw e;
  }
}
/* 改行・行継続 (\) をまとめて 1 コマンドずつに */
function splitScript(text) {
  return text.replace(/\\\r?\n/g, ' ').split(/\r?\n/).map(x => x.trim()).filter(x => x && !x.startsWith('#'));
}

root.Sim = { N, fresh, exec, splitScript, effRoutes, peerState, zoneRecords, commands: () => Object.keys(C), META, help, DEFAULTS };
})(typeof window !== 'undefined' ? window : globalThis);
