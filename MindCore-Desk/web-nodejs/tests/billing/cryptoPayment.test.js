'use strict';
/* node --test tests/billing/  — mocked explorers, in-memory SQLite, no network, no real payments */
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const addr = require('../../services/cryptoAddress');
const pay = require('../../services/cryptoPaymentService');

const OUR = {
    btc: 'bc1qj0rsjcek22nuxrjlm8yajp7lm5rl37235yvzxk',
    ltc: 'ltc1qg0e63gvgxxx0yz3n246ap374ad279rauk0wvqp',
    tron: 'TP5xpj5MQo5NPecyt7Cm9Q6vQAWFCYNrdX',
    eth: '0x12dD49d2e08C83dfE86E0CB87eE467af9F8245C0',
};
const OTHER_BTC = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const USDT_ERC20 = '0xdac17f958d2ee523a2206206994597c13d831ec7';
const USDC_ERC20 = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const pad = (hex) => '0x' + hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');

let clock = Date.parse('2026-12-01T18:00:00Z');
let routes = {};
const activations = [];
let settingsBlob = null;

function mockHttp() {
    const handle = async (key) => {
        for (const [k, v] of Object.entries(routes)) {
            if (key.includes(k)) {
                const r = typeof v === 'function' ? v(key) : v;
                if (r && r.__notFound) { const e = new Error('not found'); e.notFound = true; throw e; }
                if (r && r.__error) throw new Error(r.__error);
                return JSON.parse(JSON.stringify(r));
            }
        }
        const e = new Error('not found: ' + key); e.notFound = true; throw e;
    };
    return {
        getJson: (url) => handle('GET ' + url),
        postJson: (url, body) => handle('POST ' + url + ' ' + JSON.stringify(body)),
    };
}

const PLANS = [
    { id: 'starter', name: 'Starter', price_monthly: 29, price_yearly: 290, active: true },
    { id: 'business', name: 'Business', price_monthly: 49, price_yearly: 490, active: true },
];
const ADDONS = [{ id: 'extra_seat', name: 'Extra seat', price_monthly: 10, price_yearly: 100, stacks_on: ['starter', 'business'], active: true }];

function setup() {
    routes = {
        'api.coingecko.com': { bitcoin: { usd: 60000 }, litecoin: { usd: 40 } },
    };
    activations.length = 0;
    settingsBlob = null;
    pay.setTestHooks({
        sqlite: new Database(':memory:'),
        http: mockHttp(),
        now: () => clock,
        activate: async (inv) => { activations.push(inv); },
        settingsStore: { get: () => settingsBlob, set: (v) => { settingsBlob = v; } },
        subs: {
            getPlans: async () => PLANS,
            getAddons: async () => ADDONS,
            quoteAddon: (a, q, iv) => ({ price: (iv === 'yearly' ? a.price_yearly : a.price_monthly) * q }),
        },
    });
}

const ACCOUNT = { id: 'acct1', user_id: 7, plan_id: 'starter', status: 'trial' };
const ACCOUNT2 = { id: 'acct2', user_id: 8, plan_id: 'starter', status: 'trial' };
const hex64 = (c) => c.repeat(64).slice(0, 64);

function btcTx(to, value, { confirmed = true, height = 100, time } = {}) {
    return { txid: 'x', vout: [{ scriptpubkey_address: to, value }], status: confirmed ? { confirmed: true, block_height: height, block_time: Math.floor((time || clock) / 1000) } : { confirmed: false } };
}
function ethReceipt({ token, to, amount, block = '0x64', status = '0x1' }) {
    return { jsonrpc: '2.0', id: 1, result: { status, blockNumber: block, logs: [{ address: token, topics: [TOPIC, pad('0x1111111111111111111111111111111111111111'), pad(to)], data: '0x' + BigInt(amount).toString(16) }] } };
}
function mockEth(receipt, head = 0x64 + 20) {
    routes['eth_getTransactionReceipt'] = receipt;
    routes['eth_blockNumber'] = { jsonrpc: '2.0', id: 1, result: '0x' + head.toString(16) };
    routes['eth_getBlockByNumber'] = { jsonrpc: '2.0', id: 1, result: { timestamp: '0x' + Math.floor(clock / 1000).toString(16) } };
}

test('address validation: owner wallets valid, typos/wrong network rejected', () => {
    assert.equal(addr.validateBtc(OUR.btc).ok, true);
    assert.equal(addr.validateLtc(OUR.ltc).ok, true);
    assert.equal(addr.validateTron(OUR.tron).ok, true);
    assert.equal(addr.validateEth(OUR.eth).ok, true);
    assert.equal(addr.validateBtc(OUR.btc.slice(0, -1) + 'q').ok, false, 'bech32 checksum');
    assert.equal(addr.validateBtc(OUR.ltc).ok, false, 'LTC address on BTC');
    assert.equal(addr.validateLtc(OUR.btc).ok, false, 'BTC address on LTC');
    assert.equal(addr.validateEth(OUR.eth.replace('dD', 'Dd')).ok, false, 'EIP-55 checksum');
    assert.equal(addr.validateTron(OUR.tron.slice(0, -1) + 'Y').ok, false, 'tron checksum');
    assert.equal(addr.validateEth('0x0000000000000000000000000000000000000000').ok, false);
});

test('admin settings validation rejects invalid addresses and keeps defaults', async () => {
    setup();
    const s = await pay.getSettings();
    assert.equal(s.methods.btc.address, OUR.btc);
    assert.equal(s.methods.usdc_erc20.address, OUR.eth);
    await assert.rejects(() => pay.saveSettings({ methods: { btc: { address: OUR.ltc } } }, 'admin'), /BTC/);
    await assert.rejects(() => pay.saveSettings({ methods: { usdt_trc20: { address: OUR.eth } } }, 'admin'), /TRC20/);
    const ok = await pay.saveSettings({ methods: { ltc: { enabled: false } } }, 'admin');
    assert.equal(ok.settings.methods.ltc.enabled, false);
    assert.ok(ok.changes.some((c) => c.startsWith('ltc.enabled')));
    const methods = await pay.enabledMethods();
    assert.equal(methods.some((m) => m.id === 'ltc'), false);
});

test('invoice pricing: plan + add-ons, BTC quote, stablecoin 1:1 with unique sub-cent tail', async () => {
    setup();
    const a = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', addons: [{ addon_id: 'extra_seat', quantity: 2 }], method: 'usdt_trc20' });
    assert.equal(a.invoice.usd_amount, 49);
    const atomic = BigInt(a.invoice.expected_atomic);
    assert.ok(atomic > 49000000n && atomic < 49010000n, 'within one cent above $49');
    assert.match(a.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(pay.getInvoiceByToken(a.token).id, a.invoice.id);
    const b = await pay.createInvoice({ account: ACCOUNT2, planId: 'business', interval: 'yearly', addons: [], method: 'btc' });
    assert.equal(b.invoice.usd_amount, 490);
    const sats = BigInt(b.invoice.expected_atomic);
    assert.ok(sats >= 816667n && sats < 816800n, 'about 490/60000 BTC, got ' + sats);
    assert.equal(pay.publicInvoice(b.invoice).qr_payload.startsWith('bitcoin:' + OUR.btc + '?amount=0.008'), true);
    await assert.rejects(() => pay.createInvoice({ account: ACCOUNT, planId: 'nope', interval: 'monthly', method: 'btc' }), /plan/);
    await assert.rejects(() => pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'doge' }), /not available/);
});

test('BTC success: correct recipient, amount, 2 confirmations -> paid + activation once', async () => {
    setup();
    const { invoice } = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'btc' });
    routes['/api/tx/'] = btcTx(OUR.btc, Number(invoice.expected_atomic), { height: 99 });
    routes['/api/blocks/tip/height'] = 100;
    const out = await pay.submitTx(invoice, hex64('a'));
    assert.equal(out.outcome, 'paid');
    assert.equal(pay.getInvoiceById(invoice.id).status, 'paid');
    assert.equal(activations.length, 1);
    assert.equal(activations[0].plan_id, 'starter');
    // idempotent: admin confirm on already-applied invoice does nothing more
    await pay.adminConfirm(invoice.id, { actor: 't' });
    assert.equal(activations.length, 1);
});

test('wrong recipient -> rejected submission, hash released, invoice still payable', async () => {
    setup();
    const { invoice } = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'btc' });
    routes['/api/tx/'] = btcTx(OTHER_BTC, Number(invoice.expected_atomic));
    routes['/api/blocks/tip/height'] = 200;
    const out = await pay.submitTx(invoice, hex64('b'));
    assert.equal(out.outcome, 'hard_fail');
    assert.match(out.reason, /Wrong recipient/);
    const after = pay.getInvoiceById(invoice.id);
    assert.equal(after.status, 'awaiting_payment');
    assert.equal(after.tx_hash, null);
    assert.equal(activations.length, 0);
});

test('ERC20 wrong token (USDT sent to a USDC invoice) -> rejected', async () => {
    setup();
    const { invoice } = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'usdc_erc20' });
    mockEth(ethReceipt({ token: USDT_ERC20, to: OUR.eth, amount: invoice.expected_atomic }));
    const out = await pay.submitTx(invoice, '0x' + hex64('c'));
    assert.equal(out.outcome, 'hard_fail');
    assert.match(out.reason, /Wrong token/);
    assert.equal(activations.length, 0);
});

test('ERC20 USDC success with 12+ confirmations', async () => {
    setup();
    const { invoice } = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'usdc_erc20' });
    mockEth(ethReceipt({ token: USDC_ERC20, to: OUR.eth, amount: invoice.expected_atomic }), 0x64 + 11);
    const out = await pay.submitTx(invoice, hex64('d')); // no 0x prefix accepted
    assert.equal(out.outcome, 'paid');
    assert.equal(activations.length, 1);
});

test('reverted ERC20 tx is rejected', async () => {
    setup();
    const { invoice } = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'usdt_erc20' });
    mockEth(ethReceipt({ token: USDT_ERC20, to: OUR.eth, amount: invoice.expected_atomic, status: '0x0' }));
    const out = await pay.submitTx(invoice, '0x' + hex64('e'));
    assert.equal(out.outcome, 'hard_fail');
    assert.match(out.reason, /failed/);
});

test('underpaid stablecoin -> underpaid, held for review, no activation', async () => {
    setup();
    const { invoice } = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'usdt_erc20' });
    mockEth(ethReceipt({ token: USDT_ERC20, to: OUR.eth, amount: (BigInt(invoice.expected_atomic) - 1000000n).toString() }));
    const out = await pay.submitTx(invoice, '0x' + hex64('f'));
    assert.equal(out.outcome, 'underpaid');
    assert.equal(pay.getInvoiceById(invoice.id).status, 'underpaid');
    assert.equal(activations.length, 0);
    // admin can still confirm manually (audited in route)
    const conf = await pay.adminConfirm(invoice.id, { actor: 'admin', note: 'customer topped up' });
    assert.equal(conf.status, 'paid');
    assert.equal(activations.length, 1);
});

test('BTC small underpay within tolerance is accepted; beyond tolerance is underpaid', async () => {
    setup();
    const a = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'btc' });
    routes['/api/tx/'] = btcTx(OUR.btc, Math.floor(Number(a.invoice.expected_atomic) * 0.996));
    routes['/api/blocks/tip/height'] = 200;
    routes['/api/tx/'] = btcTx(OUR.btc, Math.floor(Number(a.invoice.expected_atomic) * 0.996), { height: 150 });
    assert.equal((await pay.submitTx(a.invoice, hex64('1'))).outcome, 'paid');
    const b = await pay.createInvoice({ account: ACCOUNT2, planId: 'starter', interval: 'monthly', method: 'btc' });
    routes['/api/tx/'] = btcTx(OUR.btc, Math.floor(Number(b.invoice.expected_atomic) * 0.98), { height: 150 });
    assert.equal((await pay.submitTx(b.invoice, hex64('2'))).outcome, 'underpaid');
});

test('replayed tx hash cannot pay a second invoice', async () => {
    setup();
    const a = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'usdt_trc20' });
    const b = await pay.createInvoice({ account: ACCOUNT2, planId: 'starter', interval: 'monthly', method: 'usdt_trc20' });
    const tronInfo = (amount) => ({ id: hex64('9'), blockNumber: 1, blockTimeStamp: clock, receipt: { result: 'SUCCESS' },
        log: [{ address: 'a614f803b6fd780986a42c78ec9c7f77e6ded13c', topics: [TOPIC.slice(2), '0'.repeat(64), '0'.repeat(24) + addr.tronToHex(OUR.tron).slice(2)], data: BigInt(amount).toString(16).padStart(64, '0') }] });
    routes['walletsolidity/gettransactioninfobyid'] = tronInfo(a.invoice.expected_atomic);
    assert.equal((await pay.submitTx(a.invoice, hex64('9'))).outcome, 'paid');
    await assert.rejects(() => pay.submitTx(pay.getInvoiceById(b.invoice.id), hex64('9')), (e) => e.code === 'TX_ALREADY_USED' && e.status === 409);
    // also with different casing / 0x prefix
    await assert.rejects(() => pay.submitTx(pay.getInvoiceById(b.invoice.id), '0x' + hex64('9').toUpperCase()), /already been used/);
    assert.equal(activations.length, 1);
    assert.equal(pay.getInvoiceById(b.invoice.id).status, 'awaiting_payment');
});

test('insufficient confirmations -> confirming, then job tick completes it (LTC 6 conf)', async () => {
    setup();
    const { invoice } = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'ltc' });
    routes['/api/tx/'] = btcTx(OUR.ltc, Number(invoice.expected_atomic), { height: 500 });
    routes['/api/blocks/tip/height'] = 502; // 3 conf
    const out = await pay.submitTx(invoice, hex64('3'));
    assert.equal(out.outcome, 'confirming');
    assert.equal(pay.getInvoiceById(invoice.id).confirmations, 3);
    assert.equal(activations.length, 0);
    routes['/api/blocks/tip/height'] = 505; // 6 conf
    clock += 5 * 60000;
    const sum = await pay.tick({ force: true });
    assert.equal(sum.paid, 1);
    assert.equal(pay.getInvoiceById(invoice.id).status, 'paid');
    assert.equal(activations.length, 1);
});

test('Tron: pending (not solidified) -> confirming; unconfirmed mempool BTC -> confirming', async () => {
    setup();
    const { invoice } = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'usdt_trc20' });
    routes['walletsolidity/gettransactioninfobyid'] = {};
    routes['wallet/gettransactioninfobyid'] = { id: hex64('4'), blockNumber: 1, blockTimeStamp: clock, receipt: { result: 'SUCCESS' },
        log: [{ address: 'a614f803b6fd780986a42c78ec9c7f77e6ded13c', topics: [TOPIC.slice(2), '0'.repeat(64), '0'.repeat(24) + addr.tronToHex(OUR.tron).slice(2)], data: BigInt(invoice.expected_atomic).toString(16).padStart(64, '0') }] };
    assert.equal((await pay.submitTx(invoice, hex64('4'))).outcome, 'confirming');
    const b = await pay.createInvoice({ account: ACCOUNT2, planId: 'starter', interval: 'monthly', method: 'btc' });
    routes['/api/tx/'] = btcTx(OUR.btc, Number(b.invoice.expected_atomic), { confirmed: false });
    assert.equal((await pay.submitTx(b.invoice, hex64('5'))).outcome, 'confirming');
    assert.equal(activations.length, 0);
});

test('Tron wrong token contract (fake USDT) -> rejected', async () => {
    setup();
    const { invoice } = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'usdt_trc20' });
    routes['walletsolidity/gettransactioninfobyid'] = { id: hex64('6'), blockNumber: 1, blockTimeStamp: clock, receipt: { result: 'SUCCESS' },
        log: [{ address: 'b614f803b6fd780986a42c78ec9c7f77e6ded13c', topics: [TOPIC.slice(2), '0'.repeat(64), '0'.repeat(24) + addr.tronToHex(OUR.tron).slice(2)], data: BigInt(invoice.expected_atomic).toString(16).padStart(64, '0') }] };
    const out = await pay.submitTx(invoice, hex64('6'));
    assert.equal(out.outcome, 'hard_fail');
    assert.match(out.reason, /Wrong token/);
});

test('old transaction that predates the invoice cannot be reused', async () => {
    setup();
    const { invoice } = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'btc' });
    routes['/api/tx/'] = btcTx(OUR.btc, Number(invoice.expected_atomic), { height: 10, time: clock - 86400000 });
    routes['/api/blocks/tip/height'] = 200;
    const out = await pay.submitTx(invoice, hex64('7'));
    assert.equal(out.outcome, 'hard_fail');
    assert.match(out.reason, /predates/);
});

test('front-running: submitting a tx that exactly matches someone else\'s open invoice -> needs_review', async () => {
    setup();
    const victim = await pay.createInvoice({ account: ACCOUNT, planId: 'business', interval: 'monthly', method: 'usdt_erc20' });
    const attacker = await pay.createInvoice({ account: ACCOUNT2, planId: 'starter', interval: 'monthly', method: 'usdt_erc20' });
    mockEth(ethReceipt({ token: USDT_ERC20, to: OUR.eth, amount: victim.invoice.expected_atomic }));
    const out = await pay.submitTx(attacker.invoice, '0x' + hex64('8'));
    assert.equal(out.outcome, 'needs_review');
    assert.equal(activations.length, 0);
});

test('BTC paid long after locked quote expired -> needs_review', async () => {
    setup();
    const { invoice } = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'btc' });
    clock += 5 * 3600000;
    routes['/api/tx/'] = btcTx(OUR.btc, Number(invoice.expected_atomic), { height: 150, time: clock });
    routes['/api/blocks/tip/height'] = 200;
    const out = await pay.submitTx(pay.getInvoiceById(invoice.id), hex64('0'));
    assert.equal(out.outcome, 'needs_review');
});

test('tx hash format and attempt limits; expiry + requote', async () => {
    setup();
    const { invoice } = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'btc' });
    await assert.rejects(() => pay.submitTx(invoice, 'not-a-hash'), /valid transaction/);
    await assert.rejects(() => pay.submitTx(invoice, "'; DROP TABLE x;--"), /valid transaction/);
    clock += 31 * 60000;
    const sum = await pay.tick({ force: true });
    assert.equal(sum.expired, 1);
    const exp = pay.getInvoiceById(invoice.id);
    assert.equal(exp.status, 'expired');
    routes['api.coingecko.com'] = { bitcoin: { usd: 30000 }, litecoin: { usd: 40 } };
    pay.setTestHooks({}); // clears price cache, keeps hooks
    const rq = await pay.requote(exp);
    assert.equal(rq.status, 'awaiting_payment');
    assert.ok(BigInt(rq.expected_atomic) > BigInt(invoice.expected_atomic) * 19n / 10n, 'repriced at lower BTC price');
});

test('explorer outage does not mark anything paid', async () => {
    setup();
    const { invoice } = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'btc' });
    routes['/api/tx/'] = { __error: 'HTTP 503' };
    const out = await pay.submitTx(invoice, hex64('c'));
    assert.equal(out.outcome, 'error');
    assert.equal(pay.getInvoiceById(invoice.id).status, 'submitted');
    assert.equal(activations.length, 0);
});

test('new invoice supersedes older unpaid quotes for the same account', async () => {
    setup();
    const a = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'btc' });
    const b = await pay.createInvoice({ account: ACCOUNT, planId: 'starter', interval: 'monthly', method: 'usdc_erc20' });
    assert.equal(pay.getInvoiceById(a.invoice.id).status, 'superseded');
    assert.equal(pay.getInvoiceById(b.invoice.id).status, 'awaiting_payment');
    // a customer who already paid the older quote can still submit it
    routes['/api/tx/'] = btcTx(OUR.btc, Number(a.invoice.expected_atomic), { height: 150 });
    routes['/api/blocks/tip/height'] = 200;
    assert.equal((await pay.submitTx(pay.getInvoiceById(a.invoice.id), hex64('d'))).outcome, 'paid');
    // rejected invoices are closed
    await pay.adminReject(b.invoice.id, { actor: 't' });
    await assert.rejects(() => pay.submitTx(pay.getInvoiceById(b.invoice.id), '0x' + hex64('e')), /no longer accept/);
});
