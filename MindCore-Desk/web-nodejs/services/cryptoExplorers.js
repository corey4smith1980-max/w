'use strict';

/**
 * Read-only on-chain lookups against free public explorers / RPCs.
 * Every verifier returns a normalized shape:
 *   { found, success, confirmed, confirmations, block_time (ms|null),
 *     transfers: [{ to, amount_atomic (string), token (lowercased contract|null) }],
 *     source }
 * `http` is injectable so unit tests can mock explorer responses.
 * URLs are fixed in code (not admin-editable) to avoid SSRF.
 */

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

const SOURCES = {
    btc: ['https://mempool.space', 'https://blockstream.info'],
    ltc_mempool: ['https://litecoinspace.org'],
    ltc_blockcypher: 'https://api.blockcypher.com/v1/ltc/main',
    eth_rpc: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'],
    tron: 'https://api.trongrid.io',
};

class NotFoundError extends Error {
    constructor(msg) { super(msg || 'not found'); this.notFound = true; }
}

function defaultHttp() {
    async function request(url, opts) {
        const resp = await fetch(url, {
            ...opts,
            redirect: 'error',
            signal: AbortSignal.timeout(12000),
            headers: { accept: 'application/json', 'user-agent': 'MindCore-Desk-Billing/1.0', ...(opts && opts.headers) },
        });
        const text = await resp.text();
        if (text.length > 2_000_000) throw new Error('explorer response too large');
        if (resp.status === 404) throw new NotFoundError(text.slice(0, 120));
        if (!resp.ok) throw new Error(`HTTP ${resp.status} from ${new URL(url).host}`);
        try { return JSON.parse(text); } catch {
            if (/not found/i.test(text)) throw new NotFoundError(text.slice(0, 120));
            // mempool-style tip height is plain text
            if (/^\d+$/.test(text.trim())) return Number(text.trim());
            throw new Error('invalid JSON from ' + new URL(url).host);
        }
    }
    return {
        getJson: (url) => request(url, { method: 'GET' }),
        postJson: (url, body) => request(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        }),
    };
}

function hexToBigStr(hex) {
    const h = String(hex || '0x0');
    return BigInt(h.startsWith('0x') ? h : '0x' + h).toString();
}

// ---------- UTXO chains (mempool.space-compatible REST) ----------
async function mempoolStyle(http, base, txid, source) {
    const tx = await http.getJson(`${base}/api/tx/${txid}`);
    if (!tx || typeof tx !== 'object' || !Array.isArray(tx.vout)) throw new Error('unexpected tx shape from ' + source);
    const confirmed = !!(tx.status && tx.status.confirmed);
    let confirmations = 0;
    if (confirmed) {
        const tip = Number(await http.getJson(`${base}/api/blocks/tip/height`));
        confirmations = Number.isFinite(tip) && tx.status.block_height ? Math.max(1, tip - tx.status.block_height + 1) : 1;
    }
    return {
        found: true,
        success: true,
        confirmed,
        confirmations,
        block_time: confirmed && tx.status.block_time ? tx.status.block_time * 1000 : null,
        transfers: tx.vout
            .filter((o) => o && o.scriptpubkey_address)
            .map((o) => ({ to: String(o.scriptpubkey_address), amount_atomic: String(BigInt(Math.round(Number(o.value) || 0))), token: null })),
        source,
    };
}

async function blockcypherLtc(http, txid) {
    const tx = await http.getJson(`${SOURCES.ltc_blockcypher}/txs/${txid}`);
    if (!tx || !Array.isArray(tx.outputs)) throw new Error('unexpected tx shape from blockcypher');
    const confirmations = Number(tx.confirmations) || 0;
    const transfers = [];
    for (const o of tx.outputs) {
        for (const a of o.addresses || []) {
            transfers.push({ to: String(a), amount_atomic: String(BigInt(Math.round(Number(o.value) || 0))), token: null });
        }
    }
    return {
        found: true,
        success: true,
        confirmed: confirmations > 0,
        confirmations,
        block_time: tx.confirmed ? Date.parse(tx.confirmed) : null,
        transfers,
        source: 'blockcypher.com',
    };
}

async function withFallback(attempts) {
    let lastErr = null;
    let notFound = 0;
    for (const fn of attempts) {
        try {
            return await fn();
        } catch (err) {
            if (err && err.notFound) notFound += 1;
            lastErr = err;
        }
    }
    if (notFound && notFound === attempts.length) {
        return { found: false, success: false, confirmed: false, confirmations: 0, block_time: null, transfers: [], source: 'all' };
    }
    if (notFound) {
        // At least one source said not found and the rest errored: treat as not yet visible.
        return { found: false, success: false, confirmed: false, confirmations: 0, block_time: null, transfers: [], source: 'partial', warning: lastErr && lastErr.message };
    }
    throw lastErr || new Error('no explorer available');
}

async function verifyBtc(http, txid) {
    return withFallback(SOURCES.btc.map((base) => () => mempoolStyle(http, base, txid, new URL(base).host)));
}

async function verifyLtc(http, txid) {
    return withFallback([
        ...SOURCES.ltc_mempool.map((base) => () => mempoolStyle(http, base, txid, new URL(base).host)),
        () => blockcypherLtc(http, txid),
    ]);
}

// ---------- Ethereum ERC-20 via JSON-RPC ----------
async function rpc(http, url, method, params) {
    const out = await http.postJson(url, { jsonrpc: '2.0', id: 1, method, params });
    if (!out || out.error) throw new Error((out && out.error && out.error.message) || 'rpc error');
    return out.result;
}

async function ethFromRpc(http, url, txHash) {
    const receipt = await rpc(http, url, 'eth_getTransactionReceipt', [txHash]);
    if (!receipt) {
        const pending = await rpc(http, url, 'eth_getTransactionByHash', [txHash]);
        if (!pending) throw new NotFoundError('tx not found');
        return { found: true, success: true, confirmed: false, confirmations: 0, block_time: null, transfers: [], pending: true, source: new URL(url).host };
    }
    const success = String(receipt.status).toLowerCase() === '0x1';
    const blockNum = Number(BigInt(receipt.blockNumber));
    const head = Number(BigInt(await rpc(http, url, 'eth_blockNumber', [])));
    const block = await rpc(http, url, 'eth_getBlockByNumber', [receipt.blockNumber, false]);
    const transfers = [];
    for (const log of receipt.logs || []) {
        if (!log || log.removed === true) continue;
        const topics = log.topics || [];
        if (String(topics[0] || '').toLowerCase() !== TRANSFER_TOPIC || topics.length !== 3) continue;
        transfers.push({
            to: '0x' + String(topics[2]).slice(-40).toLowerCase(),
            amount_atomic: hexToBigStr(log.data),
            token: String(log.address || '').toLowerCase(),
        });
    }
    return {
        found: true,
        success,
        confirmed: true,
        confirmations: Math.max(1, head - blockNum + 1),
        block_time: block && block.timestamp ? Number(BigInt(block.timestamp)) * 1000 : null,
        transfers,
        source: new URL(url).host,
    };
}

async function verifyErc20(http, txHash) {
    return withFallback(SOURCES.eth_rpc.map((url) => () => ethFromRpc(http, url, txHash)));
}

// ---------- Tron TRC-20 via TronGrid ----------
async function verifyTrc20(http, txid) {
    const base = SOURCES.tron;
    let info = await http.postJson(`${base}/walletsolidity/gettransactioninfobyid`, { value: txid });
    let solid = !!(info && info.id);
    if (!solid) {
        info = await http.postJson(`${base}/wallet/gettransactioninfobyid`, { value: txid });
        if (!info || !info.id) {
            return { found: false, success: false, confirmed: false, confirmations: 0, block_time: null, transfers: [], source: 'trongrid.io' };
        }
    }
    const receiptOk = info.receipt && info.receipt.result === 'SUCCESS' && info.result !== 'FAILED';
    const transfers = [];
    for (const log of info.log || []) {
        const topics = log.topics || [];
        if (String(topics[0] || '').toLowerCase().replace(/^0x/, '') !== TRANSFER_TOPIC.slice(2) || topics.length !== 3) continue;
        transfers.push({
            to: '41' + String(topics[2]).slice(-40).toLowerCase(),
            amount_atomic: hexToBigStr(log.data),
            token: '41' + String(log.address || '').toLowerCase().replace(/^0x/, '').replace(/^41(?=[0-9a-f]{40}$)/, ''),
        });
    }
    return {
        found: true,
        success: !!receiptOk,
        confirmed: solid,
        // Tron: "confirmed" == solidified (irreversible). Map to a 1/0 count.
        confirmations: solid ? 1 : 0,
        block_time: info.blockTimeStamp ? Number(info.blockTimeStamp) : null,
        transfers,
        source: 'trongrid.io',
    };
}

// ---------- spot prices ----------
async function fetchUsdPrices(http) {
    const errors = [];
    try {
        const j = await http.getJson('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,litecoin&vs_currencies=usd');
        const btc = Number(j && j.bitcoin && j.bitcoin.usd);
        const ltc = Number(j && j.litecoin && j.litecoin.usd);
        if (btc > 0 && ltc > 0) return { btc, ltc, source: 'coingecko.com' };
        errors.push('coingecko: bad payload');
    } catch (e) { errors.push('coingecko: ' + e.message); }
    try {
        const [b, l] = await Promise.all([
            http.getJson('https://api.coinbase.com/v2/prices/BTC-USD/spot'),
            http.getJson('https://api.coinbase.com/v2/prices/LTC-USD/spot'),
        ]);
        const btc = Number(b && b.data && b.data.amount);
        const ltc = Number(l && l.data && l.data.amount);
        if (btc > 0 && ltc > 0) return { btc, ltc, source: 'coinbase.com' };
        errors.push('coinbase: bad payload');
    } catch (e) { errors.push('coinbase: ' + e.message); }
    try {
        const j = await http.getJson('https://api.kraken.com/0/public/Ticker?pair=XBTUSD,LTCUSD');
        const r = (j && j.result) || {};
        const btc = Number((r.XXBTZUSD && r.XXBTZUSD.c && r.XXBTZUSD.c[0]) || 0);
        const ltc = Number((r.XLTCZUSD && r.XLTCZUSD.c && r.XLTCZUSD.c[0]) || 0);
        if (btc > 0 && ltc > 0) return { btc, ltc, source: 'kraken.com' };
        errors.push('kraken: bad payload');
    } catch (e) { errors.push('kraken: ' + e.message); }
    throw new Error('No price source available (' + errors.join('; ') + ')');
}

module.exports = {
    TRANSFER_TOPIC,
    SOURCES,
    NotFoundError,
    defaultHttp,
    verifyBtc,
    verifyLtc,
    verifyErc20,
    verifyTrc20,
    fetchUsdPrices,
};
