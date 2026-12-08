/* ハンズオン ラボの定義。check(s) はシミュレーターの状態を見て手順の完了を判定する。 */
(function (root) {
'use strict';
const RG = 'rg-lab';
const vmc = (n, vnet, sn) => `az vm create -g ${RG} -n ${n} --image Ubuntu2204 --vnet-name ${vnet} --subnet ${sn} --public-ip-address "" --nsg "" --admin-username azureuser --generate-ssh-keys`;
const tc = (src, dst, port, byName) => `az network watcher test-connectivity -g ${RG} --source-resource ${src} ${byName ? '--dest-resource' : '--dest-address'} ${dst} --dest-port ${port}`;

/* 判定ヘルパー */
const H = {
  sub: (s, v, n) => s.vnets[v] && s.vnets[v].subnets[n],
  ran: (s, k) => s.events.includes(k),
  test: (s, src, dst, port, ok, code) => s.tests.some(t => t.src === src && [t.dst, t.dstVm, t.dstIp].includes(dst) && (port == null || t.port === port) && t.ok === ok && (!code || t.code === code)),
  peer: (s, v, r) => s.peerings.find(p => p.vnet === v && p.remote === r),
  vms: (s, ...n) => n.every(x => s.vms[x]),
};

const L1 = [
  `az group create -n ${RG} -l japaneast`,
  `az network vnet create -g ${RG} -n vnet-app --address-prefixes 10.10.0.0/16 --subnet-name snet-web --subnet-prefixes 10.10.1.0/24`,
  `az network vnet subnet create -g ${RG} --vnet-name vnet-app -n snet-db --address-prefixes 10.10.2.0/24`,
  vmc('vm-web', 'vnet-app', 'snet-web'), vmc('vm-db', 'vnet-app', 'snet-db'),
];
const L3 = [
  `az group create -n ${RG} -l japaneast`,
  `az network vnet create -g ${RG} -n vnet-hub --address-prefixes 10.0.0.0/16 --subnet-name snet-shared --subnet-prefixes 10.0.1.0/24`,
  `az network vnet create -g ${RG} -n vnet-spoke1 --address-prefixes 10.1.0.0/16 --subnet-name snet-app --subnet-prefixes 10.1.1.0/24`,
  `az network vnet create -g ${RG} -n vnet-spoke2 --address-prefixes 10.2.0.0/16 --subnet-name snet-app --subnet-prefixes 10.2.1.0/24`,
  vmc('vm-hub', 'vnet-hub', 'snet-shared'), vmc('vm-s1', 'vnet-spoke1', 'snet-app'), vmc('vm-s2', 'vnet-spoke2', 'snet-app'),
];
const PEER = [
  `az network vnet peering create -g ${RG} -n hub-to-spoke1 --vnet-name vnet-hub --remote-vnet vnet-spoke1 --allow-vnet-access`,
  `az network vnet peering create -g ${RG} -n spoke1-to-hub --vnet-name vnet-spoke1 --remote-vnet vnet-hub --allow-vnet-access`,
  `az network vnet peering create -g ${RG} -n hub-to-spoke2 --vnet-name vnet-hub --remote-vnet vnet-spoke2 --allow-vnet-access`,
  `az network vnet peering create -g ${RG} -n spoke2-to-hub --vnet-name vnet-spoke2 --remote-vnet vnet-hub --allow-vnet-access`,
];


const nginx = (vm, text) => `az vm run-command invoke -g ${RG} -n ${vm} --command-id RunShellScript --scripts "sudo apt-get update && sudo apt-get install -y nginx && echo ${text} | sudo tee /var/www/html/index.html"`;
const curlTo = (pip, path) => `curl http://$(az network public-ip show -g ${RG} -n ${pip} --query ipAddress -o tsv)${path || '/'}`;
const web = (s, ok, code, f) => s.tests.some(t => t.src === 'internet' && t.ok === ok && (!code || t.code === code) && (!f || f(t)));

const LABS = [
{
  id: 'lab1', n: 1, title: 'VNet・サブネットと IP アドレス', domain: 'コア ネットワーク インフラ', book: 'IP ネットワークの基礎知識 / Azure ネットワーク サービス', minutes: 10,
  intro: `<p>Azure のネットワークは <b>仮想ネットワーク (VNet)</b> から始まります。VNet にアドレス空間 (CIDR) を割り当て、その中を<b>サブネット</b>に分割して VM などを配置します。</p>
<p>このラボでは Web 層と DB 層の 2 つのサブネットを作り、Azure がサブネットごとに <b>5 つの IP アドレスを予約する</b>ことを確かめます。</p>`,
  pre: [],
  steps: [
    { t: 'リソース グループを作る', d: 'すべてのリソースを入れる箱です。ラボの最後にまとめて削除できます。', cmd: [L1[0]], ok: s => !!s.rgs[RG] },
    { t: 'VNet と最初のサブネットを作る', d: 'アドレス空間 10.10.0.0/16 の VNet に、Web 用サブネット 10.10.1.0/24 を同時に作ります。', cmd: [L1[1]], ok: s => !!H.sub(s, 'vnet-app', 'snet-web') },
    { t: 'DB 用サブネットを追加する', d: 'サブネットは VNet のアドレス空間の内側で、互いに重ならない範囲にします。試しに 10.20.0.0/24 を指定するとどんなエラーになるかも見てみましょう。', cmd: [L1[2]], ok: s => !!H.sub(s, 'vnet-app', 'snet-db') },
    { t: '予約済みアドレスを確かめる', d: '10.10.1.0〜.3 と 10.10.1.255 は Azure の予約です。.3 を確認すると使えないことがわかります。', cmd: [`az network vnet check-ip-address -g ${RG} -n vnet-app --ip-address 10.10.1.3`], ok: s => H.ran(s, 'network vnet check-ip-address') },
    { t: '各サブネットに VM を 1 台ずつ作る', d: '<code>--public-ip-address ""</code> と <code>--nsg ""</code> で、パブリック IP と NIC の NSG を作らないようにします。割り当てられた IP が .4 から始まることを確認しましょう。', cmd: [L1[3], L1[4], `az vm list-ip-addresses -g ${RG} -o table`], ok: s => H.vms(s, 'vm-web', 'vm-db') },
    { t: 'サブネット間の通信を確認する', d: '同じ VNet 内のサブネット同士は、システム ルートと既定の NSG 規則により最初から通信できます。', cmd: [tc('vm-web', 'vm-db', 1433, true)], ok: s => H.test(s, 'vm-web', 'vm-db', null, true) },
  ],
  tips: ['各サブネットで予約されるのは 5 つ: ネットワーク アドレス (.0)、既定のゲートウェイ (.1)、Azure DNS 用 (.2・.3)、ブロードキャスト (最後)。/24 なら 251 個が使えます。',
    'IPv4 で作れる最小のサブネットは /29 (使えるのは 3 個)。',
    'VNet はリージョンとサブスクリプションに属します。VNet 内のサブネット間はシステム ルートで自動的にルーティングされます。'],
},
{
  id: 'lab2', n: 2, title: 'NSG で通信を制御する', domain: 'ネットワーク セキュリティ', book: 'ネットワークの通信制御', minutes: 15,
  intro: `<p><b>ネットワーク セキュリティ グループ (NSG)</b> は、送信元・宛先・ポート・プロトコルで通信を許可または拒否するステートフルなフィルターです。サブネットか NIC に関連付けます。</p>
<p>DB サブネットへの通信を「Web サブネットからの 1433/TCP だけ」に絞りましょう。規則は<b>優先度の数値が小さいものから</b>評価され、最初に一致した規則で決まります。</p>`,
  pre: L1,
  steps: [
    { t: 'NSG を作る', d: '作成直後から既定の規則 (AllowVnetInBound など) が入っています。', cmd: [`az network nsg create -g ${RG} -n nsg-db`, `az network nsg rule list -g ${RG} --nsg-name nsg-db --include-default -o table`], ok: s => !!s.nsgs['nsg-db'] },
    { t: 'Web サブネットからの SQL を許可する', d: '優先度 100 の許可規則です。', cmd: [`az network nsg rule create -g ${RG} --nsg-name nsg-db -n Allow-SQL-from-Web --priority 100 --direction Inbound --access Allow --protocol Tcp --source-address-prefixes 10.10.1.0/24 --destination-port-ranges 1433`], ok: s => s.nsgs['nsg-db'] && s.nsgs['nsg-db'].rules.some(r => r.access === 'Allow' && r.ports.includes('1433')) },
    { t: 'それ以外の VNet 内通信を拒否する', d: '既定の AllowVnetInBound (65000) より小さい優先度で拒否規則を置くと、上書きできます。', cmd: [`az network nsg rule create -g ${RG} --nsg-name nsg-db -n Deny-VNet-Inbound --priority 4000 --direction Inbound --access Deny --protocol "*" --source-address-prefixes VirtualNetwork --destination-port-ranges "*"`], ok: s => s.nsgs['nsg-db'] && s.nsgs['nsg-db'].rules.some(r => r.access === 'Deny' && r.priority < 65000) },
    { t: 'NSG を DB サブネットに関連付ける', d: 'NSG は作っただけでは効きません。サブネットか NIC に関連付けます。', cmd: [`az network vnet subnet update -g ${RG} --vnet-name vnet-app -n snet-db --network-security-group nsg-db`], ok: s => H.sub(s, 'vnet-app', 'snet-db') && s.vnets['vnet-app'].subnets['snet-db'].nsg === 'nsg-db' },
    { t: 'SQL (1433) が通ることを確認', d: '', cmd: [tc('vm-web', 'vm-db', 1433, true)], ok: s => H.test(s, 'vm-web', 'vm-db', 1433, true) },
    { t: 'SSH (22) が拒否されることを確認', d: 'どの規則で拒否されたかが表示されます。', cmd: [tc('vm-web', 'vm-db', 22, true)], ok: s => H.test(s, 'vm-web', 'vm-db', 22, false, 'NSG_IN') },
    { t: '有効なセキュリティ規則を見る', d: 'サブネットと NIC の両方の NSG がどう組み合わさるかを確認します。', cmd: [`az network nic list-effective-nsg -g ${RG} -n vm-dbVMNic`], ok: s => H.ran(s, 'network nic list-effective-nsg') },
  ],
  tips: ['カスタム規則の優先度は 100〜4096。既定の規則は 65000 (AllowVnet)・65001・65500 (DenyAll) で、削除はできませんが上書きできます。',
    'NSG はステートフル。許可された通信の戻りは自動で許可されます。',
    '受信はサブネット NSG → NIC NSG、送信は NIC NSG → サブネット NSG の順。両方で許可が必要です。',
    'サービス タグ (VirtualNetwork・Internet・AzureLoadBalancer など) や ASG (アプリケーション セキュリティ グループ) で IP を直接書かずに規則を作れます。',
    'IP フロー検証 (Network Watcher) で、特定の通信がどの規則で許可・拒否されるかを確認できます。'],
},
{
  id: 'lab3', n: 3, title: 'ハブ & スポークと VNet ピアリング', domain: 'コア ネットワーク インフラ', book: 'シナリオ別ユースケース / エンタープライズのベスト プラクティス', minutes: 15,
  intro: `<p>共有サービスを置く<b>ハブ</b>と、ワークロードごとの<b>スポーク</b>を VNet ピアリングでつなぐ構成は、エンタープライズの定番です。</p>
<p>ピアリングは<b>両方向</b>に作って初めて <code>Connected</code> になります。そして<b>推移しない</b>ため、スポーク同士はハブ経由でも直接は通信できません。</p>`,
  pre: [],
  steps: [
    { t: 'ハブと 2 つのスポークの VNet を作る', d: 'アドレス空間が重ならないように設計するのが最重要です。重なるとピアリングできません。', cmd: L3.slice(0, 4), ok: s => ['vnet-hub', 'vnet-spoke1', 'vnet-spoke2'].every(v => s.vnets[v]) },
    { t: '各 VNet に VM を置く', d: '', cmd: L3.slice(4), ok: s => H.vms(s, 'vm-hub', 'vm-s1', 'vm-s2') },
    { t: 'ハブ → スポーク1 のピアリングを作る', d: '作成後に一覧を見ると、状態は <b>Initiated</b> のはずです。', cmd: [PEER[0], `az network vnet peering list -g ${RG} --vnet-name vnet-hub -o table`], ok: s => !!H.peer(s, 'vnet-hub', 'vnet-spoke1') },
    { t: 'スポーク1 → ハブを作って Connected にする', d: 'トポロジの線が実線に変わります。', cmd: [PEER[1]], ok: s => !!H.peer(s, 'vnet-spoke1', 'vnet-hub') },
    { t: 'ハブ ⇄ スポーク2 も両方向で作る', d: '', cmd: PEER.slice(2), ok: s => H.peer(s, 'vnet-hub', 'vnet-spoke2') && H.peer(s, 'vnet-spoke2', 'vnet-hub') },
    { t: 'スポーク1 → ハブの通信を確認', d: '', cmd: [tc('vm-s1', 'vm-hub', 22, true)], ok: s => H.test(s, 'vm-s1', 'vm-hub', null, true) },
    { t: 'スポーク1 → スポーク2 が届かないことを確認', d: 'ピアリングは推移しないので、spoke1 には 10.2.0.0/16 へのルートがありません。', cmd: [tc('vm-s1', 'vm-s2', 22, true)], ok: s => H.test(s, 'vm-s1', 'vm-s2', null, false) },
    { t: '有効なルートで理由を確かめる', d: '10.0.0.0/16 は VNetPeering ですが、10.2.0.0/16 は None (既定の 10.0.0.0/8) に吸い込まれています。', cmd: [`az network nic show-effective-route-table -g ${RG} -n vm-s1VMNic -o table`], ok: s => H.ran(s, 'network nic show-effective-route-table') },
  ],
  tips: ['ピアリングは非推移。スポーク間通信には、①スポーク同士の直接ピアリング、②ハブの Firewall/NVA + UDR、③Virtual WAN のいずれかを使います。',
    'アドレス空間が重なる VNet はピアリングできません。また、1 つの VNet が重なり合う 2 つの VNet とピアリングすることもできません。',
    'グローバル VNet ピアリング (リージョン間) も可能。ピアリングのトラフィックは Microsoft のバックボーンを通ります。',
    'ピアリング設定: 仮想ネットワーク アクセスを許可 / 転送されたトラフィックを許可 / ゲートウェイ転送を許可 / リモート ゲートウェイを使用。'],
},
{
  id: 'lab4', n: 4, title: 'Azure Firewall と UDR でスポーク間を中継', domain: 'ネットワーク セキュリティ / ルーティング', book: 'Azure ネットワーク サービス / エンタープライズのベスト プラクティス', minutes: 20,
  intro: `<p>ラボ 3 の続きです。ハブに <b>Azure Firewall</b> を置き、スポークのサブネットに<b>ユーザー定義ルート (UDR)</b> を関連付けて、スポーク間の通信を Firewall 経由で中継・検査します。</p>
<p>途中でわざと失敗します。<b>転送されたトラフィックを許可</b>の設定が、なぜ必要なのかを体験しましょう。</p>`,
  pre: [...L3, ...PEER],
  steps: [
    { t: 'AzureFirewallSubnet を作る', d: '名前は正確に <code>AzureFirewallSubnet</code>、サイズは /26 が必要です。', cmd: [`az network vnet subnet create -g ${RG} --vnet-name vnet-hub -n AzureFirewallSubnet --address-prefixes 10.0.100.0/26`], ok: s => !!H.sub(s, 'vnet-hub', 'AzureFirewallSubnet') },
    { t: 'Firewall を作ってハブに配置する', d: 'プライベート IP (10.0.100.4) を控えておきます。', cmd: [`az network public-ip create -g ${RG} -n pip-fw --sku Standard`, `az network firewall create -g ${RG} -n fw-hub --tier Standard`, `az network firewall ip-config create -g ${RG} -f fw-hub -n fw-ipconfig --public-ip-address pip-fw --vnet-name vnet-hub`], ok: s => s.fws['fw-hub'] && !!s.fws['fw-hub'].ip },
    { t: 'スポーク間の SSH を許可するルールを追加', d: 'Firewall は既定ですべて拒否します。', cmd: [`az network firewall network-rule create -g ${RG} -f fw-hub --collection-name spoke-to-spoke --priority 200 --action Allow -n allow-ssh --protocols TCP --source-addresses 10.1.0.0/16 10.2.0.0/16 --destination-addresses 10.1.0.0/16 10.2.0.0/16 --destination-ports 22`], ok: s => s.fws['fw-hub'] && s.fws['fw-hub'].rules.length > 0 },
    { t: 'スポーク1 に UDR を設定', d: '10.2.0.0/16 宛ての次ホップを Firewall (VirtualAppliance) にし、サブネットに関連付けます。', cmd: [`az network route-table create -g ${RG} -n rt-spoke1`, `az network route-table route create -g ${RG} --route-table-name rt-spoke1 -n to-spoke2 --address-prefix 10.2.0.0/16 --next-hop-type VirtualAppliance --next-hop-ip-address 10.0.100.4`, `az network vnet subnet update -g ${RG} --vnet-name vnet-spoke1 -n snet-app --route-table rt-spoke1`], ok: s => H.sub(s, 'vnet-spoke1', 'snet-app') && s.vnets['vnet-spoke1'].subnets['snet-app'].rt === 'rt-spoke1' && s.rts['rt-spoke1'].routes.length > 0 },
    { t: 'スポーク2 にも戻り用の UDR を設定', d: '片側だけだと<b>非対称ルーティング</b>になり、ステートフルな Firewall で破棄されます。', cmd: [`az network route-table create -g ${RG} -n rt-spoke2`, `az network route-table route create -g ${RG} --route-table-name rt-spoke2 -n to-spoke1 --address-prefix 10.1.0.0/16 --next-hop-type VirtualAppliance --next-hop-ip-address 10.0.100.4`, `az network vnet subnet update -g ${RG} --vnet-name vnet-spoke2 -n snet-app --route-table rt-spoke2`], ok: s => H.sub(s, 'vnet-spoke2', 'snet-app') && s.vnets['vnet-spoke2'].subnets['snet-app'].rt === 'rt-spoke2' && s.rts['rt-spoke2'].routes.length > 0 },
    { t: 'テストして失敗を観察する', d: 'Firewall は通過しますが、spoke2 側のピアリングで破棄されるはずです。メッセージを読んでみましょう。', cmd: [tc('vm-s1', 'vm-s2', 22, true)], ok: s => H.test(s, 'vm-s1', 'vm-s2', 22, false, 'FORWARDED') },
    { t: '「転送されたトラフィックを許可」を有効にする', d: 'スポーク側のピアリングで、ハブから転送されてくる (ハブ以外が送信元の) パケットを受け入れます。', cmd: [`az network vnet peering update -g ${RG} -n spoke1-to-hub --vnet-name vnet-spoke1 --set allowForwardedTraffic=true`, `az network vnet peering update -g ${RG} -n spoke2-to-hub --vnet-name vnet-spoke2 --set allowForwardedTraffic=true`], ok: s => ['vnet-spoke1', 'vnet-spoke2'].every(v => { const p = H.peer(s, v, 'vnet-hub'); return p && p.allowForwarded; }) },
    { t: 'SSH が Firewall 経由で通ることを確認', d: 'トポロジに経路が描かれます。', cmd: [tc('vm-s1', 'vm-s2', 22, true)], ok: s => H.test(s, 'vm-s1', 'vm-s2', 22, true) },
    { t: 'HTTP (80) は Firewall が拒否することを確認', d: '', cmd: [tc('vm-s1', 'vm-s2', 80, true)], ok: s => H.test(s, 'vm-s1', 'vm-s2', 80, false, 'FW_DENY') },
  ],
  tips: ['AzureFirewallSubnet は /26。強制トンネリングや Basic SKU では AzureFirewallManagementSubnet (/26) も必要。',
    'クラシック ルールの処理順は DNAT → ネットワーク → アプリケーション。Firewall Policy ではルール コレクション グループの優先度順に処理されます。',
    'Premium SKU の機能: TLS インスペクション、シグネチャ ベースの IDPS、URL フィルタリング、Web カテゴリ。',
    '同じプレフィックスなら UDR がシステム ルートより優先。ただし宛先の選択は常に最長一致が先です。',
    'Firewall や NVA を経由させるときは、往路・復路の両方に UDR を設定して対称にします。'],
},
{
  id: 'lab5', n: 5, title: 'プライベート DNS ゾーンで名前解決', domain: 'コア ネットワーク インフラ (DNS)', book: 'Azure ネットワークを支える技術', minutes: 15,
  intro: `<p>Azure 提供の DNS (168.63.129.16) は、<b>同じ VNet 内</b>の VM 名しか解決できません。VNet をまたいで名前を使うには<b>プライベート DNS ゾーン</b>を作り、VNet に<b>リンク</b>します。</p>
<p>リンクには「自動登録あり」と「解決のみ」があります。ハブ & スポーク環境 (ピアリング済み) で試しましょう。</p>`,
  pre: [...L3, ...PEER],
  steps: [
    { t: 'ホスト名だけで別の VNet の VM を引いてみる', d: 'vm-s1 から vm-hub という名前は解決できないはずです。', cmd: [tc('vm-s1', 'vm-hub', 22)], ok: s => H.test(s, 'vm-s1', 'vm-hub', null, false, 'DNS') },
    { t: 'プライベート DNS ゾーンを作る', d: '', cmd: [`az network private-dns zone create -g ${RG} -n contoso.internal`], ok: s => !!s.zones['contoso.internal'] },
    { t: 'ハブを「自動登録あり」でリンク', d: 'ハブの VM の A レコードが自動で登録されます。', cmd: [`az network private-dns link vnet create -g ${RG} -n link-hub --zone-name contoso.internal --virtual-network vnet-hub --registration-enabled true`, `az network private-dns record-set list -g ${RG} -z contoso.internal -o table`], ok: s => s.zones['contoso.internal'] && Object.values(s.zones['contoso.internal'].links).some(l => l.vnet === 'vnet-hub' && l.reg) },
    { t: 'スポーク1 から FQDN で引いてみる', d: 'まだスポーク1 はゾーンにリンクされていないので、解決できません。', cmd: [tc('vm-s1', 'vm-hub.contoso.internal', 22)], ok: s => H.test(s, 'vm-s1', 'vm-hub.contoso.internal', null, false, 'DNS') },
    { t: 'スポーク1 を「解決のみ」でリンク', d: '自動登録できるゾーンは VNet ごとに 1 つですが、解決用のリンクはいくつでも作れます。', cmd: [`az network private-dns link vnet create -g ${RG} -n link-spoke1 --zone-name contoso.internal --virtual-network vnet-spoke1 --registration-enabled false`], ok: s => s.zones['contoso.internal'] && Object.values(s.zones['contoso.internal'].links).some(l => l.vnet === 'vnet-spoke1') },
    { t: 'もう一度 FQDN でテスト', d: '', cmd: [tc('vm-s1', 'vm-hub.contoso.internal', 22)], ok: s => H.test(s, 'vm-s1', 'vm-hub.contoso.internal', null, true) },
    { t: '手動の A レコードを追加して使う', d: 'スポーク2 の VM に app という別名を付け、ハブから引きます。', cmd: [`az network private-dns record-set a add-record -g ${RG} -z contoso.internal -n app -a 10.2.1.4`, tc('vm-hub', 'app.contoso.internal', 22)], ok: s => H.test(s, 'vm-hub', 'app.contoso.internal', null, true) },
  ],
  tips: ['自動登録が有効なリンクは VNet あたり 1 ゾーンまで。解決のみのリンクは複数可。',
    'オンプレミスから Azure のプライベート DNS ゾーンを引くには Azure DNS Private Resolver の受信エンドポイント、Azure からオンプレミスを引くには送信エンドポイント + 転送ルールセットを使います。',
    'プライベート エンドポイントでは privatelink.blob.core.windows.net などの privatelink ゾーンを VNet にリンクします。',
    'カスタム DNS サーバーを VNet に設定した場合、Azure の名前を引くにはそのサーバーから 168.63.129.16 へ転送します。'],
},
{
  id: 'lab6', n: 6, title: 'NAT Gateway と Azure Bastion', domain: 'プライベート アクセス / 送信接続', book: 'Azure ネットワーク サービス', minutes: 15,
  intro: `<p>VM にパブリック IP を付けずに、<b>インターネットへの送信</b>と<b>管理用のリモート接続</b>を実現します。</p>
<p>Azure の「既定の送信アクセス」は廃止に向かっており、新しいサブネットは既定で<b>プライベート サブネット</b>になります。このシミュレーターでも既定の送信アクセスはない前提です。送信は <b>NAT Gateway</b>、受信の管理接続は <b>Azure Bastion</b> で用意しましょう。</p>`,
  pre: [`az group create -n ${RG} -l japaneast`, `az network vnet create -g ${RG} -n vnet-app --address-prefixes 10.20.0.0/16 --subnet-name snet-app --subnet-prefixes 10.20.1.0/24`, vmc('vm-app', 'vnet-app', 'snet-app')],
  steps: [
    { t: 'インターネットへ出られないことを確認', d: 'パブリック IP も NAT Gateway もない VM です。', cmd: [tc('vm-app', 'www.microsoft.com', 443)], ok: s => H.test(s, 'vm-app', 'www.microsoft.com', null, false, 'NO_OUTBOUND') },
    { t: 'NAT Gateway を作る', d: 'Standard SKU のパブリック IP を割り当てます。', cmd: [`az network public-ip create -g ${RG} -n pip-nat --sku Standard`, `az network nat gateway create -g ${RG} -n natgw --public-ip-addresses pip-nat --idle-timeout 4`], ok: s => !!s.nats.natgw },
    { t: 'サブネットに関連付ける', d: '', cmd: [`az network vnet subnet update -g ${RG} --vnet-name vnet-app -n snet-app --nat-gateway natgw`], ok: s => H.sub(s, 'vnet-app', 'snet-app') && !!s.vnets['vnet-app'].subnets['snet-app'].nat },
    { t: 'もう一度テスト', d: 'SNAT に使われる IP を確認しましょう。', cmd: [tc('vm-app', 'www.microsoft.com', 443)], ok: s => H.test(s, 'vm-app', 'www.microsoft.com', null, true) },
    { t: 'AzureBastionSubnet と Bastion を作る', d: 'サブネットは /26 以上。ネイティブ クライアント (az network bastion ssh) を使うため Standard SKU でトンネリングを有効にします。', cmd: [`az network vnet subnet create -g ${RG} --vnet-name vnet-app -n AzureBastionSubnet --address-prefixes 10.20.255.0/26`, `az network public-ip create -g ${RG} -n pip-bastion --sku Standard`, `az network bastion create -g ${RG} -n bastion-app --vnet-name vnet-app --public-ip-address pip-bastion --sku Standard --enable-tunneling true`], ok: s => !!s.bastions['bastion-app'] && s.bastions['bastion-app'].tunneling },
    { t: 'Bastion 経由で SSH する', d: '実環境では <code>az extension add -n bastion</code> が必要です。', cmd: [`az network bastion ssh -g ${RG} -n bastion-app --target-resource-id $(az vm show -g ${RG} -n vm-app --query id -o tsv) --auth-type ssh-key --username azureuser --ssh-key ~/.ssh/id_rsa`], ok: s => H.ran(s, 'network bastion ssh') },
  ],
  tips: ['送信の優先順位: NAT Gateway > インスタンス レベルのパブリック IP > Load Balancer の送信規則。',
    'NAT Gateway: パブリック IP は最大 16 個、IP あたり 64,512 SNAT ポート。サブネット単位で関連付け、受信は扱いません。',
    'Bastion の SKU: Developer / Basic / Standard / Premium。ネイティブ クライアント、IP ベース接続、スケール ユニット変更は Standard 以上。',
    'AzureBastionSubnet は /26 以上。NSG を付ける場合は GatewayManager からの 443 受信や VNet への 22/3389 送信などの必須規則が必要です。'],
},
{
  id: 'lab7', n: 7, title: 'サイト間 VPN とゲートウェイ転送', domain: 'ハイブリッド ネットワーク', book: 'シナリオ別ユースケース / Azure ランディング ゾーン', minutes: 20,
  intro: `<p>オンプレミス (192.168.0.0/16) とハブを<b>サイト間 VPN</b> で接続し、スポークからもハブのゲートウェイを使ってオンプレミスに届くようにします。</p>
<p>ポイントは、ハブ側ピアリングの<b>ゲートウェイ転送を許可</b>と、スポーク側の<b>リモート ゲートウェイを使用</b>の組み合わせです。</p>`,
  pre: [`az group create -n ${RG} -l japaneast`, L3[1], L3[2], vmc('vm-s1', 'vnet-spoke1', 'snet-app')],
  steps: [
    { t: 'GatewaySubnet を作る', d: '名前は正確に <code>GatewaySubnet</code>。/27 以上が推奨です。', cmd: [`az network vnet subnet create -g ${RG} --vnet-name vnet-hub -n GatewaySubnet --address-prefixes 10.0.255.0/27`], ok: s => !!H.sub(s, 'vnet-hub', 'GatewaySubnet') },
    { t: 'VPN ゲートウェイを作る', d: 'RouteBased・VpnGw1。実環境では 30〜45 分かかります。', cmd: [`az network public-ip create -g ${RG} -n pip-vpngw --sku Standard`, `az network vnet-gateway create -g ${RG} -n vpngw-hub --vnet vnet-hub --public-ip-addresses pip-vpngw --gateway-type Vpn --vpn-type RouteBased --sku VpnGw1 --no-wait`], ok: s => !!s.gws['vpngw-hub'] },
    { t: 'オンプレミスを表すローカル ネットワーク ゲートウェイを作る', d: 'オンプレミス側 VPN 装置のパブリック IP と、オンプレミスのアドレス範囲を登録します。', cmd: [`az network local-gateway create -g ${RG} -n lng-onprem --gateway-ip-address 203.0.113.10 --local-address-prefixes 192.168.0.0/16`], ok: s => !!s.lngs['lng-onprem'] },
    { t: 'サイト間接続を作る', d: '事前共有キー (PSK) はオンプレミス側の装置と同じ値にします。', cmd: [`az network vpn-connection create -g ${RG} -n cn-onprem --vnet-gateway1 vpngw-hub --local-gateway2 lng-onprem --shared-key 'Az700Lab!Key'`], ok: s => !!s.conns['cn-onprem'] },
    { t: 'ゲートウェイ転送付きでピアリングする', d: 'ハブ側で allow-gateway-transit、スポーク側で use-remote-gateways を指定します。', cmd: [`az network vnet peering create -g ${RG} -n hub-to-spoke1 --vnet-name vnet-hub --remote-vnet vnet-spoke1 --allow-vnet-access --allow-gateway-transit`, `az network vnet peering create -g ${RG} -n spoke1-to-hub --vnet-name vnet-spoke1 --remote-vnet vnet-hub --allow-vnet-access --use-remote-gateways`], ok: s => { const a = H.peer(s, 'vnet-hub', 'vnet-spoke1'), b = H.peer(s, 'vnet-spoke1', 'vnet-hub'); return a && b && a.allowGwTransit && b.useRemoteGw; } },
    { t: 'スポークのルートを確認', d: '192.168.0.0/16 が VirtualNetworkGateway として学習され、既定の None ルートを上書きしています。', cmd: [`az network nic show-effective-route-table -g ${RG} -n vm-s1VMNic -o table`], ok: s => H.ran(s, 'network nic show-effective-route-table') },
    { t: 'スポークからオンプレミスへ接続', d: '', cmd: [tc('vm-s1', '192.168.10.10', 3389)], ok: s => H.test(s, 'vm-s1', '192.168.10.10', null, true) },
  ],
  tips: ['GatewaySubnet は /27 以上推奨。NSG の関連付けはサポートされず、0.0.0.0/0 を Internet 以外に向ける UDR も避けます。',
    'P2S (ポイント対サイト) と複数サイト接続には RouteBased が必要。Basic SKU は BGP・IKEv2 P2S などに制限があります。',
    'Azure VPN Gateway の既定の BGP ASN は 65515。アクティブ/アクティブ構成ではパブリック IP を 2 つ使います。',
    'ExpressRoute: プライベート ピアリング (VNet 向け) と Microsoft ピアリング (Microsoft 365・パブリック サービス向け)。Global Reach でオンプレミス拠点同士を接続。',
    'スポークのルート テーブルで「ゲートウェイのルートを伝達する」を無効にすると、BGP で学習したオンプレミスのルートがそのサブネットに入らなくなります。'],
},{
  id: 'lab8', n: 8, title: 'Azure Load Balancer で Web サーバーを冗長化', domain: 'アプリケーション配信 (負荷分散)', book: 'Azure ネットワーク サービス / シナリオ別ユースケース', minutes: 20,
  intro: `<p><b>Azure Load Balancer</b> は L4 (TCP/UDP) の負荷分散サービスです。フロントエンド IP に届いた通信を、<b>負荷分散規則</b>に従って<b>バックエンド プール</b>の VM に振り分けます。転送先は<b>正常性プローブ</b>で正常と判定された VM だけです。</p>
<p>2 台の Web サーバーの前にパブリック ロード バランサー (Standard) を置きます。途中で 2 回失敗するので、それぞれの原因を確かめましょう。前提環境では Web サブネットに、既定の規則だけを持つ NSG <code>nsg-web</code> が関連付けてあります。</p>`,
  pre: [`az group create -n ${RG} -l japaneast`, `az network vnet create -g ${RG} -n vnet-lb --address-prefixes 10.40.0.0/16 --subnet-name snet-web --subnet-prefixes 10.40.1.0/24`,
    `az network nsg create -g ${RG} -n nsg-web`, `az network vnet subnet update -g ${RG} --vnet-name vnet-lb -n snet-web --network-security-group nsg-web`,
    vmc('vm-web1', 'vnet-lb', 'snet-web'), vmc('vm-web2', 'vnet-lb', 'snet-web')],
  steps: [
    { t: 'パブリック IP とロード バランサーを作る', d: 'SKU は Standard (Basic は廃止済み)。フロントエンド IP 構成とバックエンド プールも同時に作ります。', cmd: [`az network public-ip create -g ${RG} -n pip-lb --sku Standard`, `az network lb create -g ${RG} -n lb-web --sku Standard --public-ip-address pip-lb --frontend-ip-name fe-web --backend-pool-name pool-web`], ok: s => !!s.lbs && !!s.lbs['lb-web'] },
    { t: '正常性プローブを作る', d: 'HTTP で / を 5 秒ごとに確認します。200 が返らない VM には振り分けません。', cmd: [`az network lb probe create -g ${RG} --lb-name lb-web -n probe-http --protocol Http --port 80 --path /`], ok: s => s.lbs && s.lbs['lb-web'] && !!s.lbs['lb-web'].probes['probe-http'] },
    { t: '負荷分散規則を作る', d: 'フロントエンドの 80/TCP をバックエンドの 80/TCP へ。送信 SNAT は無効にしておくのが推奨です。', cmd: [`az network lb rule create -g ${RG} --lb-name lb-web -n rule-http --protocol Tcp --frontend-port 80 --backend-port 80 --frontend-ip-name fe-web --backend-pool-name pool-web --probe-name probe-http --disable-outbound-snat true`], ok: s => s.lbs && s.lbs['lb-web'] && s.lbs['lb-web'].rules.length > 0 },
    { t: '2 台の NIC をバックエンド プールに追加', d: 'NIC の IP 構成 (az vm create では ipconfig + VM 名) をプールに入れます。', cmd: [`az network nic ip-config address-pool add -g ${RG} --nic-name vm-web1VMNic --ip-config-name ipconfigvm-web1 --lb-name lb-web --address-pool pool-web`, `az network nic ip-config address-pool add -g ${RG} --nic-name vm-web2VMNic --ip-config-name ipconfigvm-web2 --lb-name lb-web --address-pool pool-web`], ok: s => s.lbs && s.lbs['lb-web'] && (s.lbs['lb-web'].pools['pool-web'] || []).length >= 2 },
    { t: 'アクセスして失敗を観察する (1 回目)', d: 'curl はインターネット上のクライアントから送られます。まだ VM で Web サーバーが動いていないので、プローブが失敗するはずです。', cmd: [curlTo('pip-lb')], ok: s => web(s, false, 'LB_NOHEALTHY') },
    { t: '両方の VM に nginx を入れる', d: 'Run Command で VM の中でスクリプトを実行します。応答に VM 名が出るよう index.html も書き換えます。', cmd: [nginx('vm-web1', 'vm-web1'), nginx('vm-web2', 'vm-web2')], ok: s => ['vm-web1', 'vm-web2'].every(v => s.vms[v] && s.vms[v].apps && s.vms[v].apps[80]) },
    { t: 'アクセスして失敗を観察する (2 回目)', d: 'プローブは成功するようになりました。それでも届かない理由は NSG です。メッセージを読んでみましょう。', cmd: [curlTo('pip-lb')], ok: s => web(s, false, 'NSG_IN') },
    { t: 'インターネットからの HTTP を NSG で許可', d: 'Standard のロード バランサーとパブリック IP は「既定で閉じている」設計です。受信させたい通信は NSG で明示的に許可します。', cmd: [`az network nsg rule create -g ${RG} --nsg-name nsg-web -n Allow-HTTP-Internet --priority 100 --direction Inbound --access Allow --protocol Tcp --source-address-prefixes Internet --destination-port-ranges 80`], ok: s => s.nsgs['nsg-web'] && s.nsgs['nsg-web'].rules.some(r => r.access === 'Allow' && r.ports.includes('80')) },
    { t: '何回かアクセスして振り分けを確認', d: '送信元ポートが変わるたびに 5 タプル ハッシュで振り分け先が決まります。2 台の両方から応答が来れば完了です。', cmd: [curlTo('pip-lb'), curlTo('pip-lb'), curlTo('pip-lb')], ok: s => new Set(s.tests.filter(t => t.src === 'internet' && t.ok && t.via === 'lb-web').map(t => t.dstVm)).size >= 2 },
  ],
  tips: ['Load Balancer は L4。HTTP のパスやホスト名では振り分けられません (それは Application Gateway / Front Door)。',
    '既定の分散モードは 5 タプル ハッシュ (送信元 IP・送信元ポート・宛先 IP・宛先ポート・プロトコル)。セッション維持が必要なら「クライアント IP」(2 タプル) や「クライアント IP とプロトコル」(3 タプル) を選びます。',
    '正常性プローブは 168.63.129.16 (AzureLoadBalancer タグ) から届きます。既定の NSG 規則 AllowAzureLoadBalancerInBound で許可されています。',
    'Standard SKU は既定で閉じており、NSG で明示的に許可します。バックエンド プールのメンバーは 1 つの VNet 内に限られます。',
    'HA ポート (プロトコル All・ポート 0) は内部ロード バランサー専用。NVA の冗長化に使います。',
    '送信接続はロード バランサーの送信規則か NAT Gateway で明示的に構成します (NAT Gateway が優先)。'],
},
{
  id: 'lab9', n: 9, title: 'Application Gateway でパス ベース ルーティング', domain: 'アプリケーション配信 (L7)', book: 'Azure ネットワーク サービス / シナリオ別ユースケース', minutes: 20,
  intro: `<p><b>Application Gateway</b> は L7 (HTTP/HTTPS) のロード バランサーです。URL のパスやホスト名を見て振り分け先を変えたり、TLS を終端したり、WAF で攻撃を防いだりできます。</p>
<p>通常のページは <code>vm-web1</code>、<code>/images/*</code> は画像サーバー 2 台に振り分けます。3 台の VM には nginx が入った状態から始めます。</p>`,
  pre: [`az group create -n ${RG} -l japaneast`, `az network vnet create -g ${RG} -n vnet-app --address-prefixes 10.30.0.0/16 --subnet-name snet-web --subnet-prefixes 10.30.1.0/24`,
    vmc('vm-web1', 'vnet-app', 'snet-web'), vmc('vm-img1', 'vnet-app', 'snet-web'), vmc('vm-img2', 'vnet-app', 'snet-web'),
    nginx('vm-web1', 'web-page-from-vm-web1'), nginx('vm-img1', 'image-from-vm-img1'), nginx('vm-img2', 'image-from-vm-img2')],
  steps: [
    { t: 'Application Gateway 専用のサブネットを作る', d: 'ほかのリソースは置けません。v2 では /24 が推奨です。', cmd: [`az network vnet subnet create -g ${RG} --vnet-name vnet-app -n snet-appgw --address-prefixes 10.30.0.0/24`], ok: s => !!H.sub(s, 'vnet-app', 'snet-appgw') },
    { t: 'Application Gateway を作る', d: 'Standard_v2 で、既定のバックエンド プールに vm-web1 (10.30.1.4) を入れます。v2 ではルールの優先度 (--priority) が必須です。', cmd: [`az network public-ip create -g ${RG} -n pip-agw --sku Standard`, `az network application-gateway create -g ${RG} -n agw-web --sku Standard_v2 --capacity 2 --vnet-name vnet-app --subnet snet-appgw --public-ip-address pip-agw --frontend-port 80 --http-settings-port 80 --servers 10.30.1.4 --priority 100`], ok: s => s.agws && !!s.agws['agw-web'] },
    { t: 'バックエンドの正常性を確認', d: '', cmd: [`az network application-gateway show-backend-health -g ${RG} -n agw-web -o table`], ok: s => H.ran(s, 'network application-gateway show-backend-health') },
    { t: 'トップ ページにアクセス', d: 'すべての要求が vm-web1 に届きます。', cmd: [curlTo('pip-agw', '/')], ok: s => web(s, true, null, t => t.dstVm === 'vm-web1') },
    { t: '画像サーバー用のバックエンド プールを作る', d: '', cmd: [`az network application-gateway address-pool create -g ${RG} --gateway-name agw-web -n pool-images --servers 10.30.1.5 10.30.1.6`], ok: s => s.agws && s.agws['agw-web'] && !!s.agws['agw-web'].pools['pool-images'] },
    { t: 'URL パス マップを作る', d: '/images/* は pool-images、それ以外は既定のプールへ。', cmd: [`az network application-gateway url-path-map create -g ${RG} --gateway-name agw-web -n path-map --paths "/images/*" --address-pool pool-images --default-address-pool appGatewayBackendPool --http-settings appGatewayBackendHttpSettings --default-http-settings appGatewayBackendHttpSettings --rule-name images`], ok: s => s.agws && s.agws['agw-web'] && !!s.agws['agw-web'].pathMaps['path-map'] },
    { t: 'ルールをパス ベースに切り替える', d: 'パス マップは作るだけでは使われません。要求ルーティング規則の種類を変更します。', cmd: [`az network application-gateway rule update -g ${RG} --gateway-name agw-web -n rule1 --rule-type PathBasedRouting --url-path-map path-map`], ok: s => s.agws && s.agws['agw-web'] && s.agws['agw-web'].rules[0].type === 'PathBasedRouting' },
    { t: '/images/ にアクセスする', d: '何回か実行すると、画像サーバー 2 台にラウンド ロビンで振り分けられます。', cmd: [curlTo('pip-agw', '/images/logo.png'), curlTo('pip-agw', '/images/logo.png')], ok: s => web(s, true, null, t => /^\/images\//.test(t.path) && /^vm-img/.test(t.dstVm)) },
    { t: 'トップ ページは引き続き vm-web1', d: 'パスに一致しない要求は既定のプールに行きます。', cmd: [curlTo('pip-agw', '/about.html')], ok: s => web(s, true, null, t => t.path === '/about.html' && t.dstVm === 'vm-web1') },
  ],
  tips: ['Application Gateway v2 は専用サブネットが必要 (/24 推奨)。サブネットに NSG を付ける場合は GatewayManager からの 65200-65535 の受信を許可します。',
    'ルーティング: パス ベース (/images/* など) とマルチサイト (ホスト名ごとのリスナー)。v2 ではルールの優先度が必須。',
    'バックエンドに届く通信の送信元は Application Gateway のプライベート IP です。バックエンドの NSG ではインターネットではなく Application Gateway のサブネットを許可します。',
    'TLS 終端・エンド ツー エンド TLS・Cookie ベースのセッション アフィニティ・接続ドレインに対応。WAF は WAF_v2 SKU + WAF ポリシーで有効にします (OWASP コア ルール セット)。',
    'グローバルに配信するなら Azure Front Door、DNS で振り分けるなら Traffic Manager。リージョン内の HTTP は Application Gateway です。'],
},
];

root.Labs = { list: LABS, H };
})(typeof window !== 'undefined' ? window : globalThis);
