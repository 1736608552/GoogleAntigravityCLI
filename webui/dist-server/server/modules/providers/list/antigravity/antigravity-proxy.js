import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
const sleepAsync = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LEGACY_SHARED_BASE_DIR = '/vol1/@apphome/GoogleAntigravityCLI';
const LEGACY_CLAUDE_WORKSPACE_DIR = '/vol5/@apphome/claude code/workspace/claudecodeui';
function resolveAppBaseDir() {
    return process.env.TRIM_APPDEST?.trim() || path.dirname(process.cwd());
}
function isLegacySharedDeployment() {
    if (process.env.TRIM_APPDEST?.trim() ||
        process.env.TRIM_PKGHOME?.trim() ||
        process.env.TRIM_PKGVAR?.trim()) {
        return false;
    }
    const cwd = path.resolve(process.cwd());
    const baseDir = path.resolve(resolveAppBaseDir());
    const legacyRoot = path.resolve(LEGACY_SHARED_BASE_DIR);
    return baseDir === legacyRoot || cwd === path.join(legacyRoot, 'webui');
}
/**
 * Resolves proxy-toggle.txt candidates for the current deployment only.
 * Legacy shared paths are appended solely when running inside the legacy 3100 instance.
 * Used by AntigravityProxy and unit tests in antigravity-proxy.test.ts.
 */
export function resolveProxyTogglePaths() {
    const pkgVar = process.env.TRIM_PKGVAR?.trim();
    const appDest = process.env.TRIM_APPDEST?.trim();
    const webuiDir = appDest ? path.join(appDest, 'webui') : process.cwd();
    const paths = [
        ...(pkgVar ? [path.join(pkgVar, 'etc', 'proxy-toggle.txt')] : []),
        path.join(webuiDir, 'proxy-toggle.txt'),
        ...(isLegacySharedDeployment()
            ? [
                path.join(LEGACY_SHARED_BASE_DIR, 'proxy-toggle.txt'),
                path.join(LEGACY_CLAUDE_WORKSPACE_DIR, 'proxy-toggle.txt'),
            ]
            : []),
    ];
    return Array.from(new Set(paths));
}
/**
 * Resolves urn-auth.env candidates for the current deployment only.
 * Used by AntigravityProxy and unit tests in antigravity-proxy.test.ts.
 */
export function resolveUrnAuthPaths() {
    const pkgVar = process.env.TRIM_PKGVAR?.trim();
    const appDest = process.env.TRIM_APPDEST?.trim();
    const webuiDir = appDest ? path.join(appDest, 'webui') : process.cwd();
    const paths = [
        ...(pkgVar ? [path.join(pkgVar, 'etc', 'urn-auth.env')] : []),
        path.join(webuiDir, 'data', 'urn-auth.env'),
        ...(isLegacySharedDeployment()
            ? [
                path.join(LEGACY_SHARED_BASE_DIR, 'data', 'urn-auth.env'),
                path.join(LEGACY_CLAUDE_WORKSPACE_DIR, 'data', 'urn-auth.env'),
            ]
            : []),
    ];
    return Array.from(new Set(paths));
}
/**
 * Resolves the URnetwork SOCKS5 binary path for the current deployment.
 * Used by AntigravityProxy and unit tests in antigravity-proxy.test.ts.
 */
export function resolveUrnSocksBin() {
    const localBin = path.join(resolveAppBaseDir(), 'urnetwork', 'urnetwork-socks');
    if (fs.existsSync(localBin) || !isLegacySharedDeployment()) {
        return localBin;
    }
    return path.join(LEGACY_SHARED_BASE_DIR, 'urnetwork', 'urnetwork-socks');
}
/**
 * Resolves the URnetwork SOCKS5 log path inside TRIM_PKGVAR (for fnOS packages)
 * or under the current instance's urnetwork directory.
 * Used by AntigravityProxy and unit tests in antigravity-proxy.test.ts.
 */
export function resolveUrnSocksLog() {
    const pkgVar = process.env.TRIM_PKGVAR?.trim();
    if (pkgVar) {
        return path.join(pkgVar, 'urnetwork-socks.log');
    }
    return path.join(resolveAppBaseDir(), 'urnetwork', 'socks.log');
}
function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
export function readUrnAuth() {
    const fallback = {
        userAuth: '',
        password: '',
        country: 'United States',
        region: '',
        city: '',
        providerId: '',
        stable: false,
        privacy: true,
        quantum: true,
    };
    for (const filePath of resolveUrnAuthPaths()) {
        try {
            if (fs.existsSync(filePath)) {
                const txt = fs.readFileSync(filePath, 'utf8');
                const map = {};
                for (const line of txt.split(/\r?\n/)) {
                    const trimmed = line.trim();
                    if (!trimmed || trimmed.startsWith('#'))
                        continue;
                    const idx = trimmed.indexOf('=');
                    if (idx !== -1) {
                        map[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
                    }
                }
                const userAuth = map['URN_USER_AUTH'] || process.env.URN_DEFAULT_USER || '';
                const password = map['URN_PASSWORD'] || process.env.URN_DEFAULT_PASS || '';
                return {
                    userAuth,
                    password,
                    hasPassword: Boolean(password),
                    country: map['URN_COUNTRY'] || 'United States',
                    region: map['URN_REGION'] || '',
                    city: map['URN_CITY'] || '',
                    providerId: map['URN_PROVIDER_ID'] || '',
                    stable: map['URN_STABLE'] === 'true',
                    privacy: map['URN_PRIVACY'] !== 'false',
                    quantum: map['URN_QUANTUM'] !== 'false',
                };
            }
        }
        catch (_) { }
    }
    return {
        ...fallback,
    };
}
export function writeUrnAuth(vals) {
    const cur = readUrnAuth();
    // 防御性设计：如果传入账号或密码为空，自动保留已有凭据，严防被清空
    const safeUserAuth = (vals.userAuth && vals.userAuth.trim()) ? vals.userAuth.trim() : (cur.userAuth || '');
    const safePassword = (vals.password && vals.password.trim()) ? vals.password.trim() : (cur.password || '');
    const v = { ...cur, ...vals, userAuth: safeUserAuth, password: safePassword };
    const lines = [
        '# URnetwork SOCKS5 代理凭据（由系统设置面板写入，.gitignore 忽略不外传）',
        `URN_USER_AUTH="${v.userAuth}"`,
        `URN_PASSWORD="${v.password || ''}"`,
        `URN_COUNTRY="${v.country || 'United States'}"`,
        `URN_REGION="${v.region || ''}"`,
        `URN_CITY="${v.city || ''}"`,
        `URN_PROVIDER_ID="${v.providerId || ''}"`,
        `URN_STABLE="${v.stable ? 'true' : 'false'}"`,
        `URN_PRIVACY="${v.privacy ? 'true' : 'false'}"`,
        `URN_QUANTUM="${v.quantum ? 'true' : 'false'}"`,
    ];
    const content = lines.join('\n') + '\n';
    for (const filePath of resolveUrnAuthPaths()) {
        try {
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            fs.writeFileSync(filePath, content, 'utf8');
        }
        catch (_) { }
    }
}
const SLEEP_LOCK_FILE = '/tmp/urn-sleeping.lock';
/** Used by AntigravityProxy idle scheduling and unit tests in antigravity-proxy.test.ts. */
export const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60_000; // 空闲 30 分钟无对话自动断开进入休眠
/**
 * 空闲休眠窗口（Scale-to-Zero）。
 * 默认及上限均为 30 分钟，避免短时间内反复断开与冷启动。
 */
const MAX_IDLE_TIMEOUT_MS = DEFAULT_IDLE_TIMEOUT_MS;
const FAST_REWAKE_MS = 120_000;
const SLOW_REWAKE_MS = DEFAULT_IDLE_TIMEOUT_MS;
/** 预热后一直没发起对话的自动休眠窗口：比正常空闲窗口更短，避免空跑占额度 */
const PREWARM_HOLD_MS = 45_000;
/**
 * 唤醒后确认「合约真的可用」的探测上限。
 * 端口 0.5s 就监听，但首个合约中位 4.2s 后才可用——只看端口就是假就绪。
 * 这是一次性探测，绝不是后台轮询（后台 10s Ping 已按用户要求彻底取消，不能死灰复燃）。
 * 上限取 10s：实测合约冷启动中位 4.2s，加上对 Google 的 TLS 握手约 1.6s，8s 余量偏紧。
 * 探测失败也不阻断对话，只是退回「端口监听即放行」的旧行为。
 */
const READY_PROBE_TIMEOUT_MS = 10_000;
const READY_PROBE_HOST = 'www.google.com';
let activeTurnsCount = 0;
let idleTimer = null;
let idleState = 'sleeping';
let idleTargetTimestamp = 0;
let idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS;
let lastSleepAt = 0;
let prewarmTimer = null;
let readyWaiter = null;
let proxyGeneration = 0;
let startInFlight = null;
let stopInFlight = null;
let rotateInFlight = null;
let lastSpawnLogOffset = null;
let lastSpawnCountry = null;
const LOG_MATCH_WINDOW_BYTES = 256 * 1024;
const MAX_SOCKS_LOG_BYTES = 10 * 1024 * 1024;
/**
 * 从日志文本尾部提取最后一条 `country matched` 记录。
 * 若没有当前进程的起始偏移句柄（如服务重启后继承外部进程），且命中的历史国家与当前目标配置不一致，
 * 则视为历史旧进程残余日志，不覆盖当前配置国家，避免前端出口显示张冠李戴。
 */
export function parseMatchedCountryFromText(text, expectedCountry, fromCurrentSpawnOffset = false) {
    const regex = /country matched "([^"]+)", provider count (\d+)/g;
    let lastMatch = null;
    let match;
    while ((match = regex.exec(text)) !== null) {
        lastMatch = match;
    }
    if (!lastMatch) {
        return { activeProviderCount: null };
    }
    const matchedCountry = lastMatch[1];
    const count = parseInt(lastMatch[2], 10);
    if (!fromCurrentSpawnOffset &&
        expectedCountry &&
        matchedCountry.toLowerCase() !== expectedCountry.trim().toLowerCase()) {
        return { activeProviderCount: null };
    }
    return {
        activeCountry: matchedCountry,
        activeProviderCount: Number.isFinite(count) ? count : null,
    };
}
/**
 * 从 `socks.log` 增量片段或尾部安全窗口（最多 256KB）解析当前节点的国家与节点池规模，
 * 避免对数十 MB 的累积日志文件执行全量 grep 阻塞与错读陈旧日志。
 */
export async function readMatchedCountryFromLog(logPaths = [resolveUrnSocksLog(), '/tmp/urn-socks.log'], offsetHint = lastSpawnLogOffset, expectedCountry) {
    for (let i = 0; i < logPaths.length; i++) {
        const lp = logPaths[i];
        try {
            const stat = await fs.promises.stat(lp);
            if (!stat.isFile() || stat.size === 0)
                continue;
            const useOffsetHint = i === 0 && offsetHint !== null && offsetHint >= 0 && offsetHint <= stat.size;
            const startByte = useOffsetHint
                ? offsetHint
                : Math.max(0, stat.size - LOG_MATCH_WINDOW_BYTES);
            const length = stat.size - startByte;
            if (length <= 0) {
                if (useOffsetHint) {
                    return { activeProviderCount: null };
                }
                continue;
            }
            const handle = await fs.promises.open(lp, 'r');
            try {
                const buf = Buffer.allocUnsafe(length);
                const { bytesRead } = await handle.read(buf, 0, length, startByte);
                const slice = buf.toString('utf8', 0, bytesRead);
                const parsed = parseMatchedCountryFromText(slice, expectedCountry, useOffsetHint);
                if (parsed.activeCountry) {
                    return parsed;
                }
                if (useOffsetHint) {
                    // 当前进程刚启动但尚未完成国家握手：绝不回退旧日志
                    return { activeProviderCount: null };
                }
            }
            finally {
                await handle.close();
            }
        }
        catch (_) { }
    }
    return { activeProviderCount: null };
}
export async function getProxyStatus() {
    const urn = readUrnAuth();
    const proxyToggle = getProxyToggle();
    const [socksListening, ctrlStatus] = await Promise.all([
        isSocksListeningAsync(19999),
        queryControlStatusAsync(),
    ]);
    let activeProviderCount = null;
    let activeCountry = urn.country || 'United States';
    // 只有在代理正在监听运行时，才从本轮日志窗口解析实际握手的节点信息
    if (socksListening) {
        const targetCountry = lastSpawnCountry || ctrlStatus?.country || urn.country || 'United States';
        activeCountry = targetCountry;
        const matched = await readMatchedCountryFromLog(undefined, lastSpawnLogOffset, targetCountry);
        if (matched.activeCountry) {
            activeCountry = matched.activeCountry;
            activeProviderCount = matched.activeProviderCount;
        }
    }
    else {
        // 代理未监听时直接反映当前配置的目标国家，避免被历史日志误导
        activeCountry = urn.country || 'United States';
    }
    let currentIdleState = idleState;
    if (!socksListening || ctrlStatus?.sleeping) {
        currentIdleState = 'sleeping';
    }
    else if (activeTurnsCount > 0) {
        currentIdleState = 'active';
    }
    else {
        if (proxyToggle === 'yes' && !idleTimer && !prewarmTimer) {
            // 外部请求或自唤醒触发控制面恢复后若尚未挂载回收定时器，兜底启动空闲休眠倒计时
            armIdleSleepTimer(idleTimeoutMs);
        }
        if (currentIdleState === 'sleeping') {
            currentIdleState = 'idle';
        }
    }
    const idleSecondsRemaining = currentIdleState === 'idle' && idleTargetTimestamp > Date.now()
        ? Math.max(0, Math.round((idleTargetTimestamp - Date.now()) / 1000))
        : 0;
    return {
        enabled: proxyToggle === 'yes',
        mode: proxyToggle,
        socksPort: 19999,
        socksListening,
        userAuth: urn.userAuth,
        country: urn.country,
        region: urn.region,
        city: urn.city,
        stable: urn.stable,
        privacy: urn.privacy,
        quantum: urn.quantum,
        activeProviderCount,
        activeCountry,
        scaleToZero: true,
        idleState: currentIdleState,
        idleSecondsRemaining,
        activeTurns: activeTurnsCount,
        health: await getProxyHealthStatusAsync(19999, ctrlStatus),
    };
}
export async function restartProxy() {
    await stopUrnSocksInstant({ skipCloudCleanup: true, preserveHealthState: true, forceProcessStop: true });
    const toggle = getProxyToggle();
    if (toggle !== 'yes') {
        resetHealthToSleeping('直连模式（代理已断开）');
        return {
            ok: false,
            killed: 0,
            message: '当前处于直连模式，请先切换为「🌐 代理」模式后再启动代理',
        };
    }
    clearPrewarmTimer();
    const startRes = await startUrnSocksInstant();
    if (startRes.socksListening) {
        if (activeTurnsCount > 0) {
            idleState = 'active';
            idleTargetTimestamp = 0;
        }
        else {
            armIdleSleepTimer(idleTimeoutMs);
        }
        const probeGen = proxyGeneration;
        void waitSocksReady().then((r) => {
            if (proxyGeneration !== probeGen)
                return;
            updateHealthFromProbe(r.ok, r.ms, r.ok ? `合约握手就绪 (${r.ms}ms)` : `重启后合约握手异常: ${r.reason}`);
        });
    }
    return {
        ok: startRes.ok,
        killed: 1,
        message: startRes.message || '已优雅重启 SOCKS5 代理并重新同步最新配置',
    };
}
export function getProxyToggle() {
    for (const filePath of resolveProxyTogglePaths()) {
        try {
            if (fs.existsSync(filePath)) {
                const raw = fs.readFileSync(filePath, 'utf8').trim().toLowerCase();
                return raw === 'no' || raw === 'off' || raw === 'false' ? 'no' : 'yes';
            }
        }
        catch (_) { }
    }
    return 'yes';
}
// 异步版端口探测：execFileSync 每次 fork 都阻塞事件循环（HTTP/WS 全部卡住），
// 一律使用异步版本，彻底避免卡死事件循环。
export async function isSocksListeningAsync(port = 19999) {
    try {
        const { stdout } = await execFileAsync('ss', ['-tln', `sport = :${port}`]);
        return stdout.includes(`:${port} `);
    }
    catch (_) {
        return false;
    }
}
const URN_CONTROL_ADDR = '127.0.0.1:19998';
const URN_CONTROL_URL = `http://${URN_CONTROL_ADDR}`;
const URN_LOW_FOOTPRINT_MAX_EXITS = 2;
const URN_RELIABILITY_FILE = '/tmp/urn-reliability.json';
let awakeInFlight = null;
let cachedControlSupported = null;
function ensureReliabilityConfigFile(stable = false) {
    try {
        const payload = {
            standingReserve: false,
            busyProbe: false,
            providerProbe: false,
            evaluationPoolMultiple: 1,
            heartbeatIntervalMs: 0,
            affinityStickyPastCap: stable,
            tcpSequenceIdleTimeoutMs: stable ? 1_800_000 : 0,
        };
        fs.writeFileSync(URN_RELIABILITY_FILE, JSON.stringify(payload, null, 2) + '\n', 'utf8');
        return URN_RELIABILITY_FILE;
    }
    catch (_) {
        return null;
    }
}
async function queryControlStatusAsync() {
    try {
        const res = await fetch(`${URN_CONTROL_URL}/status`, {
            signal: AbortSignal.timeout(1000),
        });
        if (!res.ok)
            return null;
        const data = (await res.json());
        if (data && typeof data.sleeping === 'boolean') {
            cachedControlSupported = true;
            return data;
        }
    }
    catch (_) { }
    return null;
}
async function sendControlActionAsync(action, timeoutMs = 8000) {
    try {
        const res = await fetch(`${URN_CONTROL_URL}/actions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action }),
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok)
            return null;
        const data = (await res.json());
        return {
            ok: Boolean(data?.ok),
            sleeping: data?.sleeping,
            wakeMs: data?.wakeMs,
            error: data?.error,
        };
    }
    catch (_) {
        return null;
    }
}
/**
 * 精准列举当前仍在运行的 `urnetwork-socks` 二进制进程 PID（排除自身进程与无关命令行匹配）。
 */
async function listRunningUrnSocksPidsAsync() {
    const pidSet = new Set();
    const socksBin = resolveUrnSocksBin();
    const pattern = `^${escapeRegex(socksBin)}(\\s|$)`;
    for (const args of [['-f', pattern], ['-x', 'urnetwork-socks']]) {
        try {
            const { stdout } = await execFileAsync('pgrep', args);
            for (const line of stdout.trim().split('\n')) {
                const pid = Number(line.trim());
                if (Number.isInteger(pid) && pid > 1 && pid !== process.pid) {
                    pidSet.add(pid);
                }
            }
        }
        catch (_) { }
    }
    return Array.from(pidSet);
}
/**
 * 仅在确认无活跃 `urnetwork-socks` 进程写入时对超过 10MB 的日志执行轮转，防止数十 MB 历史日志拖慢排查与解析。
 */
function rotateOversizedLogSyncIfSafe() {
    try {
        const socksLog = resolveUrnSocksLog();
        if (!fs.existsSync(socksLog))
            return;
        const stat = fs.statSync(socksLog);
        if (stat.size <= MAX_SOCKS_LOG_BYTES)
            return;
        const backupPath = `${socksLog}.1`;
        fs.renameSync(socksLog, backupPath);
    }
    catch (_) { }
}
/**
 * 拉起 urnetwork-socks 进程。按需启动、回退启动、换节点三条路径都走这里。
 *
 * 使用数组参数的 `spawn(..., { detached: true })` 直接执行二进制，彻底避免 shell 拼接注入与参数转义错误；
 * 同时通过环境变量传递 USER_AUTH / PASSWORD（及已缓存 JWT 以跳过首次密码登录接口），不出现在 argv 中。
 */
function spawnUrnSocks(urn, options) {
    if (!options?.skipLogRotate) {
        rotateOversizedLogSyncIfSafe();
    }
    proxyGeneration += 1;
    lastSpawnCountry = urn.country || 'United States';
    const socksBin = resolveUrnSocksBin();
    const socksLog = resolveUrnSocksLog();
    try {
        fs.mkdirSync(path.dirname(socksLog), { recursive: true });
        lastSpawnLogOffset = fs.existsSync(socksLog) ? fs.statSync(socksLog).size : 0;
    }
    catch (_) {
        lastSpawnLogOffset = 0;
    }
    resetHealthForNewProcess();
    const reliabilityFile = ensureReliabilityConfigFile(urn.stable);
    const args = [
        '--addr=127.0.0.1:19999',
        `--country=${urn.country || 'United States'}`,
        `--max-exits=${URN_LOW_FOOTPRINT_MAX_EXITS}`,
        `--control=${URN_CONTROL_ADDR}`,
    ];
    if (reliabilityFile) {
        args.push(`--reliability=${reliabilityFile}`);
    }
    if (!options?.countryOnly) {
        if (urn.region)
            args.push(`--region=${urn.region}`);
        if (urn.city)
            args.push(`--city=${urn.city}`);
        if (urn.providerId)
            args.push(`--provider-id=${urn.providerId}`);
    }
    const env = {
        ...process.env,
        USER_AUTH: urn.userAuth,
        PASSWORD: urn.password,
    };
    if (cachedUrnJwt &&
        cachedUrnJwt.userAuth === urn.userAuth &&
        (Date.now() - cachedUrnJwt.timestamp) < JWT_CACHE_TTL_MS) {
        env.JWT = cachedUrnJwt.jwt;
    }
    let logFd = null;
    try {
        logFd = fs.openSync(socksLog, 'a');
        const child = spawn(socksBin, args, {
            detached: true,
            stdio: ['ignore', logFd, logFd],
            env,
        });
        child.unref();
    }
    finally {
        if (logFd !== null) {
            try {
                fs.closeSync(logFd);
            }
            catch (_) { }
        }
    }
}
async function startUrnSocksInstantInternal() {
    // 若当前正在轮换节点，等待其完成，彻底消灭换节点与按需唤醒并发拉起双进程注册多设备的问题
    if (rotateInFlight) {
        await rotateInFlight.catch(() => false);
    }
    const toggle = getProxyToggle();
    if (toggle === 'no') {
        return { ok: false, message: '当前设置处于直连状态，严禁拉起代理', socksListening: false };
    }
    if (await isSocksListeningAsync(19999)) {
        const ctrlStatus = await queryControlStatusAsync();
        if (ctrlStatus?.sleeping) {
            resetHealthForNewProcess();
            const wakeRes = await sendControlActionAsync('wake', 8000);
            if (wakeRes?.ok) {
                startProxyHealthWatchdog();
                const wakeMs = typeof wakeRes.wakeMs === 'number' ? wakeRes.wakeMs : 0;
                if (wakeMs > 0) {
                    proxyHealthState.message = `热唤醒就绪 (${wakeMs}ms)`;
                }
                return {
                    ok: true,
                    message: wakeMs > 0 ? `SOCKS5 代理已热唤醒就绪 (${wakeMs}ms)` : 'SOCKS5 代理已热唤醒就绪',
                    socksListening: true,
                    warmWoken: true,
                };
            }
        }
        startProxyHealthWatchdog();
        return { ok: true, message: 'SOCKS5 代理已在运行中', socksListening: true };
    }
    const urn = readUrnAuth();
    if (!urn.userAuth || !urn.password) {
        return { ok: false, message: '未配置代理账号或密码', socksListening: false };
    }
    if (!fs.existsSync(resolveUrnSocksBin())) {
        return { ok: false, message: '代理核心程序不存在', socksListening: false };
    }
    // 冷启动前若还没有内存 JWT，先在后台尝试预热或直接使用账号密码启动
    try {
        const existingPids = await listRunningUrnSocksPidsAsync();
        spawnUrnSocks(urn, { skipLogRotate: existingPids.length > 0 });
        const start = Date.now();
        while (Date.now() - start < 3000) {
            if (await isSocksListeningAsync(19999)) {
                startProxyHealthWatchdog();
                return { ok: true, message: 'SOCKS5 代理已按需瞬间启动', socksListening: true };
            }
            await sleepAsync(150);
        }
        // 若锁定单节点导致连接超时，自动回退到国家级智能选点重试，提高稳定性
        if (urn.providerId) {
            await terminateUrnSocksPidsGracefully(await listRunningUrnSocksPidsAsync(), 800);
            spawnUrnSocks(urn, { countryOnly: true, skipLogRotate: true });
            const retryStart = Date.now();
            while (Date.now() - retryStart < 3000) {
                if (await isSocksListeningAsync(19999)) {
                    startProxyHealthWatchdog();
                    return { ok: true, message: '已自动切换至同区优选节点并启动代理', socksListening: true };
                }
                await sleepAsync(150);
            }
        }
    }
    catch (err) {
        return { ok: false, message: '启动代理异常: ' + (err?.message || '未知错误'), socksListening: false };
    }
    const listening = await isSocksListeningAsync(19999);
    if (listening) {
        startProxyHealthWatchdog();
    }
    return { ok: listening, message: listening ? 'SOCKS5 代理已按需启动' : '代理启动中...', socksListening: listening };
}
export async function startUrnSocksInstant() {
    if (startInFlight) {
        return startInFlight;
    }
    startInFlight = startUrnSocksInstantInternal().finally(() => {
        startInFlight = null;
    });
    return startInFlight;
}
/**
 * 经本地 SOCKS5 做一次 CONNECT + TLS 握手，用来判断「合约是否真的可用」。
 *
 * 为什么 CONNECT 成功就等于合约可用：端口监听后，SOCKS 会收下 CONNECT 请求并在内部等合约
 * （最长 30s），合约建好才回成功。所以这一步成功，等价于出口传输已就绪。
 * 只握手、不发 HTTP 请求，每次唤醒只有几 KB，不是流量负担。
 */
function probeSocksTlsOnce(host, port, timeoutMs, socksPort = 19999) {
    return new Promise((resolve) => {
        const started = Date.now();
        let settled = false;
        let stage = 'greeting';
        let raw;
        let secure = null;
        let timer = null;
        const finish = (ok, reason) => {
            if (settled)
                return;
            settled = true;
            if (timer)
                clearTimeout(timer);
            if (secure)
                secure.destroy();
            raw.destroy();
            resolve({ ok, ms: Date.now() - started, reason });
        };
        const onError = (e) => finish(false, String(e?.code || e?.message || 'socket error'));
        const onClose = () => finish(false, stage === 'tls' ? 'TLS 阶段连接被关闭' : '连接提前关闭');
        const onData = (chunk) => {
            if (stage === 'greeting') {
                if (chunk.length < 2 || chunk[0] !== 0x05)
                    return finish(false, '非 SOCKS5 响应');
                if (chunk[1] !== 0x00)
                    return finish(false, 'SOCKS5 要求认证');
                stage = 'request';
                const hostBuf = Buffer.from(host, 'utf8');
                // VER=5 CMD=CONNECT RSV=0 ATYP=DOMAINNAME
                raw.write(Buffer.concat([
                    Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]),
                    hostBuf,
                    Buffer.from([port >> 8, port & 0xff]),
                ]));
                return;
            }
            if (stage === 'request') {
                if (chunk.length < 2)
                    return;
                if (chunk[1] !== 0x00)
                    return finish(false, `SOCKS5 CONNECT 被拒绝(code=${chunk[1]})`);
                stage = 'tls';
                // 升级为 TLS 后数据归 TLS 层，必须摘掉 raw 上的监听，否则会和 TLS 层抢数据
                raw.removeListener('data', onData);
                raw.removeListener('error', onError);
                raw.removeListener('close', onClose);
                secure = tls.connect({ socket: raw, servername: host }, () => finish(true, 'TLS 握手成功'));
                secure.on('error', (e) => finish(false, `TLS: ${e?.code || e?.message || 'error'}`));
            }
        };
        try {
            raw = net.connect({ host: '127.0.0.1', port: socksPort });
        }
        catch (e) {
            return resolve({ ok: false, ms: 0, reason: e?.message || 'connect 失败' });
        }
        raw.setTimeout(timeoutMs, () => finish(false, '等待超时'));
        raw.on('error', onError);
        raw.on('close', onClose);
        raw.on('data', onData);
        raw.on('connect', () => raw.write(Buffer.from([0x05, 0x01, 0x00]))); // 无认证
        timer = setTimeout(() => finish(false, '等待超时'), timeoutMs);
    });
}
/**
 * 等到代理「真的可用」为止，上限 READY_PROBE_TIMEOUT_MS。
 * 并发调用共享同一次探测，避免多个回合同时唤醒时重复握手。
 */
export async function waitSocksReady(timeoutMs = READY_PROBE_TIMEOUT_MS, socksPort = 19999) {
    if (!(await isSocksListeningAsync(socksPort)))
        return { ok: false, ms: 0, reason: '端口未监听' };
    if (readyWaiter)
        return readyWaiter;
    readyWaiter = probeSocksTlsOnce(READY_PROBE_HOST, 443, timeoutMs, socksPort).finally(() => {
        readyWaiter = null;
    });
    return readyWaiter;
}
function clearPrewarmTimer() {
    if (prewarmTimer) {
        clearTimeout(prewarmTimer);
        prewarmTimer = null;
    }
}
/**
 * 预热后 PREWARM_HOLD_MS 内没发起对话就自动休眠。
 * 这就是「预热不会比现在更费」的保证：空跑的存活时间比正常空闲窗口还短。
 */
function armPrewarmExpiry() {
    clearPrewarmTimer();
    // 对外状态与普通空闲期保持一致：面板上照常显示「空闲 + 剩余秒数」，不会出现「在运行却显示休眠」
    idleState = 'idle';
    idleTargetTimestamp = Date.now() + PREWARM_HOLD_MS;
    prewarmTimer = setTimeout(() => {
        prewarmTimer = null;
        if (activeTurnsCount === 0) {
            console.log(`[Scale-to-Zero] 🌿 预热后 ${PREWARM_HOLD_MS / 1000} 秒内未发起对话，代理自动休眠`);
            void sleepProxyNow();
        }
    }, PREWARM_HOLD_MS);
}
/** 每次从休眠中被唤醒时调用，按「断开了多久才回来」调整空闲窗口 */
function noteProxyWake() {
    if (!lastSleepAt)
        return;
    const gap = Date.now() - lastSleepAt;
    const before = idleTimeoutMs;
    if (gap < FAST_REWAKE_MS) {
        idleTimeoutMs = Math.min(idleTimeoutMs * 2, MAX_IDLE_TIMEOUT_MS);
    }
    else if (gap > SLOW_REWAKE_MS) {
        idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS;
    }
    lastSleepAt = 0;
    if (idleTimeoutMs !== before) {
        console.log(`[Scale-to-Zero] 📈 空闲窗口自适应：${before / 1000}s → ${idleTimeoutMs / 1000}s（距上次休眠 ${Math.round(gap / 1000)}s）`);
    }
}
/**
 * 远程调用 BringYour 官方云端 API，强制注销所有残留的 SOCKS5 客户端设备，彻底秒级释放质押流量
 */
export async function cleanupCloudSocksClients() {
    const urn = readUrnAuth();
    if (!urn.userAuth || !urn.password)
        return 0;
    try {
        const loginRes = await fetch('https://api.bringyour.com/auth/login-with-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user_auth: urn.userAuth, password: urn.password }),
        });
        if (!loginRes.ok)
            return 0;
        const loginJson = await loginRes.json();
        const jwt = loginJson?.network?.by_jwt;
        if (!jwt)
            return 0;
        const clientsRes = await fetch('https://api.bringyour.com/network/clients', {
            headers: { Authorization: `Bearer ${jwt}` },
        });
        if (!clientsRes.ok)
            return 0;
        const clientsJson = await clientsRes.json();
        const clients = clientsJson?.clients || [];
        let removed = 0;
        for (const c of clients) {
            if (c.device_spec === 'socks5' || String(c.description || '').toLowerCase().includes('socks')) {
                try {
                    const delRes = await fetch('https://api.bringyour.com/network/remove-client', {
                        method: 'POST',
                        headers: {
                            Authorization: `Bearer ${jwt}`,
                            'Content-Type': 'application/json',
                        },
                        body: JSON.stringify({ client_id: c.client_id }),
                    });
                    if (delRes.ok) {
                        removed++;
                    }
                }
                catch (_) { }
            }
        }
        if (removed > 0) {
            console.log(`[Scale-to-Zero] ☁️ 已成功向 BringYour 云端强制注销 ${removed} 个 SOCKS5 设备，质押流量已秒级回收！`);
        }
        return removed;
    }
    catch (err) {
        console.warn('[Scale-to-Zero] 远程云端注销异常:', err?.message);
        return 0;
    }
}
async function terminateUrnSocksPidsGracefully(pids, graceWaitMs = 4000, forceSignal = 'SIGTERM') {
    if (pids.length === 0)
        return;
    // 1. 先发 SIGINT 触发 Go 内部退网与合约质押退还
    for (const pid of pids) {
        try {
            process.kill(pid, 'SIGINT');
        }
        catch (_) { }
    }
    const deadline = Date.now() + graceWaitMs;
    while (Date.now() < deadline) {
        let anyAlive = false;
        for (const pid of pids) {
            try {
                process.kill(pid, 0);
                anyAlive = true;
                break;
            }
            catch (_) { }
        }
        if (!anyAlive && !(await isSocksListeningAsync(19999))) {
            return;
        }
        await sleepAsync(150);
    }
    // 2. 超时兜底发送强制信号
    for (const pid of pids) {
        try {
            process.kill(pid, 0);
            process.kill(pid, forceSignal);
        }
        catch (_) { }
    }
}
async function stopUrnSocksInstantInternal(options, targetGen) {
    stopProxyHealthWatchdog();
    // 空闲休眠且未强制关进程时，优先走定制版控制面软休眠：立刻关闭所有 Transfer 合约并向云端注销 client_id，
    // 同时保留本地端口监听及 JWT / providersSpec 热缓存，实现 0 额度休眠 + 亚秒级热唤醒。
    if (!options?.forceProcessStop) {
        const ctrlStatus = await queryControlStatusAsync();
        if (ctrlStatus) {
            if (!ctrlStatus.sleeping) {
                const sleepRes = await sendControlActionAsync('sleep', 4000);
                if (sleepRes?.ok) {
                    if (!options?.preserveHealthState) {
                        resetHealthToSleeping('热待命中（0合约/0流量，对话秒醒）');
                    }
                    console.log('[Scale-to-Zero] 🌿 SOCKS5 控制面已进入零额度软休眠（0合约/0探活，热缓存就绪）');
                    return {
                        ok: true,
                        message: 'SOCKS5 代理已进入零额度热休眠（合约已清零退还，下次对话秒级唤醒）',
                        socksListening: true,
                    };
                }
            }
            else {
                if (!options?.preserveHealthState) {
                    resetHealthToSleeping('热待命中（0合约/0流量，对话秒醒）');
                }
                return {
                    ok: true,
                    message: 'SOCKS5 代理已处于零额度热休眠状态',
                    socksListening: true,
                };
            }
        }
    }
    try {
        const pids = await listRunningUrnSocksPidsAsync();
        if (pids.length > 0) {
            console.log(`[Scale-to-Zero] 🛑 正在优雅断开 SOCKS5 代理以释放合约回收流量 (PIDs: ${pids.join(', ')})...`);
            await terminateUrnSocksPidsGracefully(pids, 4000, 'SIGTERM');
            if (!(await isSocksListeningAsync(19999))) {
                console.log('[Scale-to-Zero] ✅ SOCKS5 代理已正常优雅退出，已成功向平台退还合约与质押流量');
            }
        }
        lastSpawnLogOffset = null;
        if (!options?.preserveHealthState) {
            resetHealthToSleeping();
        }
        // 仅在非立即重启场景下，延迟核查清理云端挂起设备；若期间代数变化或新进程已拉起则坚决放弃，绝不误删新设备
        if (!options?.skipCloudCleanup) {
            setTimeout(() => {
                void (async () => {
                    if (proxyGeneration !== targetGen)
                        return;
                    const activePids = await listRunningUrnSocksPidsAsync();
                    if (activePids.length > 0 || (await isSocksListeningAsync(19999)))
                        return;
                    cleanupCloudSocksClients().catch(() => { });
                })();
            }, 1500);
        }
    }
    catch (err) {
        console.warn('[Scale-to-Zero] 优雅停止代理异常:', err?.message);
    }
    const listening = await isSocksListeningAsync(19999);
    return {
        ok: !listening,
        message: listening ? 'SOCKS5 代理仍有连接未退出' : 'SOCKS5 代理已优雅关闭，连接已释放，流量已回收',
        socksListening: listening,
    };
}
export async function stopUrnSocksInstant(options) {
    if (stopInFlight) {
        return stopInFlight;
    }
    const targetGen = ++proxyGeneration;
    stopInFlight = stopUrnSocksInstantInternal(options, targetGen).finally(() => {
        stopInFlight = null;
    });
    return stopInFlight;
}
export function setProxyToggle(mode) {
    const norm = String(mode).trim().toLowerCase() === 'no' ||
        String(mode).trim().toLowerCase() === 'off' ||
        String(mode).trim().toLowerCase() === 'false'
        ? 'no'
        : 'yes';
    for (const filePath of resolveProxyTogglePaths()) {
        try {
            fs.writeFileSync(filePath, norm + '\n', 'utf8');
        }
        catch (_) { }
    }
    if (norm === 'no') {
        // 用户主动设为直连模式：强制终止底层进程，彻底断开端口并回收流量
        activeTurnsCount = 0;
        if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = null;
        }
        clearPrewarmTimer();
        idleTargetTimestamp = 0;
        idleState = 'sleeping';
        resetHealthToSleeping('直连模式（代理已断开）');
        try {
            fs.writeFileSync(SLEEP_LOCK_FILE, String(Date.now()), 'utf8');
        }
        catch (_) { }
        void stopUrnSocksInstant({ forceProcessStop: true });
        console.log('[Scale-to-Zero] ⚙️ 用户切换为【直连状态】：SOCKS5 代理已彻底断开并回收流量，严禁自动拉起');
    }
    else {
        // 用户设为代理模式：进入就绪状态（无需立即常驻拉起，等下一次对话按需拉起，或若当前有对话则唤醒）
        try {
            if (fs.existsSync(SLEEP_LOCK_FILE)) {
                fs.unlinkSync(SLEEP_LOCK_FILE);
            }
        }
        catch (_) { }
        if (activeTurnsCount > 0) {
            void ensureProxyAwake();
        }
        else {
            idleState = 'sleeping';
            startProxyHealthWatchdog();
            console.log('[Scale-to-Zero] ⚙️ 用户切换为【代理状态】：按需连接模式就绪（对话时唤醒，结束30分钟后优雅回收）');
        }
    }
    return norm;
}
export async function resolveAntigravityProxyEnv(baseEnv = process.env) {
    const env = {};
    for (const [key, value] of Object.entries(baseEnv)) {
        if (value !== undefined)
            env[key] = value;
    }
    const mode = getProxyToggle();
    if (mode === 'yes' && awakeInFlight) {
        await awakeInFlight.catch(() => false);
    }
    let isListening = await isSocksListeningAsync(19999);
    const ctrlBefore = (mode === 'yes' && isListening) ? await queryControlStatusAsync() : null;
    let coldStartedHere = false;
    if (mode === 'yes' && (!isListening || ctrlBefore?.sleeping)) {
        try {
            const startRes = await startUrnSocksInstant();
            isListening = startRes.socksListening;
            coldStartedHere = isListening && !startRes.warmWoken;
        }
        catch (_) { }
    }
    if (mode === 'yes' && isListening) {
        startProxyHealthWatchdog();
        if (activeTurnsCount === 0 && !idleTimer && !prewarmTimer) {
            armIdleSleepTimer(idleTimeoutMs);
        }
    }
    // 若是无控制面旧进程刚冷启动且无预热探测，等同一个 readyWaiter 确保合约可用；
    // 若已由定制版热唤醒，内置 DialContext 会在收到连接时保证已就绪，无需额外堵 1.6s TLS 握手。
    if (mode === 'yes' && isListening && (coldStartedHere || readyWaiter) && cachedControlSupported !== true) {
        const probeGen = proxyGeneration;
        const ready = await waitSocksReady();
        if (proxyGeneration === probeGen) {
            updateHealthFromProbe(ready.ok, ready.ms, ready.ok ? `合约握手就绪 (${ready.ms}ms)` : `合约或出口握手异常: ${ready.reason}`);
        }
    }
    const effectiveMode = (mode === 'yes' && isListening) ? 'yes' : 'no';
    if (effectiveMode === 'no') {
        // Direct connection mode: completely remove all proxy environment variables
        delete env.ALL_PROXY;
        delete env.all_proxy;
        delete env.HTTPS_PROXY;
        delete env.https_proxy;
        delete env.HTTP_PROXY;
        delete env.http_proxy;
        delete env.grpc_proxy;
        delete env.GRPC_PROXY;
        delete env.AGY_PROXY_ALL;
        delete env.AGY_PROXY_HTTPS;
        delete env.AGY_PROXY_HTTP;
        env.NO_PROXY = '*';
        env.no_proxy = '*';
    }
    else {
        // SOCKS5 proxy mode: use socks5h:// for remote DNS resolution
        const proxyUrl = process.env.AGY_PROXY_ALL || 'socks5h://127.0.0.1:19999';
        env.ALL_PROXY = proxyUrl;
        env.all_proxy = proxyUrl;
        env.HTTPS_PROXY = proxyUrl;
        env.https_proxy = proxyUrl;
        env.HTTP_PROXY = proxyUrl;
        env.http_proxy = proxyUrl;
        env.NO_PROXY = '127.0.0.1,localhost,::1';
        env.no_proxy = '127.0.0.1,localhost,::1';
    }
    // Runtime flags for stability and proper locale/DNS handling
    env.NO_COLOR = '1';
    env.LANG = 'en_US.UTF-8';
    env.LC_ALL = 'en_US.UTF-8';
    env.LANGUAGE = 'en:en';
    env.TZ = 'America/New_York';
    env.GODEBUG = 'netdns=cgo';
    env.NODE_OPTIONS = '--dns-result-order=ipv4first';
    return env;
}
export async function testProxyConnectivity(targetMode) {
    const mode = targetMode || getProxyToggle();
    const startTime = Date.now();
    const testUrl = 'https://www.google.com/generate_204';
    const testEnv = { ...process.env };
    if (mode === 'yes') {
        const proxyUrl = 'socks5h://127.0.0.1:19999';
        testEnv.ALL_PROXY = proxyUrl;
        testEnv.all_proxy = proxyUrl;
        testEnv.HTTPS_PROXY = proxyUrl;
        testEnv.https_proxy = proxyUrl;
        testEnv.NO_PROXY = '127.0.0.1,localhost,::1';
        testEnv.no_proxy = '127.0.0.1,localhost,::1';
    }
    else {
        delete testEnv.ALL_PROXY;
        delete testEnv.all_proxy;
        delete testEnv.HTTPS_PROXY;
        delete testEnv.https_proxy;
        testEnv.NO_PROXY = '*';
        testEnv.no_proxy = '*';
    }
    return new Promise((resolve) => {
        const proxyArgs = mode === 'yes' ? ['-x', 'socks5h://127.0.0.1:19999'] : [];
        execFile('curl', [
            '-s',
            '-o',
            '/dev/null',
            '-w',
            '%{http_code}',
            '--max-time',
            '6',
            ...proxyArgs,
            testUrl,
        ], { env: testEnv }, (error, stdout) => {
            const latencyMs = Date.now() - startTime;
            if (error) {
                const message = `连接失败: ${error.message.split('\n')[0]}`;
                if (mode === 'yes') {
                    updateHealthFromProbe(false, latencyMs, message);
                }
                return resolve({
                    success: false,
                    latencyMs,
                    mode,
                    message,
                });
            }
            const httpCode = parseInt(stdout.trim(), 10);
            if (httpCode >= 200 && httpCode < 400) {
                const message = `连接畅通 (HTTP ${httpCode}, ${latencyMs}ms)`;
                if (mode === 'yes') {
                    updateHealthFromProbe(true, latencyMs, message);
                }
                return resolve({
                    success: true,
                    latencyMs,
                    mode,
                    httpCode,
                    message,
                });
            }
            const message = `异常状态码: HTTP ${httpCode} (${latencyMs}ms)`;
            if (mode === 'yes') {
                updateHealthFromProbe(false, latencyMs, message);
            }
            return resolve({
                success: false,
                latencyMs,
                mode,
                httpCode,
                message,
            });
        });
    });
}
// --------------------------- URNETWORK WATCHDOG & AUTO-HEALING ---------------------------
let proxyHealthWatchdogTimer = null;
export const proxyHealthState = {
    lastCheckTime: 0,
    healthy: false,
    latencyMs: 0,
    message: '休眠待命中（0流量消耗）',
    rotateCount: 0,
    lastRotatedTime: 0,
    watchdogActive: false,
    isRotating: false,
    probeState: 'sleeping',
};
function resetHealthForNewProcess() {
    proxyHealthState.lastCheckTime = 0;
    proxyHealthState.healthy = false;
    proxyHealthState.latencyMs = 0;
    proxyHealthState.probeState = 'probing';
    proxyHealthState.message = '节点初始化握手中（按需静默）';
}
function resetHealthToSleeping(message = '休眠待命中（0流量消耗）') {
    proxyHealthState.lastCheckTime = 0;
    proxyHealthState.healthy = false;
    proxyHealthState.latencyMs = 0;
    proxyHealthState.probeState = 'sleeping';
    proxyHealthState.message = message;
}
function updateHealthFromProbe(ok, latencyMs, message) {
    proxyHealthState.lastCheckTime = Date.now();
    proxyHealthState.healthy = ok;
    proxyHealthState.latencyMs = latencyMs;
    proxyHealthState.probeState = ok ? 'verified' : 'failed';
    proxyHealthState.message = message;
}
/**
 * 供 AntigravityRuntimeProvider 在调用遇到网络断连或看门狗超时时同步标记链路受损，
 * 替代直接粗暴 pkill 进程并真实反映到前端面板健康指示器。
 */
export function markProxyDegraded(reason) {
    proxyHealthState.lastCheckTime = Date.now();
    proxyHealthState.healthy = false;
    proxyHealthState.probeState = 'failed';
    proxyHealthState.message = reason;
}
/**
 * 异步获取代理链路实时健康状态（不阻塞事件循环，绝不伪造未验证的绿灯）。
 */
export async function getProxyHealthStatusAsync(port = 19999, preloadedCtrlStatus) {
    const listening = await isSocksListeningAsync(port);
    if (!listening) {
        return {
            ...proxyHealthState,
            watchdogActive: false,
            healthy: false,
            probeState: proxyHealthState.isRotating ? 'probing' : 'sleeping',
        };
    }
    const ctrlStatus = preloadedCtrlStatus !== undefined ? preloadedCtrlStatus : await queryControlStatusAsync();
    if (ctrlStatus?.sleeping) {
        return {
            ...proxyHealthState,
            watchdogActive: false,
            healthy: false,
            latencyMs: 0,
            probeState: proxyHealthState.isRotating ? 'probing' : 'sleeping',
            message: '热待命中（0合约/0流量，对话秒醒）',
        };
    }
    const derivedProbeState = proxyHealthState.isRotating
        ? 'probing'
        : proxyHealthState.probeState === 'sleeping'
            ? 'probing'
            : proxyHealthState.probeState ||
                (proxyHealthState.lastCheckTime > 0 ? (proxyHealthState.healthy ? 'verified' : 'failed') : 'probing');
    return {
        ...proxyHealthState,
        watchdogActive: false, // 遵循专有通道隔离与节流守则，绝不开启后台 10s Ping
        healthy: Boolean(proxyHealthState.healthy),
        probeState: derivedProbeState,
    };
}
/**
 * 节点自动轮换与即时验证 (Fail-Fast Node Rotation):
 * 发现不通马上换 IP，优先通过定制控制面原地 shuffle 洗牌（无僵尸设备），无效再优雅重建并验证。
 */
export async function rotateNodeAndVerify(maxAttempts = 5) {
    if (rotateInFlight) {
        return rotateInFlight;
    }
    rotateInFlight = (async () => {
        proxyHealthState.isRotating = true;
        proxyHealthState.healthy = false;
        proxyHealthState.probeState = 'probing';
        proxyHealthState.message = '正在轮换出口住宅节点...';
        console.warn(`[URnetwork Watchdog] ⚠️ 发现当前 IP 不通或触发轮换，立即执行节点轮换切换出口 IP...`);
        try {
            // 优先尝试控制面无感内部 shuffle 换节点（不杀进程、不留僵尸设备）
            const ctrlStatus = await queryControlStatusAsync();
            if (ctrlStatus && !ctrlStatus.sleeping) {
                proxyHealthState.rotateCount++;
                proxyHealthState.lastRotatedTime = Date.now();
                console.log(`[URnetwork Watchdog] 🔀 检测到控制面在线，优先尝试内部原地换 IP (shuffle)...`);
                const shuffled = await sendControlActionAsync('shuffle', 3000);
                if (shuffled?.ok) {
                    await sleepAsync(1200);
                    const ready = await waitSocksReady(6000, 19999);
                    if (ready.ok) {
                        const pingRes = await testProxyConnectivity('yes');
                        if (pingRes.success) {
                            if (activeTurnsCount > 0) {
                                if (idleTimer) {
                                    clearTimeout(idleTimer);
                                    idleTimer = null;
                                }
                                idleTargetTimestamp = 0;
                                idleState = 'active';
                            }
                            else {
                                armIdleSleepTimer();
                            }
                            console.log(`[URnetwork Watchdog] ✅ 原地 shuffle 换 IP 成功！新 IP 延迟: ${pingRes.latencyMs}ms`);
                            return true;
                        }
                    }
                    console.warn(`[URnetwork Watchdog] ⚠️ 原地 shuffle 节点暂未通畅，转入完全重建轮换...`);
                }
            }
            for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                proxyHealthState.rotateCount++;
                proxyHealthState.lastRotatedTime = Date.now();
                console.log(`[URnetwork Watchdog] 🔄 [换IP 第 ${attempt}/${maxAttempts} 次] 正在终止旧会话并重连新住宅节点...`);
                // 1. 先发送 SIGINT 给旧进程留 800ms 优雅退网释放质押，超时再 SIGKILL
                const oldPids = await listRunningUrnSocksPidsAsync();
                await terminateUrnSocksPidsGracefully(oldPids, 800, 'SIGKILL');
                // 等待云端彻底注销旧设备后再启动新进程，防止异步竞态误杀新 clientID 触发 401
                await cleanupCloudSocksClients().catch(() => { });
                await sleepAsync(150);
                // 2. 重新拉起 SOCKS5 代理进程分配全新节点
                const urn = readUrnAuth();
                spawnUrnSocks(urn);
                // 3. 轮询等待端口就绪（最多等待 4 秒）
                let ready = false;
                const startWait = Date.now();
                while (Date.now() - startWait < 4000) {
                    if (await isSocksListeningAsync(19999)) {
                        ready = true;
                        break;
                    }
                    await sleepAsync(100);
                }
                if (!ready) {
                    console.warn(`[URnetwork Watchdog] ⚠️ 第 ${attempt} 次换节点后端口未能及时就绪，继续尝试轮换...`);
                    continue;
                }
                // 4. 先等首个 P2P 合约握手建立（避免 250ms 后立刻 curl 误杀正常慢节点）
                const probe = await waitSocksReady(READY_PROBE_TIMEOUT_MS, 19999);
                if (!probe.ok) {
                    updateHealthFromProbe(false, probe.ms, `换节点合约未就绪: ${probe.reason}`);
                    console.warn(`[URnetwork Watchdog] ⚠️ 第 ${attempt} 次换节点合约建连超时 (${probe.reason})，继续更换节点...`);
                    continue;
                }
                // 5. 立即执行连通性验证
                console.log(`[URnetwork Watchdog] ⚡ 新节点合约已就绪，执行连通性验证...`);
                const pingRes = await testProxyConnectivity('yes');
                if (pingRes.success) {
                    if (activeTurnsCount > 0) {
                        if (idleTimer) {
                            clearTimeout(idleTimer);
                            idleTimer = null;
                        }
                        idleTargetTimestamp = 0;
                        idleState = 'active';
                    }
                    else {
                        armIdleSleepTimer();
                    }
                    console.log(`[URnetwork Watchdog] ✅ 节点切换成功且验证通畅！新 IP 延迟: ${pingRes.latencyMs}ms (${pingRes.message})`);
                    return true;
                }
                console.warn(`[URnetwork Watchdog] ❌ 第 ${attempt} 次换节点后验证仍未通 (${pingRes.message}, ${pingRes.latencyMs}ms)，立即更换下一个节点！`);
            }
            console.error(`[URnetwork Watchdog] 🚨 已连续尝试 ${maxAttempts} 次换节点，未能获得通畅 IP`);
            return false;
        }
        finally {
            proxyHealthState.isRotating = false;
        }
    })().finally(() => {
        rotateInFlight = null;
    });
    return rotateInFlight;
}
/**
 * 启动代理探活看门狗（已根据用户要求彻底取消 10s 后台轮询 Ping，杜绝无谓的节点握手和流量消耗）
 * 保持函数兼容，仅做状态重置，绝不拉起后台定时 Ping 循环
 */
export function startProxyHealthWatchdog() {
    if (proxyHealthWatchdogTimer) {
        clearInterval(proxyHealthWatchdogTimer);
        proxyHealthWatchdogTimer = null;
    }
    proxyHealthState.watchdogActive = false;
    // 已按需静默，彻底取消后台 10s 定时 Ping
}
/**
 * 停止代理探活看门狗（休眠或直连时停止，零消耗）
 */
export function stopProxyHealthWatchdog() {
    if (proxyHealthWatchdogTimer) {
        clearInterval(proxyHealthWatchdogTimer);
        proxyHealthWatchdogTimer = null;
    }
    proxyHealthState.watchdogActive = false;
}
function armIdleSleepTimer(timeoutMs = idleTimeoutMs) {
    if (getProxyToggle() === 'no' || activeTurnsCount > 0)
        return;
    idleState = 'idle';
    idleTargetTimestamp = Date.now() + timeoutMs;
    if (idleTimer)
        clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
        idleTimer = null;
        if (activeTurnsCount === 0) {
            void sleepProxyNow();
        }
    }, timeoutMs);
}
/**
 * 供同模块运行时在异常恢复前查询当前是否有活跃对话，避免误杀并发请求共用代理。
 */
export function getActiveTurnsCount() {
    return activeTurnsCount;
}
/**
 * 服务启动初始化：若接管了重启前残留运行的 SOCKS5 代理且当前无活跃对话，主动为其开启空闲休眠倒计时，
 * 防止重启之后残留进程一直空挂占用托管额度。供 server/index.ts 调用。
 */
export async function ensureIdleTimerOnBoot() {
    if (getProxyToggle() !== 'yes')
        return;
    if (!(await isSocksListeningAsync(19999)))
        return;
    startProxyHealthWatchdog();
    const ctrlStatus = await queryControlStatusAsync();
    if (ctrlStatus?.sleeping) {
        idleState = 'sleeping';
        resetHealthToSleeping('热待命中（0合约/0流量，对话秒醒）');
        return;
    }
    if (activeTurnsCount === 0 && !idleTimer) {
        console.log(`[Scale-to-Zero] 🕒 服务启动接管运行中代理，启动 ${idleTimeoutMs / 1000} 秒空闲休眠倒计时...`);
        armIdleSleepTimer(idleTimeoutMs);
    }
}
async function ensureProxyAwakeInternal() {
    const toggle = getProxyToggle();
    if (toggle === 'no')
        return false;
    try {
        if (fs.existsSync(SLEEP_LOCK_FILE)) {
            fs.unlinkSync(SLEEP_LOCK_FILE);
        }
    }
    catch (_) { }
    if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
    }
    clearPrewarmTimer();
    idleTargetTimestamp = 0;
    idleState = 'active';
    const alreadyListening = await isSocksListeningAsync(19999);
    const ctrlStatus = alreadyListening ? await queryControlStatusAsync() : null;
    if (!alreadyListening || ctrlStatus?.sleeping) {
        console.log(ctrlStatus?.sleeping
            ? '[Scale-to-Zero] ⚡ 收到对话模型调用请求，触发控制面热唤醒 SOCKS5 代理...'
            : '[Scale-to-Zero] ⚡ 收到对话模型调用请求，按需自动唤醒 SOCKS5 代理...');
        const res = await startUrnSocksInstant();
        if (res.socksListening) {
            startProxyHealthWatchdog();
            noteProxyWake();
            // 若通过定制控制面完成亚秒级热唤醒，底层 DialContext 已内置等待就绪通道，无需再额外阻塞 1.6s 做多余 TLS 握手
            if (!res.warmWoken && cachedControlSupported !== true) {
                const probeGen = proxyGeneration;
                const ready = await waitSocksReady();
                if (proxyGeneration === probeGen) {
                    updateHealthFromProbe(ready.ok, ready.ms, ready.ok ? `合约握手就绪 (${ready.ms}ms)` : `合约或出口握手异常: ${ready.reason}`);
                }
                if (ready.ok) {
                    console.log(`[Scale-to-Zero] ✅ 代理已就绪（合约可用，耗时 ${ready.ms}ms）`);
                }
                else {
                    console.warn(`[Scale-to-Zero] ⚠️ 代理端口已监听，但 ${READY_PROBE_TIMEOUT_MS / 1000}s 内合约未就绪（${ready.reason}），先放行`);
                }
            }
        }
        return res.socksListening;
    }
    // 若预热已启动且仍在等待首次合约握手，复用到同一 readyWaiter 并同步健康状态
    if (readyWaiter) {
        const probeGen = proxyGeneration;
        const ready = await readyWaiter;
        if (proxyGeneration === probeGen) {
            updateHealthFromProbe(ready.ok, ready.ms, ready.ok ? `合约握手就绪 (${ready.ms}ms)` : `合约或出口握手异常: ${ready.reason}`);
        }
    }
    startProxyHealthWatchdog();
    return true;
}
/**
 * 确保 SOCKS5 代理处于唤醒并监听状态（按需唤醒 Scale-up）
 * 供 AntigravityRuntimeProvider 与主动连接时调用
 */
export async function ensureProxyAwake() {
    if (awakeInFlight) {
        return awakeInFlight;
    }
    awakeInFlight = ensureProxyAwakeInternal().finally(() => {
        awakeInFlight = null;
    });
    return awakeInFlight;
}
/**
 * 收到新回合任务，登记活跃并清除休眠倒计时。
 * waitForAwake=false 时在后台与 CLI 初始化并行唤醒，由 resolveAntigravityProxyEnv 在 spawn 前汇合。
 */
export async function notifyTurnStarted(waitForAwake = true) {
    const toggle = getProxyToggle();
    if (toggle === 'no') {
        activeTurnsCount = 0;
        return;
    }
    activeTurnsCount++;
    if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
    }
    clearPrewarmTimer();
    idleTargetTimestamp = 0;
    idleState = 'active';
    const wakePromise = ensureProxyAwake();
    if (waitForAwake) {
        await wakePromise;
    }
    else {
        void wakePromise.catch(() => false);
    }
}
/**
 * 回合结束，递减活跃任务计数。若全部空闲，则启动休眠倒计时
 * 倒计时长短不是固定值，而是跟着使用节奏自适应（见 noteProxyWake）
 * 供 AntigravityRuntimeProvider 在回合结束（finally）时调用
 */
export function notifyTurnEnded() {
    const toggle = getProxyToggle();
    // 前提门禁：若设置中是直连状态，直接重置并返回
    if (toggle === 'no') {
        activeTurnsCount = 0;
        return;
    }
    activeTurnsCount = Math.max(0, activeTurnsCount - 1);
    if (activeTurnsCount === 0) {
        console.log(`[Scale-to-Zero] ⏳ 当前模型对话已结束，启动 ${idleTimeoutMs / 1000} 秒空闲休眠倒计时...`);
        armIdleSleepTimer(idleTimeoutMs);
    }
}
/**
 * 立即休眠代理（优雅断开连接、向平台退还合约质押，回收待处理流量）
 * 供空闲倒计时触发或路由手动调用
 */
export async function sleepProxyNow() {
    if (activeTurnsCount > 0) {
        return { ok: false, message: '当前有活跃的对话任务正在处理中，暂不可休眠' };
    }
    try {
        fs.writeFileSync(SLEEP_LOCK_FILE, String(Date.now()), 'utf8');
    }
    catch (_) { }
    if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
    }
    clearPrewarmTimer();
    idleTargetTimestamp = 0;
    idleState = 'sleeping';
    const stopRes = await stopUrnSocksInstant();
    // 只有真的睡下了才记时间：ok 的语义是「端口已不再监听」
    if (stopRes.ok) {
        lastSleepAt = Date.now();
    }
    console.log('[Scale-to-Zero] 🌿 SOCKS5 代理已优雅断开连接（已向平台交割并回收质押流量，0心跳/0流量消耗）');
    return {
        ok: stopRes.ok,
        message: 'SOCKS5 代理已优雅进入空闲休眠（已断开住宅节点，已向平台回收质押流量）',
    };
}
/**
 * 预热：用户刚在输入框开始打字，就提前把代理拉起来。
 */
export async function prewarmProxy() {
    if (getProxyToggle() === 'no') {
        return { ok: false, message: '当前为直连模式，无需预热', socksListening: false };
    }
    try {
        if (fs.existsSync(SLEEP_LOCK_FILE))
            fs.unlinkSync(SLEEP_LOCK_FILE);
    }
    catch (_) { }
    const listening = await isSocksListeningAsync(19999);
    const ctrlStatus = listening ? await queryControlStatusAsync() : null;
    if (!listening || ctrlStatus?.sleeping) {
        if (activeTurnsCount > 0) {
            return { ok: true, message: '已有对话在进行', socksListening: true };
        }
        console.log(ctrlStatus?.sleeping
            ? '[Scale-to-Zero] ⌨️ 用户开始输入，提前热唤醒 SOCKS5 代理...'
            : '[Scale-to-Zero] ⌨️ 用户开始输入，提前预热 SOCKS5 代理...');
        const res = await startUrnSocksInstant();
        if (!res.socksListening) {
            return { ok: false, message: res.message || '代理启动中...', socksListening: false };
        }
        startProxyHealthWatchdog();
        noteProxyWake();
        armPrewarmExpiry();
        if (!res.warmWoken) {
            const probeGen = proxyGeneration;
            // 不等就绪（打字的人不需要等），后台观测一次合约并同步健康态
            void waitSocksReady().then((r) => {
                if (proxyGeneration !== probeGen)
                    return;
                updateHealthFromProbe(r.ok, r.ms, r.ok ? `合约握手就绪 (${r.ms}ms)` : `预热合约握手异常: ${r.reason}`);
                if (r.ok) {
                    console.log(`[Scale-to-Zero] ✅ 预热完成（合约可用，耗时 ${r.ms}ms），用户发出消息时无需再等`);
                }
            });
        }
        return { ok: true, message: res.warmWoken ? '代理已热唤醒' : '代理预热中', socksListening: true };
    }
    // 代理已在运行。仅当空闲窗口即将到期（<15s）且用户仍在输入时，才切入 45s 预热宽限。
    if (activeTurnsCount === 0 && idleTimer) {
        const remaining = idleTargetTimestamp - Date.now();
        if (remaining > 0 && remaining < 15_000) {
            clearTimeout(idleTimer);
            idleTimer = null;
            armPrewarmExpiry();
            console.log('[Scale-to-Zero] ⌨️ 空闲倒计时临近结束且用户仍在输入，改由预热窗口接管');
        }
    }
    return { ok: true, message: '代理已在运行', socksListening: true };
}
/**
 * 手动唤醒代理
 * 供管理面板路由调用
 */
export async function wakeProxyNow() {
    if (getProxyToggle() === 'no') {
        return { ok: false, message: '当前处于直连模式，请先切换为代理模式后再唤醒' };
    }
    try {
        if (fs.existsSync(SLEEP_LOCK_FILE)) {
            fs.unlinkSync(SLEEP_LOCK_FILE);
        }
    }
    catch (_) { }
    clearPrewarmTimer();
    const res = await startUrnSocksInstant();
    if (res.socksListening) {
        startProxyHealthWatchdog();
        noteProxyWake();
        const probeGen = proxyGeneration;
        const ready = await waitSocksReady();
        if (proxyGeneration === probeGen) {
            updateHealthFromProbe(ready.ok, ready.ms, ready.ok ? `合约握手就绪 (${ready.ms}ms)` : `已唤醒监听，但合约握手异常: ${ready.reason}`);
        }
        if (activeTurnsCount > 0) {
            idleState = 'active';
            idleTargetTimestamp = 0;
        }
        else {
            // 无活跃对话时按空闲窗口开始倒计时自动休眠，避免永远停留在 active 状态空耗流量
            armIdleSleepTimer(idleTimeoutMs);
        }
        return {
            ok: true,
            message: ready.ok
                ? `代理已成功唤醒并握手就绪 (${ready.ms}ms)`
                : `代理端口已唤醒，但链路握手较慢 (${ready.reason})`,
        };
    }
    return { ok: false, message: '唤醒失败: ' + res.message };
}
// --------------------------- BRINGYOUR BALANCE & SETTLEMENT ---------------------------
let cachedBalanceDetails = null;
let cachedUrnJwt = null;
const BALANCE_CACHE_TTL_MS = 20_000; // 20 秒轻量缓存，避免频繁穿透官方接口
const JWT_CACHE_TTL_MS = 3600_000 * 2; // 2 小时 JWT 缓存
/**
 * 在保存或更换代理账密凭据时清理账单与 JWT 缓存，防止继续显示上一个账号的缓存余额。
 */
export function invalidateUrnBalanceCache() {
    cachedBalanceDetails = null;
    cachedUrnJwt = null;
}
function formatByteSize(bytes) {
    if (!bytes || bytes <= 0)
        return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    const val = bytes / Math.pow(1024, i);
    return `${val.toFixed(val >= 100 || i === 0 ? 0 : 2)} ${units[i]}`;
}
async function getBringYourJwt(userAuth, pass, forceFresh = false) {
    const now = Date.now();
    if (!forceFresh && cachedUrnJwt && cachedUrnJwt.userAuth === userAuth && (now - cachedUrnJwt.timestamp) < JWT_CACHE_TTL_MS) {
        return cachedUrnJwt.jwt;
    }
    const res = await fetch('https://api.bringyour.com/auth/login-with-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_auth: userAuth, password: pass }),
        signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`BringYour 登录认证失败 (HTTP ${res.status}): ${errText || '凭据无效'}`);
    }
    const json = await res.json();
    const jwt = json?.network?.by_jwt;
    if (!jwt) {
        throw new Error('未能从 BringYour 登录响应中提取到 by_jwt 令牌');
    }
    cachedUrnJwt = { jwt, userAuth, timestamp: now };
    return jwt;
}
// fetchUrnBalanceDetails: Used by provider.routes.ts to fetch live BringYour subscription and balance details.
export async function fetchUrnBalanceDetails(forceRefresh = false) {
    const now = Date.now();
    const auth = readUrnAuth();
    if (!forceRefresh &&
        cachedBalanceDetails &&
        cachedBalanceDetails.data.userAuth === auth.userAuth &&
        (now - cachedBalanceDetails.timestamp) < BALANCE_CACHE_TTL_MS) {
        return { ...cachedBalanceDetails.data, cached: true };
    }
    if (!auth.userAuth || !auth.password) {
        return {
            ok: false,
            userAuth: auth.userAuth || '',
            totalBytes: 0,
            totalFormatted: '0 B',
            availableBytes: 0,
            availableFormatted: '0 B',
            openTransferBytes: 0,
            openTransferFormatted: '0 B',
            netConsumedBytes: 0,
            netConsumedFormatted: '0 B',
            percentAvailable: 0,
            activeWindows: [],
            updateTime: new Date().toISOString(),
            error: '尚未配置 BringYour 账号或密码 (URN_USER_AUTH / URN_PASSWORD)',
        };
    }
    try {
        let jwt = await getBringYourJwt(auth.userAuth, auth.password, forceRefresh);
        let balRes = await fetch('https://api.bringyour.com/subscription/balance', {
            headers: {
                'Authorization': `Bearer ${jwt}`,
                'Cookie': `by_jwt=${jwt}`,
            },
            signal: AbortSignal.timeout(8000),
        });
        if (balRes.status === 401) {
            jwt = await getBringYourJwt(auth.userAuth, auth.password, true);
            balRes = await fetch('https://api.bringyour.com/subscription/balance', {
                headers: {
                    'Authorization': `Bearer ${jwt}`,
                    'Cookie': `by_jwt=${jwt}`,
                },
                signal: AbortSignal.timeout(8000),
            });
        }
        if (!balRes.ok) {
            throw new Error(`BringYour 余额查询失败 (HTTP ${balRes.status})`);
        }
        const raw = await balRes.json();
        const totalBytes = Number(raw.start_balance_byte_count) || 0;
        const availableBytes = Number(raw.balance_byte_count) || 0;
        const openTransferBytes = Number(raw.open_transfer_byte_count) || 0;
        const netConsumedBytes = Math.max(0, totalBytes - (availableBytes + openTransferBytes));
        const percentAvailable = totalBytes > 0 ? Math.round((availableBytes / totalBytes) * 100) : 0;
        const activeWindows = (raw.active_transfer_balances || []).map((w) => {
            const endMs = new Date(w.end_time).getTime();
            const remainingSeconds = Math.max(0, Math.floor((endMs - now) / 1000));
            const hours = Math.floor(remainingSeconds / 3600);
            const mins = Math.floor((remainingSeconds % 3600) / 60);
            const remainingHuman = hours > 0 ? `${hours}小时${mins}分` : `${mins}分钟`;
            const startBytes = Number(w.start_balance_byte_count) || 0;
            const currentBytes = Number(w.balance_byte_count) || 0;
            const usedBytes = Math.max(0, startBytes - currentBytes);
            return {
                balanceId: String(w.balance_id || ''),
                startTime: String(w.start_time || ''),
                endTime: String(w.end_time || ''),
                remainingSeconds,
                remainingHuman,
                startBytes,
                startFormatted: formatByteSize(startBytes),
                currentBytes,
                currentFormatted: formatByteSize(currentBytes),
                usedBytes,
                usedFormatted: formatByteSize(usedBytes),
                isExpiringSoon: remainingSeconds < 3600 * 3,
            };
        });
        const result = {
            ok: true,
            userAuth: auth.userAuth,
            totalBytes,
            totalFormatted: formatByteSize(totalBytes),
            availableBytes,
            availableFormatted: formatByteSize(availableBytes),
            openTransferBytes,
            openTransferFormatted: formatByteSize(openTransferBytes),
            netConsumedBytes,
            netConsumedFormatted: formatByteSize(netConsumedBytes),
            percentAvailable,
            priceTier: raw.price_tier ? {
                name: String(raw.price_tier.name || 'standard'),
                monthlyUsd: Number(raw.price_tier.monthly_usd) || 0,
                yearlyUsd: Number(raw.price_tier.yearly_usd) || 0,
                currency: String(raw.price_tier.currency || 'USD'),
            } : undefined,
            activeWindows,
            updateTime: raw.update_time || new Date().toISOString(),
            cached: false,
        };
        cachedBalanceDetails = { data: result, timestamp: now };
        return result;
    }
    catch (err) {
        const errorMsg = err?.message || '读取 BringYour 账单异常';
        return {
            ok: false,
            userAuth: auth.userAuth,
            totalBytes: 0,
            totalFormatted: '0 B',
            availableBytes: 0,
            availableFormatted: '0 B',
            openTransferBytes: 0,
            openTransferFormatted: '0 B',
            netConsumedBytes: 0,
            netConsumedFormatted: '0 B',
            percentAvailable: 0,
            activeWindows: [],
            updateTime: new Date().toISOString(),
            error: errorMsg,
        };
    }
}
//# sourceMappingURL=antigravity-proxy.js.map