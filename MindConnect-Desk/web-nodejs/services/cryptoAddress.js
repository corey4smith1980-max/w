'use strict';

/**
 * Offline address-format validation for the crypto checkout.
 * BTC/LTC: bech32 / bech32m (segwit) and base58check legacy/P2SH.
 * Ethereum: 0x + 40 hex, EIP-55 checksum enforced when mixed case.
 * Tron: base58check, version byte 0x41.
 * No network calls; pure functions.
 */

const crypto = require('crypto');

// ---------------- keccak-256 (for EIP-55) ----------------
const RC = [
    0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
    0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
    0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
    0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
    0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
    0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const ROT = [
    [0, 36, 3, 41, 18], [1, 44, 10, 45, 2], [62, 6, 43, 15, 61], [28, 55, 25, 21, 56], [27, 20, 39, 8, 14],
];
const MASK = (1n << 64n) - 1n;
function rotl(x, n) { n = BigInt(n); return n === 0n ? x : ((x << n) | (x >> (64n - n))) & MASK; }

function keccakF(A) {
    for (let round = 0; round < 24; round++) {
        const C = [];
        for (let x = 0; x < 5; x++) C[x] = A[x][0] ^ A[x][1] ^ A[x][2] ^ A[x][3] ^ A[x][4];
        for (let x = 0; x < 5; x++) {
            const D = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1);
            for (let y = 0; y < 5; y++) A[x][y] ^= D;
        }
        const B = [[], [], [], [], []];
        for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) B[y][(2 * x + 3 * y) % 5] = rotl(A[x][y], ROT[x][y]);
        for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) A[x][y] = B[x][y] ^ ((~B[(x + 1) % 5][y] & MASK) & B[(x + 2) % 5][y]);
        A[0][0] ^= RC[round];
    }
}

function keccak256(input) {
    const msg = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
    const rate = 136;
    const padLen = rate - (msg.length % rate);
    const padded = Buffer.concat([msg, Buffer.alloc(padLen)]);
    padded[msg.length] ^= 0x01;
    padded[padded.length - 1] ^= 0x80;
    const A = [[0n, 0n, 0n, 0n, 0n], [0n, 0n, 0n, 0n, 0n], [0n, 0n, 0n, 0n, 0n], [0n, 0n, 0n, 0n, 0n], [0n, 0n, 0n, 0n, 0n]];
    for (let off = 0; off < padded.length; off += rate) {
        for (let i = 0; i < rate / 8; i++) {
            const lane = padded.readBigUInt64LE(off + i * 8);
            A[i % 5][Math.floor(i / 5)] ^= lane;
        }
        keccakF(A);
    }
    const out = Buffer.alloc(32);
    for (let i = 0; i < 4; i++) out.writeBigUInt64LE(A[i % 5][Math.floor(i / 5)], i * 8);
    return out.toString('hex');
}

function toEip55(addr) {
    const lower = String(addr).toLowerCase().replace(/^0x/, '');
    const hash = keccak256(lower);
    let out = '0x';
    for (let i = 0; i < 40; i++) out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
    return out;
}

function validateEth(addr) {
    const s = String(addr || '').trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(s)) return { ok: false, error: 'Ethereum address must be 0x followed by 40 hex characters' };
    const body = s.slice(2);
    const mixed = body !== body.toLowerCase() && body !== body.toUpperCase();
    const checksummed = toEip55(s);
    if (mixed && checksummed !== s) return { ok: false, error: 'Ethereum address fails EIP-55 checksum (typo?)' };
    if (/^0x0{40}$/i.test(s)) return { ok: false, error: 'Zero address is not allowed' };
    return { ok: true, normalized: checksummed };
}

// ---------------- base58check ----------------
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(str) {
    let n = 0n;
    for (const ch of str) {
        const i = B58.indexOf(ch);
        if (i < 0) return null;
        n = n * 58n + BigInt(i);
    }
    let hex = n.toString(16);
    if (hex.length % 2) hex = '0' + hex;
    let buf = n === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
    let zeros = 0;
    for (const ch of str) { if (ch === '1') zeros++; else break; }
    return Buffer.concat([Buffer.alloc(zeros), buf]);
}
function sha256(b) { return crypto.createHash('sha256').update(b).digest(); }
function b58checkDecode(str) {
    const raw = b58decode(String(str || ''));
    if (!raw || raw.length < 5) return null;
    const payload = raw.subarray(0, raw.length - 4);
    const check = raw.subarray(raw.length - 4);
    const want = sha256(sha256(payload)).subarray(0, 4);
    if (!check.equals(want)) return null;
    return payload;
}

// ---------------- bech32 / bech32m ----------------
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function polymod(values) {
    const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
    let chk = 1;
    for (const v of values) {
        const b = chk >> 25;
        chk = ((chk & 0x1ffffff) << 5) ^ v;
        for (let i = 0; i < 5; i++) if ((b >> i) & 1) chk ^= GEN[i];
    }
    return chk;
}
function hrpExpand(hrp) {
    const out = [];
    for (const c of hrp) out.push(c.charCodeAt(0) >> 5);
    out.push(0);
    for (const c of hrp) out.push(c.charCodeAt(0) & 31);
    return out;
}
function bech32Decode(str) {
    const s = String(str || '');
    if (s !== s.toLowerCase() && s !== s.toUpperCase()) return null;
    const lower = s.toLowerCase();
    const pos = lower.lastIndexOf('1');
    if (pos < 1 || pos + 7 > lower.length || lower.length > 90) return null;
    const hrp = lower.slice(0, pos);
    const data = [];
    for (const c of lower.slice(pos + 1)) {
        const d = CHARSET.indexOf(c);
        if (d < 0) return null;
        data.push(d);
    }
    const pm = polymod(hrpExpand(hrp).concat(data));
    let encoding = null;
    if (pm === 1) encoding = 'bech32';
    else if (pm === 0x2bc830a3) encoding = 'bech32m';
    else return null;
    return { hrp, data: data.slice(0, -6), encoding };
}
function convertBits(data, from, to) {
    let acc = 0; let bits = 0; const out = []; const maxv = (1 << to) - 1;
    for (const v of data) {
        acc = (acc << from) | v; bits += from;
        while (bits >= to) { bits -= to; out.push((acc >> bits) & maxv); }
    }
    if (bits >= from || ((acc << (to - bits)) & maxv)) return null;
    return out;
}
function decodeSegwit(hrpWanted, addr) {
    const dec = bech32Decode(addr);
    if (!dec || dec.hrp !== hrpWanted || !dec.data.length) return null;
    const version = dec.data[0];
    if (version > 16) return null;
    const prog = convertBits(dec.data.slice(1), 5, 8);
    if (!prog || prog.length < 2 || prog.length > 40) return null;
    if (version === 0 && prog.length !== 20 && prog.length !== 32) return null;
    if (version === 0 && dec.encoding !== 'bech32') return null;
    if (version !== 0 && dec.encoding !== 'bech32m') return null;
    return { version, program: Buffer.from(prog) };
}

function validateUtxo(addr, { hrp, versions, label }) {
    const s = String(addr || '').trim();
    if (!s) return { ok: false, error: label + ' address is required' };
    if (s.toLowerCase().startsWith(hrp + '1')) {
        const sw = decodeSegwit(hrp, s);
        if (!sw) return { ok: false, error: 'Invalid ' + label + ' bech32 address (checksum or format)' };
        return { ok: true, normalized: s.toLowerCase(), type: 'segwit_v' + sw.version };
    }
    const payload = b58checkDecode(s);
    if (!payload || payload.length !== 21 || !versions.includes(payload[0])) {
        return { ok: false, error: 'Invalid ' + label + ' address (checksum or network)' };
    }
    return { ok: true, normalized: s, type: 'base58' };
}

function validateBtc(addr) { return validateUtxo(addr, { hrp: 'bc', versions: [0x00, 0x05], label: 'Bitcoin' }); }
function validateLtc(addr) { return validateUtxo(addr, { hrp: 'ltc', versions: [0x30, 0x32, 0x05], label: 'Litecoin' }); }

function validateTron(addr) {
    const s = String(addr || '').trim();
    if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(s)) return { ok: false, error: 'Tron address must start with T and be 34 base58 characters' };
    const payload = b58checkDecode(s);
    if (!payload || payload.length !== 21 || payload[0] !== 0x41) return { ok: false, error: 'Invalid Tron address checksum' };
    return { ok: true, normalized: s, hex: payload.toString('hex') };
}

function tronToHex(addr) {
    const payload = b58checkDecode(addr);
    if (!payload || payload.length !== 21 || payload[0] !== 0x41) return null;
    return payload.toString('hex'); // 41 + 20 bytes
}

const VALIDATORS = { btc: validateBtc, ltc: validateLtc, eth: validateEth, tron: validateTron };

function validateForChain(chain, addr) {
    const fn = VALIDATORS[chain];
    if (!fn) return { ok: false, error: 'Unknown chain' };
    return fn(addr);
}

module.exports = {
    keccak256,
    toEip55,
    validateEth,
    validateBtc,
    validateLtc,
    validateTron,
    tronToHex,
    validateForChain,
    b58checkDecode,
};
