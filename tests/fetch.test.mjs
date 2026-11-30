// The price job's CSV → daily-close step (scripts/fetch_btc_prices.py).
//
// The Kaggle dataset is published mid-day, so its last UTC day stops partway
// through. Writing that day out as a "daily close" put a price on the page that
// the next run then replaced with a different one. parse_kaggle_csv() must leave
// an unfinished final day out and keep a finished one.
//
// This drives the real Python function on a small CSV. It needs a Python 3
// interpreter (present on the CI runner); without one the tests are skipped.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { REPO } from './harness.mjs';

const PY_ENV = { ...process.env, PYTHONIOENCODING: 'utf-8' };
const PYTHON = ['python3', 'python'].find((bin) => {
    const probe = spawnSync(bin, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' });
    return probe.status === 0 && probe.stdout.trim() === '3';
});
const skip = PYTHON ? false : 'no Python 3 interpreter on PATH';

const DRIVER = `
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import fetch_btc_prices
print(json.dumps(fetch_btc_prices.parse_kaggle_csv(Path(sys.argv[2]))))
`;

const at = (iso) => Date.parse(iso) / 1000;

/** Run parse_kaggle_csv over [timestamp, close] rows; returns {date: close}. */
function parse(rows) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'btc-fetch-'));
    try {
        const csv = path.join(dir, 'btcusd.csv');
        fs.writeFileSync(csv, 'Timestamp,Open,High,Low,Close,Volume\n'
            + rows.map(([ts, close]) => `${ts}.0,1,1,1,${close},1\n`).join(''));
        const out = spawnSync(PYTHON, ['-c', DRIVER, path.join(REPO, 'scripts'), csv],
            { encoding: 'utf8', env: PY_ENV });
        assert.equal(out.status, 0, out.stderr);
        return JSON.parse(out.stdout.trim().split('\n').at(-1));   // progress lines come first
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const WHOLE_DAYS = [
    [at('2024-01-01T00:00:00Z'), 100],
    [at('2024-01-01T23:59:00Z'), 110],
    [at('2024-01-02T00:00:00Z'), 111],
    [at('2024-01-02T23:59:00Z'), 120],
];

test('a final day that stops partway through is not written as a close', { skip }, () => {
    const daily = parse([
        ...WHOLE_DAYS,
        [at('2024-01-03T00:00:00Z'), 121],
        [at('2024-01-03T13:02:00Z'), 137],   // the dataset was published here
    ]);
    assert.deepEqual(daily, { '2024-01-01': 110, '2024-01-02': 120 });
});

test('a final day that runs to 23:59 UTC is kept', { skip }, () => {
    assert.deepEqual(parse(WHOLE_DAYS), { '2024-01-01': 110, '2024-01-02': 120 });
});

test('a final day whose last minutes carry no price is still whole', { skip }, () => {
    const daily = parse([
        ...WHOLE_DAYS,
        [at('2024-01-03T22:00:00Z'), 130],
        [at('2024-01-03T23:59:00Z'), 'NaN'],
    ]);
    assert.deepEqual(daily, { '2024-01-01': 110, '2024-01-02': 120, '2024-01-03': 130 });
});
