import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.HOSTDECK_DATA = mkdtempSync(path.join(os.tmpdir(), 'hostdeck-test-'));
const { buildRules, allocateAddress } = await import('../server/network.js');
const { findAlpineImages, findCentosImages, parseChecksum } = await import('../server/images.js');
const { siteConfig } = await import('../server/webserver.js');
const { assertDomainFree, toRow } = await import('../server/sites.js');
const { composeSpec } = await import('../server/apps.js');
const { isOpen, parseRules, replaceBlock } = await import('../server/security.js');
const { parseDomstats, userData } = await import('../server/engines/qemu.js');
const { rates } = await import('../server/vps.js');
const { parseCpu, parseNetwork } = await import('../server/telemetry.js');
const { get, insert, update } = await import('../server/db.js');
const { authorize, mine, owns } = await import('../server/access.js');
const { assertQuota } = await import('../server/quota.js');
const { summarize } = await import('../server/sites.js');
const { editProperties, heapSize, javaTag, parseProperties } = await import('../server/minecraft.js');
const { exclusive } = await import('../server/lib/util.js');
const { randomPassword } = await import('../web/src/lib/format.js');

const site = { id: 1, domain: 'example.com', type: 'static', ssl: 'auto', www: 1, target: '', port: null, redirects: '[]' };

test('port forwards become DNAT rules', () => {
  const rules = buildRules([{ proto: 'tcp', host_port: 22000, guest_port: 22, ip: '10.77.0.10' }]);
  assert.match(rules, /-A HOSTDECK-DNAT -p tcp --dport 22000 -j DNAT --to-destination 10\.77\.0\.10:22/);
  assert.equal(rules.match(/^COMMIT$/gm).length, 2);
});

test('addresses are unique and MACs are valid', () => {
  const first = allocateAddress('lxc');
  assert.deepEqual(first, { ip: '10.77.0.10', mac: '52:54:00:4d:00:0a' });
  insert('vps', { name: 'a', engine: 'lxc', os: 'alpine', vcpus: 1, memory_mb: 128, disk_gb: 1, ...first, created: 1 });
  assert.equal(allocateAddress('qemu').ip, '10.77.0.11');
  assert.equal(allocateAddress('docker').ip, '10.77.1.10');
});

test('checksum files of all publishers are understood', () => {
  const sha = 'a'.repeat(64);
  assert.equal(parseChecksum(`${'b'.repeat(64)} *other.img\n${sha} *x.img\n`, 'x.img', 'sha256'), sha);
  assert.equal(parseChecksum(`# x.img: 1 bytes\nSHA256 (x.img) = ${sha}\n`, 'x.img', 'sha256'), sha);
  assert.equal(parseChecksum('c'.repeat(128), 'x.img', 'sha512'), 'c'.repeat(128));
  assert.equal(parseChecksum('', 'x.img', 'sha256'), null);
  assert.equal(parseChecksum(`${sha} a\n${sha} b`, 'x.img', 'sha256'), null);
});

test('the newest Alpine point release wins', () => {
  const html = ['3.23.2', '3.23.10', '3.23.9'].map((v) => `<a href="nocloud_alpine-${v}-x86_64-bios-cloudinit-r0.qcow2">`).join('')
    + '<a href="nocloud_alpine-3.23.11-aarch64-uefi-cloudinit-r0.qcow2"><a href="nocloud_alpine-3.23.11-x86_64-bios-tiny-r0.qcow2">';
  assert.equal(findAlpineImages(html)[0], 'nocloud_alpine-3.23.10-x86_64-bios-cloudinit-r0.qcow2');
});

test('the newest dated CentOS image wins and checksum files are ignored', () => {
  const html = ['20260630.0', '20260728.1'].map((v) => `<a href="CentOS-Stream-GenericCloud-x86_64-10-${v}.x86_64.qcow2"><a href="CentOS-Stream-GenericCloud-x86_64-10-${v}.x86_64.qcow2.SHA256SUM">`).join('');
  assert.deepEqual(findCentosImages(html), ['20260728.1', '20260630.0'].map((v) => `CentOS-Stream-GenericCloud-x86_64-10-${v}.x86_64.qcow2`));
});

test('site configs contain the right directives', () => {
  assert.match(siteConfig(site, 'me@example.com'), /tls me@example\.com[\s\S]*root \* \/srv\/www\/example\.com\/public/);
  assert.match(siteConfig({ ...site, ssl: 'off' }, ''), /http:\/\/example\.com \{/);
  assert.match(siteConfig({ ...site, type: 'proxy', target: '10.77.0.10:3000' }, ''), /reverse_proxy 10\.77\.0\.10:3000/);
});

test('site input cannot smuggle directives into the config', async () => {
  const base = { type: 'static' };
  for (const from of ['/a b', '/a\n}', '/{env.X}', 'no-slash']) {
    await assert.rejects(toRow({ ...base, redirects: [{ from, to: '/', code: 301 }] }));
  }
  for (const to of ['', '/x y', 'javascript:alert(1)', 'https://a.b/{x}', '//evil"']) {
    await assert.rejects(toRow({ ...base, redirects: [{ from: '/a', to, code: 301 }] }));
  }
  await assert.rejects(toRow({ type: 'proxy', target: 'x:1\nrespond' }));
  await assert.rejects(toRow({ type: 'redirect', target: '/local' }));
  assert.equal((await toRow({ type: 'proxy', target: ' 10.77.0.10:80 ' })).target, '10.77.0.10:80');
});

test('a domain can only be used once, including its www form', () => {
  insert('sites', { domain: 'taken.com', type: 'static', created: 1 });
  assert.throws(() => assertDomainFree('taken.com'));
  assert.throws(() => assertDomainFree('www.taken.com'));
  assertDomainFree('shop.taken.com');
});

test('compose files keep dollar signs literal and only expose domain-less apps', () => {
  const spec = { port: 80, volumes: ['data'], services: { web: { image: 'x', command: ['sh', '-c', 'echo $A'] } } };
  const priv = composeSpec({ public: 0, port: 20000 }, spec);
  assert.equal(priv.services.web.command[2], 'echo $$A');
  assert.deepEqual(priv.services.web.ports, ['127.0.0.1:20000:80']);
  assert.deepEqual(composeSpec({ public: 1, port: 20000 }, spec).services.web.ports, ['0.0.0.0:20000:80']);
});

test('firewall rules are parsed and lock-outs are detected', () => {
  const rules = parseRules("Added user rules (see 'ufw status' for running firewall):\nufw allow 22/tcp comment 'SSH'\nufw allow from 1.2.3.4 to any port 8443 proto tcp\nufw allow 3000:3010/tcp\n");
  assert.deepEqual(rules[0], { spec: 'allow 22/tcp', comment: 'SSH', action: 'allow', port: '22', proto: 'tcp', from: 'any' });
  assert.equal(rules[1].from, '1.2.3.4');
  assert.ok(isOpen(rules, 22) && isOpen(rules, 3005));
  assert.ok(!isOpen(rules, 8443));
});

test('only the managed block of authorized_keys changes', () => {
  const once = replaceBlock('ssh-rsa MINE\n', ['ssh-ed25519 A']);
  assert.match(once, /^ssh-rsa MINE\n# BEGIN/);
  assert.equal(replaceBlock(once, ['ssh-ed25519 A']), once);
  assert.equal(replaceBlock(once, []), 'ssh-rsa MINE\n');
});

test('VM user data never contains a plain password', () => {
  const text = userData({ name: 'vm' }, { passwordHash: '$6$abc', sshKeys: ['ssh-ed25519 A'] });
  assert.ok(text.startsWith('#cloud-config\n'));
  const data = JSON.parse(text.slice(text.indexOf('{')));
  assert.equal(data.users[0].hashed_passwd, '$6$abc');
});

test('libvirt and /proc output is parsed', () => {
  const d = parseDomstats("Domain: 'hd-a'\n  state.state=1\n  cpu.time=5\n\nDomain: 'hd-b'\n  state.state=5\n");
  assert.equal(d.get('hd-a')['cpu.time'], '5');
  assert.equal(d.get('hd-b')['state.state'], '5');
  assert.deepEqual(parseCpu('cpu  1 2 3 4 5 6 7 8 9 10\n'), { idle: 9, total: 36 });
  assert.deepEqual(parseNetwork('h\nh\n eth0: 10 0 0 0 0 0 0 0 20 0\n br0: 5 0 0 0 0 0 0 0 5 0\n'), { rx: 10, tx: 20 });
});

test('rates survive counter resets', () => {
  const before = { at: 0, cpuNs: 0, rx: 100, tx: 0 };
  assert.deepEqual(rates({ at: 1000, cpuNs: 1e9, rx: 50, tx: 500 }, before, 2), { cpu: 50, rxRate: 0, txRate: 500 });
  assert.equal(rates({ at: 1000, cpuNs: 1e9, rx: 0, tx: 0 }, undefined, 1).cpu, 0);
});

test('one operation at a time per VPS', async () => {
  let release;
  const first = exclusive('k', 'Backup', () => new Promise((r) => { release = r; }));
  await assert.rejects(exclusive('k', 'Stop', async () => {}), /Backup/);
  release();
  await first;
  await exclusive('k', 'Stop', async () => {});
});

test('browser passwords have the requested length', () => {
  for (let i = 0; i < 50; i++) assert.match(randomPassword(18), /^[A-Za-z2-9]{18}$/);
});

/* ---------- Customers ---------- */

const admin = { session: { role: 'admin', user_id: 1 } };
const plan = get("SELECT * FROM plans WHERE name = 'Titanium'");
const customer = (name, planId) => insert('users', { username: name, email: `${name}@example.com`, password: 'x', role: 'customer', plan_id: planId, created: 1 });
const request = (userId, method, url, params = {}) => ({ session: { role: 'customer', user_id: userId }, method, routeOptions: { url }, params });

test('customers reach only allowed routes and their own rows', () => {
  const [ann, ben] = [customer('ann', plan.id), customer('ben', plan.id)];
  const id = insert('databases', { user_id: ann, engine: 'mysql', name: 'shop', username: 'shop', created: 1 });
  authorize(request(ann, 'POST', '/api/databases/:id/password', { id }));
  assert.throws(() => authorize(request(ben, 'POST', '/api/databases/:id/password', { id })), { statusCode: 404 });
  for (const url of ['/api/files', '/api/users', '/api/settings', '/api/firewall', '/api/host', '/api/some-new-route']) {
    assert.throws(() => authorize(request(ann, 'GET', url)), { statusCode: 403 });
  }
  authorize({ ...admin, method: 'GET', routeOptions: { url: '/api/files' }, params: {} });
  assert.equal(owns({ role: 'customer', user_id: ann }, 'databases', '1 OR 1=1'), false);
  assert.deepEqual(mine(request(ann), [{ user_id: null }, { user_id: ben }, { user_id: ann }]), [{ user_id: ann }]);
});

test('plans limit what a customer can create', () => {
  const eve = customer('eve', null);
  assert.throws(() => assertQuota(eve, { sites: 1 }), /no plan/);
  update('users', eve, { plan_id: plan.id });
  assertQuota(eve, { vps: 1, vcpus: plan.vcpus, memoryMb: plan.memory_mb, diskGb: plan.disk_gb });
  assert.throws(() => assertQuota(eve, { vps: 1, memoryMb: plan.memory_mb + 1 }), /memory/);
  insert('minecraft', { user_id: eve, name: 'mc', type: 'paper', version: '1', java: 21, vcpus: plan.vcpus, memory_mb: 1024, disk_gb: 5, port: 25565, created: 1 });
  assert.throws(() => assertQuota(eve, { vps: 1, vcpus: 1 }), /CPU cores/);
  assert.throws(() => assertQuota(eve, { minecraft: 1 }), /Minecraft/);
  assertQuota(null, { vps: 1000 }); // the administrator has no limits
});

test('customers cannot take subdomains of other people or proxy to the panel', async () => {
  const max = customer('max', plan.id);
  insert('sites', { domain: 'taken.test', type: 'static', ssl: 'off', www: 0, target: '', redirects: '[]', created: 1 });
  assert.throws(() => assertDomainFree('mail.taken.test', max), { statusCode: 409 });
  for (const target of ['127.0.0.1:8443', '10.77.0.99:80', 'localhost:3306']) await assert.rejects(toRow({ type: 'proxy', target }, {}, max), /private address/);
});

/* ---------- Minecraft ---------- */

test('server.properties keeps comments and unknown keys and cannot be broken by values', () => {
  const text = '#Minecraft\npvp=true\nmotd=Old\ncustom=1\n';
  const next = editProperties(text, { motd: 'Grüße\nop-permission-level=4', 'max-players': 5 });
  assert.match(next, /^#Minecraft$/m);
  assert.equal(parseProperties(next).custom, '1');
  assert.equal(parseProperties(next).motd, 'Grüße op-permission-level=4');
  assert.equal(parseProperties(next)['max-players'], '5');
  assert.equal(parseProperties(next)['op-permission-level'], undefined);
});

test('Java leaves room in the memory limit', () => {
  assert.equal(heapSize(4096), 3072);
  assert.ok(heapSize(1024) < 700);
  assert.deepEqual([8, 16, 21, 22].map(javaTag), [8, 17, 21, 25]);
});

test('visits are counted per hour', () => {
  const now = Date.UTC(2026, 0, 2, 12, 30);
  const line = (minutes, uri, status, ip) => JSON.stringify({ ts: now / 1000 - minutes * 60, size: 10, status, request: { method: 'GET', uri, client_ip: ip } });
  const s = summarize([line(1, '/a?x=1', 200, '1.1.1.1'), line(2, '/a', 500, '1.1.1.1'), line(90, '/b', 200, '2.2.2.2'), line(60 * 30, '/old', 200, '3.3.3.3'), 'broken'], now);
  assert.deepEqual([s.requests, s.visitors, s.errors, s.bytes], [3, 2, 1, 30]);
  assert.deepEqual(s.pages[0], { page: '/a', count: 2 });
  assert.equal(s.hours.at(-1).visits, 2);
});
