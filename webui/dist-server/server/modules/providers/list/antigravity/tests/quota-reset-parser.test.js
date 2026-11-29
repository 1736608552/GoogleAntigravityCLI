import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseResetDurationSeconds } from '../antigravity-runtime.provider.js';
test('parseResetDurationSeconds: parses composite hour/minute/second reset strings instead of matching trailing seconds', () => {
    assert.equal(parseResetDurationSeconds('Individual quota reached. Resets in 4h58m36s.'), 4 * 3600 + 58 * 60 + 36);
    assert.equal(parseResetDurationSeconds('RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 4h57m45s.'), 4 * 3600 + 57 * 60 + 45);
    assert.equal(parseResetDurationSeconds('Resets in 2m10s'), 130);
});
test('parseResetDurationSeconds: parses short rate-limit windows accurately', () => {
    assert.equal(parseResetDurationSeconds('Rate limit exceeded. Resets in 45s'), 45);
    assert.equal(parseResetDurationSeconds('Please retry in 30 seconds'), 30);
    assert.equal(parseResetDurationSeconds('Individual quota reached without duration'), null);
});
//# sourceMappingURL=quota-reset-parser.test.js.map