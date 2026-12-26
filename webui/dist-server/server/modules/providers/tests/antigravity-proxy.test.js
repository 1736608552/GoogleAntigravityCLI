import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_IDLE_TIMEOUT_MS, getProxyHealthStatusAsync, invalidateUrnBalanceCache, markProxyDegraded, parseMatchedCountryFromText, proxyHealthState, readMatchedCountryFromLog, resolveProxyTogglePaths, resolveUrnAuthPaths, resolveUrnSocksBin, resolveUrnSocksLog, } from '../../../modules/providers/list/antigravity/antigravity-proxy.js';
test('parseMatchedCountryFromText picks the latest match and filters stale mismatched country when offset is absent', () => {
    const sample = [
        'country matched "United States", provider count 30000',
        'country matched "United Kingdom", provider count 575',
    ].join('\n');
    assert.deepEqual(parseMatchedCountryFromText(sample, 'United Kingdom', false), {
        activeCountry: 'United Kingdom',
        activeProviderCount: 575,
    });
    // 非当前启动偏移时，若日志尾部国家与目标配置国家不一致，拒绝返回历史旧国家
    assert.deepEqual(parseMatchedCountryFromText(sample, 'Japan', false), {
        activeProviderCount: null,
    });
    // 来自当前启动偏移量时，应原样采信最新一次匹配
    assert.deepEqual(parseMatchedCountryFromText(sample, 'Japan', true), {
        activeCountry: 'United Kingdom',
        activeProviderCount: 575,
    });
});
test('readMatchedCountryFromLog reads from offsetHint or trailing window without returning pre-offset stale lines', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'urn-proxy-log-'));
    const logPath = path.join(tmpDir, 'socks.log');
    try {
        const oldContent = 'country matched "United States", provider count 35000\nmy clientID: old\n';
        fs.writeFileSync(logPath, oldContent, 'utf8');
        const offsetAtNewSpawn = fs.statSync(logPath).size;
        // 刚启动尚未输出新 country matched 时，不可回退读取 offset 之前的美国历史日志
        const beforeReady = await readMatchedCountryFromLog([logPath], offsetAtNewSpawn, 'Japan');
        assert.deepEqual(beforeReady, { activeProviderCount: null });
        // 写入当前进程新日志后再读取，应命中日本而非历史美国
        fs.appendFileSync(logPath, 'country matched "Japan", provider count 1380\n', 'utf8');
        const afterReady = await readMatchedCountryFromLog([logPath], offsetAtNewSpawn, 'Japan');
        assert.deepEqual(afterReady, {
            activeCountry: 'Japan',
            activeProviderCount: 1380,
        });
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
test('getProxyHealthStatusAsync does not fake healthy=true when unverified or when port is not listening', async () => {
    const snapshot = { ...proxyHealthState };
    const server = net.createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const testPort = addr.port;
    try {
        // 模拟刚启动尚未完成探测：lastCheckTime === 0 且 healthy === false
        proxyHealthState.lastCheckTime = 0;
        proxyHealthState.healthy = false;
        proxyHealthState.latencyMs = 0;
        proxyHealthState.probeState = 'probing';
        proxyHealthState.isRotating = false;
        proxyHealthState.message = '节点初始化握手中';
        const probingStatus = await getProxyHealthStatusAsync(testPort, null);
        assert.equal(probingStatus.healthy, false);
        assert.equal(probingStatus.probeState, 'probing');
        // 标记链路受损后应精确反映 failed 状态
        markProxyDegraded('模拟合约建连失败');
        const failedStatus = await getProxyHealthStatusAsync(testPort, null);
        assert.equal(failedStatus.healthy, false);
        assert.equal(failedStatus.probeState, 'failed');
        assert.equal(failedStatus.message, '模拟合约建连失败');
        // 释放端口后，异步探测应回落为 sleeping + healthy=false
        await new Promise((resolve) => server.close(() => resolve()));
        const sleepingStatus = await getProxyHealthStatusAsync(testPort, null);
        assert.equal(sleepingStatus.healthy, false);
        assert.equal(sleepingStatus.probeState, 'sleeping');
    }
    finally {
        try {
            server.close();
        }
        catch (_) { }
        Object.assign(proxyHealthState, snapshot);
        invalidateUrnBalanceCache();
    }
});
test('DEFAULT_IDLE_TIMEOUT_MS is configured to 30 minutes (1,800,000 ms)', () => {
    assert.equal(DEFAULT_IDLE_TIMEOUT_MS, 30 * 60_000);
});
test('proxy and URnetwork paths stay isolated inside independent fnOS package env', () => {
    const saved = {
        TRIM_APPDEST: process.env.TRIM_APPDEST,
        TRIM_PKGHOME: process.env.TRIM_PKGHOME,
        TRIM_PKGVAR: process.env.TRIM_PKGVAR,
    };
    try {
        process.env.TRIM_APPDEST = '/vol1/@appcenter/google-antigravity-cli';
        process.env.TRIM_PKGHOME = '/vol1/@apphome/google-antigravity-cli';
        process.env.TRIM_PKGVAR = '/vol1/@appdata/google-antigravity-cli';
        const togglePaths = resolveProxyTogglePaths();
        assert.ok(togglePaths.includes('/vol1/@appdata/google-antigravity-cli/etc/proxy-toggle.txt'));
        assert.ok(!togglePaths.some((p) => p.includes('GoogleAntigravityCLI')));
        const authPaths = resolveUrnAuthPaths();
        assert.ok(authPaths.includes('/vol1/@appdata/google-antigravity-cli/etc/urn-auth.env'));
        assert.ok(!authPaths.some((p) => p.includes('GoogleAntigravityCLI')));
        assert.equal(resolveUrnSocksBin(), '/vol1/@appcenter/google-antigravity-cli/urnetwork/urnetwork-socks');
        assert.equal(resolveUrnSocksLog(), '/vol1/@appdata/google-antigravity-cli/urnetwork-socks.log');
    }
    finally {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined)
                delete process.env[k];
            else
                process.env[k] = v;
        }
    }
});
//# sourceMappingURL=antigravity-proxy.test.js.map