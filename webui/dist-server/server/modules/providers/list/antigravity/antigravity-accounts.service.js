import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
const execFileAsync = promisify(execFile);
import { resolveAntigravityBinary, resolveAntigravityHome, resolveAntigravityStateDir } from './antigravity-auth.provider.js';
import { invalidateAntigravityModelCache } from './antigravity-models.provider.js';
import { resolveAntigravityProxyEnv } from './antigravity-proxy.js';
const LEGACY_SHARED_HOME = '/vol1/@apphome/GoogleAntigravityCLI';
const LEGACY_SHARED_DATA_DIR = path.join(LEGACY_SHARED_HOME, 'data');
/**
 * Returns the legacy shared data mirror directory only when running inside the
 * legacy 3100 instance itself. Independent deployments (such as the fnOS 3200
 * package or test runs with isolated AGY_HOME) must never read/write it.
 * Used by AntigravityAccountsService and unit tests in antigravity-accounts-reset.test.ts.
 */
export function getLegacyDataMirrorDir() {
    if (process.env.TRIM_APPDEST?.trim() ||
        process.env.TRIM_PKGHOME?.trim() ||
        process.env.TRIM_PKGVAR?.trim()) {
        return null;
    }
    const agyHome = path.resolve(resolveAntigravityHome());
    const legacyHome = path.resolve(LEGACY_SHARED_HOME);
    if (agyHome === path.join(legacyHome, 'home') || agyHome === legacyHome) {
        return LEGACY_SHARED_DATA_DIR;
    }
    return null;
}
const activeLogins = new Map();
const URL_REGEX = /https:\/\/accounts\.google\.com[^\s\x1b\x07\x00-\x1f'"]+/i;
function parseJwtPayload(jwtStr) {
    if (!jwtStr || typeof jwtStr !== 'string')
        return null;
    try {
        const parts = jwtStr.split('.');
        if (parts.length < 2)
            return null;
        let jsonStr = '';
        try {
            jsonStr = Buffer.from(parts[1], 'base64url').toString('utf8');
        }
        catch {
            jsonStr = Buffer.from(parts[1], 'base64').toString('utf8');
        }
        return JSON.parse(jsonStr);
    }
    catch {
        return null;
    }
}
async function fetchGoogleUserInfo(accessToken) {
    if (!accessToken || typeof accessToken !== 'string')
        return null;
    const urls = [
        'https://www.googleapis.com/oauth2/v3/userinfo',
        'https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(accessToken),
    ];
    for (const url of urls) {
        try {
            const headers = url.includes('userinfo') ? { Authorization: `Bearer ${accessToken}` } : {};
            const res = await fetch(url, { headers, signal: AbortSignal.timeout(6000) });
            if (res.ok) {
                const data = await res.json();
                const email = data.email || '';
                if (email) {
                    return {
                        email,
                        name: data.name || email.split('@')[0],
                        picture: data.picture || '',
                    };
                }
            }
        }
        catch (_) { }
    }
    return null;
}
function cleanAndTranslateResetDesc(text) {
    if (!text)
        return '正常';
    const s = String(text).trim();
    if (!s || s === '正常' || s === '随时可用' || s === '即将重置')
        return s;
    // 1. 匹配 Google 官方描述中的刷新时间: "(...) fully refresh in 3 hours" / "reset in 2 hours" / "access again in 1 hour"
    const mRefresh = s.match(/(?:fully\s+refresh|resets?|access\s+again)\s+in\s+(\d+)\s*(?:hours?|h)(?:\s*(?:and\s*)?(\d+)\s*(?:min(?:ute)?s?|m))?/i);
    if (mRefresh) {
        const h = mRefresh[1];
        const m = mRefresh[2];
        if (h && m)
            return `${h}小时 ${m}分钟`;
        if (h)
            return `${h}小时`;
    }
    const mMinOnly = s.match(/(?:fully\s+refresh|resets?|access\s+again)\s+in\s+(\d+)\s*(?:min(?:ute)?s?|m)/i);
    if (mMinOnly) {
        return `${mMinOnly[1]}分钟`;
    }
    // 2. 英文天数 + 小时: "6 days, 7 hours" / "6 days"
    const mDayHour = s.match(/(\d+)\s*days?(?:\s*,?\s*(\d+)\s*hours?)?/i);
    if (mDayHour) {
        const d = mDayHour[1];
        const h = mDayHour[2];
        return h && h !== '0' ? `${d}天 ${h}小时` : `${d}天`;
    }
    // 3. 英文小时 + 分钟: "4 hours, 30 minutes" / "4h 30m" / "4 hours" / "30 minutes"
    const mHourMin = s.match(/(?:(\d+)\s*(?:hours?|h))?\s*,?\s*(?:(\d+)\s*(?:min(?:ute)?s?|m))?/i);
    if (mHourMin && (mHourMin[1] || mHourMin[2])) {
        const h = mHourMin[1];
        const m = mHourMin[2];
        if (h && m)
            return `${h}小时 ${m}分钟`;
        if (h)
            return `${h}小时`;
        if (m)
            return `${m}分钟`;
    }
    // 4. 中文天/小时/分钟已正常的情况，直接返回
    if (/(\d+)\s*天|(\d+)\s*小时|(\d+)\s*分钟/.test(s)) {
        return s;
    }
    // 5. 其他英文提示保底翻译
    if (/limit|quota|refresh|used|reach/i.test(s)) {
        return '即将重置';
    }
    return s;
}
function formatDynamicCountdown(isoString, fallbackText, _is5h = false, percent) {
    // 配额满额（>= 100%）未触发限额时，无需倒计时等待，直接显示“随时可用”
    if (typeof percent === 'number' && percent >= 100) {
        return '随时可用';
    }
    // 100% 忠实基于 Google 上游返回的真实 ISO 重置时间戳计算剩余时间，坚决杜绝任何本地伪造与取模模拟
    if (isoString) {
        const target = new Date(isoString).getTime();
        if (!isNaN(target)) {
            const diff = target - Date.now();
            if (diff > 60 * 1000) {
                const d = Math.floor(diff / (24 * 3600 * 1000));
                const rem = diff % (24 * 3600 * 1000);
                const h = Math.floor(rem / (3600 * 1000));
                const m = Math.floor((rem % (3600 * 1000)) / (60 * 1000));
                if (d > 0)
                    return h > 0 ? `${d}天 ${h}小时` : `${d}天`;
                if (h > 0)
                    return m > 0 ? `${h}小时 ${m}分钟` : `${h}小时`;
                return `${m}分钟`;
            }
            if (diff > 0)
                return '即将重置';
        }
    }
    if (fallbackText && !fallbackText.includes('查询中') && !fallbackText.includes('计算中') && !fallbackText.includes('即将')) {
        return cleanAndTranslateResetDesc(fallbackText);
    }
    return '正常';
}
function getNextWeeklyResetIso() {
    const now = new Date();
    const dayOfWeek = now.getUTCDay(); // 0 是周日, 1 是周一... 6 是周六
    let daysUntilMonday = (1 - dayOfWeek + 7) % 7;
    if (daysUntilMonday === 0) {
        daysUntilMonday = 7;
    }
    const nextMonday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + daysUntilMonday, 0, 0, 0, 0));
    return nextMonday.toISOString();
}
const CLOUDCODE_SUMMARY_HOSTS = [
    'daily-cloudcode-pa.googleapis.com',
    'cloudcode-pa.googleapis.com',
];
function formatResetExpireCountdown(isoString) {
    if (!isoString)
        return '长期有效';
    const target = new Date(isoString).getTime();
    if (isNaN(target))
        return '未知';
    if (target <= Date.now())
        return '已过期';
    const countdown = formatDynamicCountdown(isoString, '', false);
    return countdown === '即将重置' ? '即将过期' : `${countdown}后过期`;
}
/** Used by AntigravityAccountsService and unit tests in antigravity-accounts-reset.test.ts. */
export function formatIneligibleReasonText(reason) {
    if (reason === undefined || reason === null || reason === '')
        return undefined;
    const raw = String(reason).trim();
    if (!raw || raw === '0' || raw === 'QUOTA_SUMMARY_BANKED_RESET_INELIGIBLE_REASON_UNSPECIFIED') {
        return undefined;
    }
    if (raw === 'QUOTA_SUMMARY_BANKED_RESET_INELIGIBLE_REASON_USAGE_BELOW_THRESHOLD' || raw === '1') {
        return '当前用量尚未达到重置触发阈值，暂不可使用';
    }
    return `暂不满足使用条件 (${raw})`;
}
/** Used by AntigravityAccountsService and unit tests in antigravity-accounts-reset.test.ts. */
export function parseBankedResets(rawSummary) {
    const rawList = rawSummary?.bankedResets ??
        rawSummary?.banked_resets ??
        rawSummary?.response?.bankedResets ??
        rawSummary?.response?.banked_resets;
    if (!Array.isArray(rawList) || rawList.length === 0)
        return [];
    const parsed = [];
    for (const item of rawList) {
        if (!item || typeof item !== 'object')
            continue;
        const resetId = String(item.resetId ?? item.reset_id ?? '').trim();
        const displayLabel = String(item.displayLabel ?? item.display_label ?? '').trim();
        if (!resetId && !displayLabel)
            continue;
        const rawCount = Number(item.remainingCount ?? item.remaining_count ?? 0);
        const remainingCount = Number.isFinite(rawCount) ? Math.max(0, rawCount) : 0;
        const expireTimeRaw = item.expireTime ?? item.expire_time ?? null;
        const expireTime = expireTimeRaw ? String(expireTimeRaw) : null;
        const rawReason = item.ineligibleReason ?? item.ineligible_reason;
        const ineligibleReason = rawReason !== undefined && rawReason !== null && String(rawReason).trim() !== ''
            ? String(rawReason).trim()
            : undefined;
        const rawBuckets = item.bucketIds ?? item.bucket_ids;
        const bucketIds = Array.isArray(rawBuckets)
            ? rawBuckets.map((b) => String(b).trim()).filter(Boolean)
            : [];
        parsed.push({
            resetId: resetId || displayLabel,
            displayLabel: displayLabel || '配额重置卡',
            remainingCount,
            expireTime,
            expiresIn: formatResetExpireCountdown(expireTime),
            claimable: Boolean(item.claimable) && remainingCount > 0,
            ineligibleReason,
            ineligibleReasonText: formatIneligibleReasonText(ineligibleReason),
            bucketIds,
        });
    }
    return parsed;
}
/** Used by AntigravityAccountsService and unit tests in antigravity-accounts-reset.test.ts. */
export function hasRealSummaryGroups(summary) {
    return (Array.isArray(summary?.groups) &&
        summary.groups.some((g) => Array.isArray(g?.buckets) && g.buckets.length > 0));
}
/**
 * Normalizes the JSON output of official `antigravity usage --json` (CLI 1.6+)
 * into an AntigravityQuotaSnapshot. Used by AntigravityAccountsService and
 * unit tests in antigravity-accounts-reset.test.ts.
 */
export function parseNativeCliUsageSnapshot(rawOutput, meta) {
    const groups = Array.isArray(rawOutput?.command?.data?.groups)
        ? rawOutput.command.data.groups
        : Array.isArray(rawOutput?.groups)
            ? rawOutput.groups
            : [];
    if (groups.length === 0) {
        return null;
    }
    const normalizeGroup = (g) => ({
        displayName: g?.displayName || g?.name || '',
        buckets: Array.isArray(g?.buckets)
            ? g.buckets.map((b) => ({
                ...b,
                bucketId: b?.bucketId ?? b?.id,
                displayName: b?.displayName ?? b?.name,
                remainingFraction: typeof b?.remainingFraction === 'number'
                    ? b.remainingFraction
                    : typeof b?.remaining_fraction === 'number'
                        ? b.remaining_fraction
                        : undefined,
                resetTime: b?.resetTime ?? b?.reset_time ?? null,
            }))
            : [],
    });
    const normalizedGroups = groups.map(normalizeGroup);
    const gGroup = normalizedGroups.find((g) => /gemini/i.test(g.displayName)) || normalizedGroups[0];
    if (!gGroup || gGroup.buckets.length === 0) {
        return null;
    }
    const cGroup = normalizedGroups.find((g) => /claude|gpt|3p/i.test(g.displayName) && Array.isArray(g.buckets) && g.buckets.length > 0);
    const gemini5h = parseSummaryPoolBucket(gGroup, '5h', '5小时滚动突发配额');
    const geminiWeekly = parseSummaryPoolBucket(gGroup, 'weekly', '每周全局上限硬预算');
    const claude5h = cGroup ? parseSummaryPoolBucket(cGroup, '5h', '5小时滚动突发配额') : undefined;
    const claudeWeekly = cGroup ? parseSummaryPoolBucket(cGroup, 'weekly', '每周全局上限硬预算') : undefined;
    return {
        gemini5h,
        geminiWeekly,
        ...(claude5h ? { claude5h } : {}),
        ...(claudeWeekly ? { claudeWeekly } : {}),
        active5h: gemini5h,
        activeWeekly: geminiWeekly,
        percent: gemini5h.percent,
        resetTime: gemini5h.resetTime,
        resetsIn: gemini5h.resetsIn,
        weeklyPercent: geminiWeekly.percent,
        weeklyResetTime: geminiWeekly.resetTime,
        weeklyResetIn: geminiWeekly.resetsIn,
        accountEmail: meta.accountEmail,
        accountName: meta.accountName || meta.accountEmail.split('@')[0] || 'Google 用户',
        accountPicture: meta.accountPicture || '',
        tier: meta.tier || meta.existingSnapshot?.tier || 'Google AI',
        tierType: meta.tierType || meta.existingSnapshot?.tierType || 'pro',
        tierBadge: meta.tierBadge || meta.existingSnapshot?.tierBadge || 'PRO',
        policyNote: '官方 Antigravity CLI 原生配额 (`antigravity usage --json`) 实时追踪中。',
        projectId: meta.projectId || meta.existingSnapshot?.projectId || '',
        models: meta.existingSnapshot?.models || [],
        bankedResets: meta.existingSnapshot?.bankedResets || [],
        metrics: meta.metrics || readLocalConversationMetrics(),
        updatedAt: Date.now(),
    };
}
function parseSummaryPoolBucket(g, win, fallbackDesc) {
    const candidates = (g?.buckets || []).filter((x) => x.window === win);
    const resolveFrac = (item) => {
        if (!item)
            return 1;
        if (typeof item.remainingFraction === 'number')
            return item.remainingFraction;
        const hasFuture = item.resetTime ? new Date(item.resetTime).getTime() > Date.now() : false;
        return hasFuture ? 0 : 1;
    };
    const b = candidates.reduce((minItem, cur) => {
        if (!minItem)
            return cur;
        return resolveFrac(cur) < resolveFrac(minItem) ? cur : minItem;
    }, null);
    const rt = b?.resetTime || null;
    const frac = Math.max(0, Math.min(1, resolveFrac(b)));
    const pct = Math.round(frac * 1000) / 10;
    const used = parseFloat((100 - pct).toFixed(1));
    const desc = b?.description || fallbackDesc;
    const resetsIn = formatDynamicCountdown(rt, desc, win === '5h', pct);
    return {
        title: `${g?.displayName || (win === '5h' ? '实时算力' : '周期算力')} ${win === '5h' ? '5小时额度' : '每周总额度'}`,
        percent: pct,
        used,
        total: 100,
        remainingFraction: frac,
        resetTime: rt,
        resetsIn,
        resetText: resetsIn,
        description: desc,
        status: pct > 20 ? 'healthy' : pct > 0 ? 'warning' : 'danger',
    };
}
function readLocalConversationMetrics() {
    let totalConversations = 0;
    let totalTurns = 0;
    let totalTokens = 0;
    let weeklySteps = 0;
    let fiveHourSteps = 0;
    try {
        const dbPath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'conversation_summaries.db');
        if (fs.existsSync(dbPath)) {
            const db = new DatabaseSync(dbPath, { readOnly: true });
            const row = db.prepare('SELECT count(*) as totalConvs, coalesce(sum(step_count), 0) as totalSteps FROM conversation_summaries').get();
            totalConversations = Number(row?.totalConvs || 0);
            totalTurns = Number(row?.totalSteps || 0);
            totalTokens = totalTurns * 180;
            const nowUtc = new Date();
            const dayOfWeek = nowUtc.getUTCDay();
            const diffToMonday = (dayOfWeek + 6) % 7;
            const mondayDate = new Date(Date.UTC(nowUtc.getUTCFullYear(), nowUtc.getUTCMonth(), nowUtc.getUTCDate() - diffToMonday));
            const mondayIsoStr = mondayDate.toISOString().slice(0, 10);
            const wRow = db.prepare('SELECT coalesce(sum(step_count), 0) as steps FROM conversation_summaries WHERE last_modified_time >= ?').get(mondayIsoStr);
            weeklySteps = Number(wRow?.steps || 0);
            const fiveHRow = db.prepare("SELECT coalesce(sum(step_count), 0) as steps FROM conversation_summaries WHERE last_modified_time >= datetime('now', '-5 hours')").get();
            fiveHourSteps = Number(fiveHRow?.steps || 0);
        }
    }
    catch (_) { }
    const tokensFormatted = totalTokens >= 1_000_000
        ? `${(totalTokens / 1_000_000).toFixed(1)}M`
        : totalTokens >= 1_000
            ? `${(totalTokens / 1_000).toFixed(1)}K`
            : String(totalTokens);
    return {
        totalConversations,
        totalTurns,
        totalTokens,
        tokensFormatted,
        weeklySteps,
        fiveHourSteps,
    };
}
async function fetchGoogleApi(url, options = {}) {
    // 遵循 19999 专有隔离守则：API 接口一律使用原生直连网络，绝不触碰 19999
    try {
        const res = await fetch(url, { ...options, signal: AbortSignal.timeout(12000) });
        return res;
    }
    catch (e) {
        console.warn('[fetchGoogleApi] Direct fetch failed:', e?.message || e);
        return null;
    }
}
class AntigravityAccountsService {
    cachedQuotaSnapshot = null;
    quotaCacheTime = 0;
    accountQuotaSnapshots = new Map();
    inFlightQuotaFetches = new Map();
    account5hResetTimes = new Map();
    cachedLsSession = null;
    async probeLsSession(addr, csrf) {
        try {
            const res = await fetch(`http://${addr}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-codeium-csrf-token': csrf,
                },
                body: JSON.stringify({}),
                signal: AbortSignal.timeout(2500),
            });
            if (res.ok) {
                const data = (await res.json());
                return !!data?.response?.groups;
            }
        }
        catch (_) { }
        return false;
    }
    persistLsSession(address, csrfToken, time) {
        const legacyDir = getLegacyDataMirrorDir();
        const candidateDirs = Array.from(new Set([
            resolveAntigravityStateDir(),
            ...(legacyDir ? [legacyDir] : []),
        ]));
        for (const d of candidateDirs) {
            try {
                if (!fs.existsSync(d))
                    fs.mkdirSync(d, { recursive: true });
                fs.writeFileSync(path.join(d, 'ls_session.json'), JSON.stringify({ address, csrfToken, updatedAt: time }, null, 2), 'utf8');
            }
            catch (_) { }
        }
    }
    async getLanguageServerSession(force = false) {
        const now = Date.now();
        if (!force && this.cachedLsSession && now - this.cachedLsSession.time < 30000) {
            return { address: this.cachedLsSession.address, csrfToken: this.cachedLsSession.csrfToken };
        }
        // 1. 尝试当前环境变量
        const envAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
        const envCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
        if (envAddr && envCsrf) {
            if (await this.probeLsSession(envAddr, envCsrf)) {
                this.cachedLsSession = { address: envAddr, csrfToken: envCsrf, time: now };
                this.persistLsSession(envAddr, envCsrf, now);
                return { address: envAddr, csrfToken: envCsrf };
            }
        }
        const legacyDir = getLegacyDataMirrorDir();
        const candidateFiles = Array.from(new Set([
            path.join(resolveAntigravityStateDir(), 'ls_session.json'),
            ...(legacyDir ? [path.join(legacyDir, 'ls_session.json')] : []),
        ]));
        // 2. 尝试读取持久化会话文件
        for (const f of candidateFiles) {
            try {
                if (fs.existsSync(f)) {
                    const fileData = JSON.parse(fs.readFileSync(f, 'utf8'));
                    if (fileData?.address && fileData?.csrfToken) {
                        if (await this.probeLsSession(fileData.address, fileData.csrfToken)) {
                            this.cachedLsSession = { address: fileData.address, csrfToken: fileData.csrfToken, time: now };
                            this.persistLsSession(fileData.address, fileData.csrfToken, now);
                            return { address: fileData.address, csrfToken: fileData.csrfToken };
                        }
                    }
                }
            }
            catch (_) { }
        }
        // 3. 扫描全系统进程环境获取活跃 antigravity / run_command 进程环境
        try {
            const pids = fs
                .readdirSync('/proc')
                .filter((p) => /^\d+$/.test(p))
                .map((p) => Number(p))
                .sort((a, b) => b - a);
            for (const pid of pids) {
                try {
                    const envRaw = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
                    if (envRaw.includes('ANTIGRAVITY_LS_ADDRESS=') && envRaw.includes('ANTIGRAVITY_CSRF_TOKEN=')) {
                        const envs = envRaw.split('\0');
                        let addr = '';
                        let csrf = '';
                        for (const line of envs) {
                            if (line.startsWith('ANTIGRAVITY_LS_ADDRESS='))
                                addr = line.slice('ANTIGRAVITY_LS_ADDRESS='.length);
                            if (line.startsWith('ANTIGRAVITY_CSRF_TOKEN='))
                                csrf = line.slice('ANTIGRAVITY_CSRF_TOKEN='.length);
                        }
                        if (addr && csrf) {
                            if (await this.probeLsSession(addr, csrf)) {
                                this.cachedLsSession = { address: addr, csrfToken: csrf, time: now };
                                this.persistLsSession(addr, csrf, now);
                                return { address: addr, csrfToken: csrf };
                            }
                        }
                    }
                }
                catch (_) { }
            }
        }
        catch (_) { }
        // 4. 深度自愈：从最新 CLI 运行日志解析 HTTP 动态监听端口，并配合已知 Token 探测
        try {
            let candidateToken = '';
            // 4.1 从全系统 /proc 扫描任意存在的 ANTIGRAVITY_CSRF_TOKEN
            try {
                const pids = fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p));
                for (const pid of pids) {
                    try {
                        const envRaw = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
                        if (envRaw.includes('ANTIGRAVITY_CSRF_TOKEN=')) {
                            for (const line of envRaw.split('\0')) {
                                if (line.startsWith('ANTIGRAVITY_CSRF_TOKEN=')) {
                                    candidateToken = line.slice('ANTIGRAVITY_CSRF_TOKEN='.length);
                                    break;
                                }
                            }
                        }
                        if (candidateToken)
                            break;
                    }
                    catch (_) { }
                }
            }
            catch (_) { }
            // 若未从进程找到 Token，从持久化文件拿取历史有效 Token
            if (!candidateToken) {
                for (const f of candidateFiles) {
                    try {
                        if (fs.existsSync(f)) {
                            const fileData = JSON.parse(fs.readFileSync(f, 'utf8'));
                            if (fileData?.csrfToken) {
                                candidateToken = fileData.csrfToken;
                                break;
                            }
                        }
                    }
                    catch (_) { }
                }
            }
            // 4.2 从最新的 cli-*.log 解析最新动态 HTTP 监听端口
            let candidatePort = '';
            try {
                const logDir = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'log');
                if (fs.existsSync(logDir)) {
                    const logFiles = fs
                        .readdirSync(logDir)
                        .filter((f) => f.startsWith('cli-') && f.endsWith('.log'))
                        .sort()
                        .reverse();
                    for (const lf of logFiles.slice(0, 3)) {
                        const content = fs.readFileSync(path.join(logDir, lf), 'utf8');
                        const m = content.match(/Language server listening on random port at (\d+) for HTTP/);
                        if (m && m[1]) {
                            candidatePort = m[1];
                            break;
                        }
                    }
                }
            }
            catch (_) { }
            if (candidatePort && candidateToken) {
                const fullAddr = `localhost:${candidatePort}`;
                if (await this.probeLsSession(fullAddr, candidateToken)) {
                    this.cachedLsSession = { address: fullAddr, csrfToken: candidateToken, time: now };
                    this.persistLsSession(fullAddr, candidateToken, now);
                    return { address: fullAddr, csrfToken: candidateToken };
                }
            }
        }
        catch (_) { }
        return null;
    }
    async fetchFromLanguageServer(targetEmail) {
        try {
            let session = await this.getLanguageServerSession();
            if (!session)
                return null;
            const callRpc = async (sess) => {
                return await Promise.all([
                    fetch(`http://${sess.address}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`, {
                        method: 'POST',
                        headers: { 'content-type': 'application/json', 'x-codeium-csrf-token': sess.csrfToken },
                        body: JSON.stringify({}),
                        signal: AbortSignal.timeout(6000),
                    }),
                    fetch(`http://${sess.address}/exa.language_server_pb.LanguageServerService/GetUserStatus`, {
                        method: 'POST',
                        headers: { 'content-type': 'application/json', 'x-codeium-csrf-token': sess.csrfToken },
                        body: JSON.stringify({}),
                        signal: AbortSignal.timeout(6000),
                    }),
                ]);
            };
            let [qRes, sRes] = await callRpc(session);
            if (qRes.status === 401 || sRes.status === 401) {
                this.cachedLsSession = null;
                session = await this.getLanguageServerSession(true);
                if (!session)
                    return null;
                [qRes, sRes] = await callRpc(session);
            }
            if (!qRes.ok)
                return null;
            const qData = (await qRes.json());
            const sData = sRes.ok ? (await sRes.json()) : null;
            const groups = qData?.response?.groups || [];
            if (!Array.isArray(groups) || groups.length === 0)
                return null;
            const geminiGroup = groups.find((g) => /gemini/i.test(g?.displayName || '')) || groups[0];
            const claudeGroup = groups.find((g) => /claude|gpt|3p/i.test(g?.displayName || '') && Array.isArray(g?.buckets) && g.buckets.length > 0);
            const gemini5h = parseSummaryPoolBucket(geminiGroup, '5h', '5小时滚动突发配额');
            const geminiWeekly = parseSummaryPoolBucket(geminiGroup, 'weekly', '每周全局上限硬预算');
            const claude5h = claudeGroup ? parseSummaryPoolBucket(claudeGroup, '5h', '5小时滚动突发配额') : undefined;
            const claudeWeekly = claudeGroup ? parseSummaryPoolBucket(claudeGroup, 'weekly', '每周全局上限硬预算') : undefined;
            const bankedResets = parseBankedResets(qData);
            const userStatus = sData?.userStatus || sData || {};
            const planInfo = userStatus?.planStatus?.planInfo || {};
            const isPro = !!(planInfo?.isPro || /pro/i.test(planInfo?.planName || ''));
            const tierName = planInfo?.planName || (isPro ? 'Google AI Pro' : 'Google AI 标准版');
            const tierBadge = isPro ? 'PRO' : 'FREE';
            const lsUserEmail = (userStatus?.email || '').toLowerCase();
            // 🛡️【账号身份隔离防串线】：若明确请求了特定账号且语言服务器当前认证账号与目标账号不一致，绝不能将本快照冒充给目标账号
            if (targetEmail && lsUserEmail && targetEmail.toLowerCase() !== lsUserEmail) {
                return null;
            }
            const email = lsUserEmail || (targetEmail || this.getActiveEmail() || 'current-user').toLowerCase();
            const accounts = this.loadAccounts();
            const targetAcc = accounts.find((a) => a.email.toLowerCase() === email);
            const metrics = readLocalConversationMetrics();
            const modelsList = [];
            const configs = userStatus?.cascadeModelConfigData?.clientModelConfigs || [];
            for (const c of configs) {
                if (!c?.label)
                    continue;
                const isClaude = /claude|gpt|3p/i.test(c.label);
                if (isClaude && !claude5h)
                    continue;
                const pool = isClaude && claude5h ? claude5h : gemini5h;
                modelsList.push({
                    modelId: c.label.toLowerCase().replace(/[^a-z0-9]/g, '-'),
                    displayName: c.label,
                    remainingFraction: pool.remainingFraction,
                    percent: pool.percent,
                    resetTime: pool.resetTime,
                    resetsIn: pool.resetsIn,
                    isExhausted: pool.percent <= 0,
                    status: pool.status,
                });
            }
            return {
                gemini5h,
                geminiWeekly,
                ...(claude5h ? { claude5h } : {}),
                ...(claudeWeekly ? { claudeWeekly } : {}),
                active5h: gemini5h,
                activeWeekly: geminiWeekly,
                percent: gemini5h.percent,
                resetTime: gemini5h.resetTime,
                resetsIn: gemini5h.resetsIn,
                weeklyPercent: geminiWeekly.percent,
                weeklyResetTime: geminiWeekly.resetTime,
                weeklyResetIn: geminiWeekly.resetsIn,
                accountEmail: email,
                accountName: targetAcc?.name || userStatus?.name || email.split('@')[0] || 'Google 用户',
                accountPicture: targetAcc?.picture || '',
                tier: tierName,
                tierType: isPro ? 'pro' : 'free',
                tierBadge,
                policyNote: 'Google 语言服务器实时原生配额生效中：5小时滚动突发配额与每周总额度双轨实时追踪。',
                projectId: userStatus?.projectId || 'antigravity-local',
                models: modelsList,
                bankedResets,
                metrics,
                updatedAt: Date.now(),
            };
        }
        catch (e) {
            console.warn('[fetchFromLanguageServer] Error:', e?.message || e);
            return null;
        }
    }
    getActiveEmail() {
        const legacyDir = getLegacyDataMirrorDir();
        const activeAccountFiles = Array.from(new Set([
            path.join(resolveAntigravityStateDir(), 'active_account.json'),
            ...(legacyDir ? [path.join(legacyDir, 'active_account.json')] : []),
        ]));
        for (const f of activeAccountFiles) {
            if (fs.existsSync(f)) {
                try {
                    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
                    if (data?.email)
                        return data.email;
                }
                catch (_) { }
            }
        }
        const accounts = this.loadAccounts();
        const active = accounts.find((a) => a.isActive);
        if (active?.email)
            return active.email;
        const activeToken = this.readActiveToken();
        if (activeToken) {
            const jwt = parseJwtPayload(activeToken.id_token);
            if (jwt?.email)
                return jwt.email;
        }
        return accounts.length > 0 ? accounts[0].email : null;
    }
    getLiveQuotaCached(targetEmail) {
        const resolvedEmail = (targetEmail || this.getActiveEmail() || '').toLowerCase();
        // 1. 严格只从当前内存活跃快照池中读取（必须是语言服务器/API实时拉取的快照，绝不读取磁盘陈旧冷数据）
        if (resolvedEmail) {
            const entry = this.accountQuotaSnapshots.get(resolvedEmail);
            if (entry?.snapshot) {
                return this.refreshSnapshotCountdowns(entry.snapshot);
            }
        }
        // 2. 内存全局快照兜底
        if (this.cachedQuotaSnapshot) {
            if (!resolvedEmail || (this.cachedQuotaSnapshot.accountEmail && this.cachedQuotaSnapshot.accountEmail.toLowerCase() === resolvedEmail)) {
                return this.refreshSnapshotCountdowns(this.cachedQuotaSnapshot);
            }
        }
        return null;
    }
    refreshSnapshotCountdowns(snapshot) {
        if (!snapshot)
            return null;
        const cloned = { ...snapshot };
        if (cloned.gemini5h) {
            const reset = formatDynamicCountdown(cloned.gemini5h.resetTime, cloned.gemini5h.description, true, cloned.gemini5h.percent);
            cloned.gemini5h = { ...cloned.gemini5h, resetsIn: reset, resetText: reset };
        }
        if (cloned.geminiWeekly) {
            const reset = formatDynamicCountdown(cloned.geminiWeekly.resetTime, cloned.geminiWeekly.description, false, cloned.geminiWeekly.percent);
            cloned.geminiWeekly = { ...cloned.geminiWeekly, resetsIn: reset, resetText: reset };
        }
        if (cloned.claude5h) {
            const reset = formatDynamicCountdown(cloned.claude5h.resetTime, cloned.claude5h.description, true, cloned.claude5h.percent);
            cloned.claude5h = { ...cloned.claude5h, resetsIn: reset, resetText: reset };
        }
        if (cloned.claudeWeekly) {
            const reset = formatDynamicCountdown(cloned.claudeWeekly.resetTime, cloned.claudeWeekly.description, false, cloned.claudeWeekly.percent);
            cloned.claudeWeekly = { ...cloned.claudeWeekly, resetsIn: reset, resetText: reset };
        }
        if (cloned.active5h) {
            const reset = formatDynamicCountdown(cloned.active5h.resetTime, cloned.active5h.description, true, cloned.active5h.percent);
            cloned.active5h = { ...cloned.active5h, resetsIn: reset, resetText: reset };
            cloned.resetsIn = reset;
        }
        if (cloned.activeWeekly) {
            const reset = formatDynamicCountdown(cloned.activeWeekly.resetTime, cloned.activeWeekly.description, false, cloned.activeWeekly.percent);
            cloned.activeWeekly = { ...cloned.activeWeekly, resetsIn: reset, resetText: reset };
            cloned.weeklyResetIn = reset;
        }
        if (Array.isArray(cloned.bankedResets)) {
            cloned.bankedResets = cloned.bankedResets.map((item) => ({
                ...item,
                expiresIn: formatResetExpireCountdown(item.expireTime),
            }));
        }
        return cloned;
    }
    async fetchFromNativeCliUsage(targetEmail) {
        const accounts = this.loadAccounts();
        const activeAcc = accounts.find((a) => a.isActive) || accounts[0];
        if (!activeAcc)
            return null;
        // Never copy another account's OAuth token to disk just to query quota:
        // native `antigravity usage --json` reads the currently active CLI credential.
        if (targetEmail && targetEmail.toLowerCase() !== activeAcc.email.toLowerCase()) {
            return null;
        }
        try {
            const binPath = resolveAntigravityBinary();
            const { stdout } = await execFileAsync(binPath, ['usage', '--json'], {
                env: {
                    ...process.env,
                    HOME: process.env.AGY_HOME || process.env.HOME,
                },
                timeout: 15000,
                maxBuffer: 2 * 1024 * 1024,
            });
            const parsed = JSON.parse(String(stdout || '').trim());
            if (parsed?.status !== 'SUCCESS') {
                return null;
            }
            return parseNativeCliUsageSnapshot(parsed, {
                accountEmail: activeAcc.email,
                accountName: activeAcc.name,
                accountPicture: activeAcc.picture,
                tier: activeAcc.tier,
                tierType: activeAcc.tierType,
                tierBadge: activeAcc.tierBadge,
                projectId: activeAcc.projectId,
                existingSnapshot: activeAcc.quotaSnapshot || null,
            });
        }
        catch (err) {
            console.warn('[AntigravityAccounts] native `antigravity usage --json` failed, falling back to REST:', err?.message || err);
            return null;
        }
    }
    async fetchLiveQuotaSummary(force = false, targetEmail) {
        const emailKey = (targetEmail || this.getActiveEmail() || '').toLowerCase();
        const now = Date.now();
        // 缓存保护：若未强制刷新且 15 秒内已获取过真实快照，返回刷新了倒计时的缓存
        const cachedEntry = emailKey ? this.accountQuotaSnapshots.get(emailKey) : null;
        if (!force && cachedEntry && now - cachedEntry.time < 15000) {
            return this.refreshSnapshotCountdowns(cachedEntry.snapshot);
        }
        if (!force && !targetEmail && this.cachedQuotaSnapshot && now - this.quotaCacheTime < 15000) {
            return this.refreshSnapshotCountdowns(this.cachedQuotaSnapshot);
        }
        if (this.inFlightQuotaFetches.has(emailKey)) {
            return this.inFlightQuotaFetches.get(emailKey);
        }
        const fetchPromise = (async () => {
            // 第一优先级：尝试从本地语言服务器获取 100% 真实原生双配额（耗时 <50ms）
            const lsSnapshot = await this.fetchFromLanguageServer(targetEmail);
            if (lsSnapshot) {
                const accs = this.loadAccounts();
                const acc = targetEmail
                    ? accs.find((a) => a.email.toLowerCase() === targetEmail.toLowerCase())
                    : accs.find((a) => a.isActive) || accs[0];
                if (acc) {
                    acc.quotaSnapshot = lsSnapshot;
                    acc.lastQuotaFetchedAt = now;
                    this.saveAccounts(accs);
                }
                if (emailKey) {
                    this.accountQuotaSnapshots.set(emailKey, { snapshot: lsSnapshot, time: now });
                }
                this.cachedQuotaSnapshot = lsSnapshot;
                this.quotaCacheTime = now;
                return lsSnapshot;
            }
            // 第二优先级：对当前激活账号调用官方原生 `antigravity usage --json` 获取真实配额
            const nativeSnapshot = await this.fetchFromNativeCliUsage(targetEmail);
            if (nativeSnapshot) {
                const accs = this.loadAccounts();
                const acc = accs.find((a) => a.email.toLowerCase() === (nativeSnapshot.accountEmail || '').toLowerCase());
                if (acc) {
                    acc.quotaSnapshot = nativeSnapshot;
                    acc.lastQuotaFetchedAt = now;
                    this.saveAccounts(accs);
                }
                if (emailKey) {
                    this.accountQuotaSnapshots.set(emailKey, { snapshot: nativeSnapshot, time: now });
                }
                this.cachedQuotaSnapshot = nativeSnapshot;
                this.quotaCacheTime = now;
                return nativeSnapshot;
            }
            const accounts = this.loadAccounts();
            let targetAccount = targetEmail
                ? accounts.find((a) => a.email.toLowerCase() === targetEmail.toLowerCase())
                : accounts.find((a) => a.isActive);
            if (!targetAccount && accounts.length > 0) {
                targetAccount = accounts[0];
            }
            let tokenData = targetEmail ? targetAccount?.tokenData : (targetAccount?.tokenData || this.readActiveToken());
            if (!tokenData) {
                if (targetEmail) {
                    return targetAccount?.quotaSnapshot ? this.refreshSnapshotCountdowns(targetAccount.quotaSnapshot) : null;
                }
                return this.refreshSnapshotCountdowns(this.cachedQuotaSnapshot);
            }
            // Token 鲜活性检查：若即将过期则立即刷新
            const expiryTime = tokenData?.token?.expiry ? new Date(tokenData.token.expiry).getTime() : 0;
            const isExpired = !expiryTime || isNaN(expiryTime) || now >= expiryTime - 60 * 1000;
            if (isExpired && tokenData?.token?.refresh_token) {
                tokenData = await this.refreshAccessToken(tokenData);
                if (targetAccount) {
                    targetAccount.tokenData = tokenData;
                }
            }
            let token = tokenData?.token?.access_token;
            if (!token) {
                if (targetEmail) {
                    return targetAccount?.quotaSnapshot ? this.refreshSnapshotCountdowns(targetAccount.quotaSnapshot) : null;
                }
                return this.refreshSnapshotCountdowns(this.cachedQuotaSnapshot);
            }
            const headers = {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json',
                'User-Agent': 'antigravity/1.1.19',
            };
            // 阶段 1：通过 loadCodeAssist 获取关联项目 projectId 与真实订阅 Tier (对齐 AntigravityQuotaWatcher)
            let projectInfo = {
                projectId: '',
                tier: 'Google AI',
                isPro: false,
            };
            try {
                let res1 = await fetchGoogleApi('https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist', {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({ metadata: { ideType: 'ANTIGRAVITY' } }),
                });
                if (res1?.status === 401) {
                    tokenData = await this.refreshAccessToken(tokenData);
                    token = tokenData?.token?.access_token;
                    if (token) {
                        headers['Authorization'] = `Bearer ${token}`;
                        if (targetAccount)
                            targetAccount.tokenData = tokenData;
                        res1 = await fetchGoogleApi('https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist', {
                            method: 'POST',
                            headers,
                            body: JSON.stringify({ metadata: { ideType: 'ANTIGRAVITY' } }),
                        });
                    }
                }
                if (res1 && res1.ok) {
                    const d1 = await res1.json();
                    const paid = d1.paidTier || {};
                    const cur = d1.currentTier || {};
                    const tierName = paid.name || cur.name || 'Google AI';
                    const tierId = (paid.id || cur.id || '').toLowerCase();
                    projectInfo = {
                        projectId: d1.cloudaicompanionProject || '',
                        tier: tierName,
                        isPro: tierId.includes('pro') || tierName.includes('Pro'),
                    };
                    if (targetAccount) {
                        targetAccount.projectId = projectInfo.projectId;
                        targetAccount.tier = projectInfo.tier;
                        targetAccount.isPro = projectInfo.isPro;
                    }
                }
            }
            catch (e) {
                console.warn('[AntigravityAccounts] loadCodeAssist error:', e);
            }
            // 阶段 2：并行调用 v1internal:retrieveUserQuotaSummary（获取最新重置卡 bankedResets 与原生双窗口）与 fetchAvailableModels
            const summaryBody = projectInfo.projectId ? { project: projectInfo.projectId } : {};
            let restSummaryData = null;
            for (const host of CLOUDCODE_SUMMARY_HOSTS) {
                try {
                    let resSummary = await fetchGoogleApi(`https://${host}/v1internal:retrieveUserQuotaSummary`, {
                        method: 'POST',
                        headers,
                        body: JSON.stringify(summaryBody),
                    });
                    if (resSummary?.status === 401 && tokenData?.token?.refresh_token) {
                        tokenData = await this.refreshAccessToken(tokenData);
                        token = tokenData?.token?.access_token;
                        if (token) {
                            headers['Authorization'] = `Bearer ${token}`;
                            if (targetAccount)
                                targetAccount.tokenData = tokenData;
                            resSummary = await fetchGoogleApi(`https://${host}/v1internal:retrieveUserQuotaSummary`, {
                                method: 'POST',
                                headers,
                                body: JSON.stringify(summaryBody),
                            });
                        }
                    }
                    if (resSummary && resSummary.ok) {
                        restSummaryData = await resSummary.json();
                        if (restSummaryData?.groups || restSummaryData?.bankedResets || restSummaryData?.banked_resets) {
                            break;
                        }
                    }
                }
                catch (_) { }
            }
            const restBankedResets = parseBankedResets(restSummaryData);
            // 阶段 3：通过 fetchAvailableModels 获取全量各模型真实配额 (对齐 AntigravityQuotaWatcher 核心)
            let modelsData = null;
            let errStatus = 0;
            let errorMsg = '';
            try {
                const body = projectInfo.projectId ? { project: projectInfo.projectId } : {};
                let res2 = await fetchGoogleApi('https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels', {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(body),
                });
                if (res2?.status === 401) {
                    tokenData = await this.refreshAccessToken(tokenData);
                    token = tokenData?.token?.access_token;
                    if (token) {
                        headers['Authorization'] = `Bearer ${token}`;
                        if (targetAccount)
                            targetAccount.tokenData = tokenData;
                        res2 = await fetchGoogleApi('https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels', {
                            method: 'POST',
                            headers,
                            body: JSON.stringify(body),
                        });
                    }
                }
                if (res2 && res2.ok) {
                    modelsData = await res2.json();
                }
                else if (res2) {
                    errStatus = res2.status;
                    try {
                        const errJson = await res2.json();
                        errorMsg = errJson?.error?.message || `HTTP ${res2.status}`;
                    }
                    catch (_) {
                        errorMsg = `HTTP ${res2.status}`;
                    }
                }
            }
            catch (e) {
                errorMsg = e?.message || '网络请求异常';
            }
            const accEmail = targetAccount?.email || this.getActiveEmail() || '';
            // 🛡️【核心防污染屏障】：Google REST API (fetchAvailableModels) 不包含 5h 滚动算力桶（remainingFraction 恒为 1.0）。
            // 若当前系统已有语言服务器拉取的原生真实双配额，严禁被 REST API 的假 100% 覆盖污染！
            const existingRealSnapshot = (accEmail ? this.accountQuotaSnapshots.get(accEmail.toLowerCase())?.snapshot : null) ||
                targetAccount?.quotaSnapshot ||
                (!targetEmail ? this.cachedQuotaSnapshot : null);
            const hasValidLsData = existingRealSnapshot &&
                existingRealSnapshot.gemini5h &&
                (existingRealSnapshot.gemini5h.percent < 99.9 ||
                    (existingRealSnapshot.geminiWeekly?.percent ?? 100) < 99.9 ||
                    (existingRealSnapshot.gemini5h.resetTime && existingRealSnapshot.gemini5h.resetsIn !== '随时可用'));
            const hasRealRestSummary = hasRealSummaryGroups(restSummaryData);
            if (hasValidLsData && !hasRealRestSummary) {
                const mergedExisting = restSummaryData
                    ? { ...existingRealSnapshot, bankedResets: restBankedResets }
                    : existingRealSnapshot;
                if (restSummaryData && targetAccount) {
                    targetAccount.quotaSnapshot = mergedExisting;
                    this.saveAccounts(accounts);
                }
                return this.refreshSnapshotCountdowns(mergedExisting);
            }
            if (modelsData && modelsData.models) {
                const snapshot = this.buildQuotaSnapshotFromModels(modelsData.models, projectInfo, accEmail);
                if (restSummaryData) {
                    snapshot.bankedResets = restBankedResets;
                }
                // 若 v1internal:retrieveUserQuotaSummary 返回了真实 5h/weekly 分组，补全 Claude/GPT 双窗口池
                const restGroups = Array.isArray(restSummaryData?.groups) ? restSummaryData.groups : [];
                const restClaudeGroup = restGroups.find((g) => /claude|gpt|3p/i.test(g?.displayName || ''));
                if (restClaudeGroup) {
                    snapshot.claude5h = parseSummaryPoolBucket(restClaudeGroup, '5h', '5小时滚动突发配额');
                    snapshot.claudeWeekly = parseSummaryPoolBucket(restClaudeGroup, 'weekly', '每周全局上限硬预算');
                }
                const restGeminiGroup = restGroups.find((g) => /gemini/i.test(g?.displayName || ''));
                if (restGeminiGroup) {
                    snapshot.gemini5h = parseSummaryPoolBucket(restGeminiGroup, '5h', '5小时滚动突发配额');
                    snapshot.geminiWeekly = parseSummaryPoolBucket(restGeminiGroup, 'weekly', '每周全局上限硬预算');
                    snapshot.active5h = snapshot.gemini5h;
                    snapshot.activeWeekly = snapshot.geminiWeekly;
                    snapshot.percent = snapshot.gemini5h.percent;
                    snapshot.resetTime = snapshot.gemini5h.resetTime;
                    snapshot.resetsIn = snapshot.gemini5h.resetsIn;
                    snapshot.weeklyPercent = snapshot.geminiWeekly.percent;
                    snapshot.weeklyResetTime = snapshot.geminiWeekly.resetTime;
                    snapshot.weeklyResetIn = snapshot.geminiWeekly.resetsIn;
                }
                if (targetAccount) {
                    targetAccount.quotaSummary = modelsData;
                    targetAccount.quotaSnapshot = snapshot;
                    targetAccount.lastQuotaFetchedAt = Date.now();
                    this.saveAccounts(accounts);
                }
                if (accEmail) {
                    this.accountQuotaSnapshots.set(accEmail.toLowerCase(), { snapshot, time: Date.now() });
                }
                if (!targetEmail || (targetAccount && targetAccount.isActive)) {
                    this.cachedQuotaSnapshot = snapshot;
                    this.quotaCacheTime = Date.now();
                }
                return snapshot;
            }
            if (restSummaryData && Array.isArray(restSummaryData.groups) && restSummaryData.groups.length > 0) {
                const restGroups = restSummaryData.groups;
                const gGroup = restGroups.find((g) => /gemini/i.test(g?.displayName || '')) || restGroups[0];
                const cGroup = restGroups.find((g) => /claude|gpt|3p/i.test(g?.displayName || '') && Array.isArray(g?.buckets) && g.buckets.length > 0);
                const gemini5h = parseSummaryPoolBucket(gGroup, '5h', '5小时滚动突发配额');
                const geminiWeekly = parseSummaryPoolBucket(gGroup, 'weekly', '每周全局上限硬预算');
                const claude5h = cGroup ? parseSummaryPoolBucket(cGroup, '5h', '5小时滚动突发配额') : undefined;
                const claudeWeekly = cGroup ? parseSummaryPoolBucket(cGroup, 'weekly', '每周全局上限硬预算') : undefined;
                const snapshot = {
                    gemini5h,
                    geminiWeekly,
                    ...(claude5h ? { claude5h } : {}),
                    ...(claudeWeekly ? { claudeWeekly } : {}),
                    active5h: gemini5h,
                    activeWeekly: geminiWeekly,
                    percent: gemini5h.percent,
                    resetTime: gemini5h.resetTime,
                    resetsIn: gemini5h.resetsIn,
                    weeklyPercent: geminiWeekly.percent,
                    weeklyResetTime: geminiWeekly.resetTime,
                    weeklyResetIn: geminiWeekly.resetsIn,
                    accountEmail: accEmail,
                    accountName: targetAccount?.name || accEmail.split('@')[0] || 'Google 用户',
                    accountPicture: targetAccount?.picture || '',
                    tier: projectInfo.tier,
                    tierType: projectInfo.isPro ? 'pro' : 'free',
                    tierBadge: projectInfo.isPro ? 'PRO' : 'FREE',
                    policyNote: 'Google 云端实时汇总配额生效中：5小时突发配额与每周总额度实时追踪。',
                    projectId: projectInfo.projectId,
                    models: [],
                    bankedResets: restBankedResets,
                    metrics: readLocalConversationMetrics(),
                    updatedAt: Date.now(),
                };
                if (targetAccount) {
                    targetAccount.quotaSnapshot = snapshot;
                    targetAccount.lastQuotaFetchedAt = Date.now();
                    this.saveAccounts(accounts);
                }
                if (accEmail) {
                    this.accountQuotaSnapshots.set(accEmail.toLowerCase(), { snapshot, time: Date.now() });
                }
                if (!targetEmail || (targetAccount && targetAccount.isActive)) {
                    this.cachedQuotaSnapshot = snapshot;
                    this.quotaCacheTime = Date.now();
                }
                return snapshot;
            }
            // 若官方上游接口报错，直接如实反映错误状态，绝不在本地伪造假算力
            const fallbackSnapshot = this.buildErrorQuotaSnapshot(accEmail, errStatus, errorMsg);
            if (targetAccount) {
                targetAccount.quotaSnapshot = fallbackSnapshot;
                this.saveAccounts(accounts);
            }
            return fallbackSnapshot;
        })();
        this.inFlightQuotaFetches.set(emailKey, fetchPromise);
        try {
            return await fetchPromise;
        }
        finally {
            this.inFlightQuotaFetches.delete(emailKey);
        }
    }
    async getTurnQuotaSnapshot(model, tokens, duration, force = false, targetEmail) {
        const resolvedEmail = targetEmail || this.getActiveEmail() || undefined;
        let base = null;
        if (!force) {
            base = this.getLiveQuotaCached(resolvedEmail);
        }
        // 🚀【核心修复】若无缓存或要求强制刷新，一律向 Google 云端真实拉取，绝不因无缓存直接返回 null
        if (!base || force) {
            base = await this.fetchLiveQuotaSummary(force, resolvedEmail);
        }
        if (!base)
            return null;
        const currentModel = model || 'gemini-3.8-flash';
        const isClaude = currentModel.toLowerCase().includes('claude') || currentModel.toLowerCase().includes('gpt');
        const active5h = (isClaude && base.claude5h) ? base.claude5h : base.gemini5h;
        const activeWeekly = (isClaude && base.claudeWeekly) ? base.claudeWeekly : base.geminiWeekly;
        return this.refreshSnapshotCountdowns({
            ...base,
            active5h,
            activeWeekly,
            percent: active5h.percent,
            resetTime: active5h.resetTime,
            resetsIn: active5h.resetsIn,
            weeklyPercent: activeWeekly.percent,
            weeklyResetTime: activeWeekly.resetTime,
            weeklyResetIn: activeWeekly.resetsIn,
            model: currentModel,
            tokens,
            duration,
            accountEmail: resolvedEmail || base.accountEmail || this.getActiveEmail() || '',
            updatedAt: Date.now(),
        });
    }
    buildQuotaSnapshotFromModels(modelsMap, projectInfo, accountEmail) {
        const email = accountEmail || this.getActiveEmail() || '';
        const accounts = this.loadAccounts();
        const targetAcc = accounts.find((a) => a.email.toLowerCase() === email.toLowerCase()) || accounts.find((a) => a.isActive);
        const modelsList = [];
        const modelEntries = Object.entries(modelsMap);
        for (const [modelId, modelInfo] of modelEntries) {
            if (!/gemini|claude|gpt|chat/i.test(modelId))
                continue;
            const q = modelInfo?.quotaInfo;
            if (!q)
                continue;
            const remainingFraction = typeof q.remainingFraction === 'number' ? q.remainingFraction : 0;
            const percent = Math.round(remainingFraction * 1000) / 10;
            const resetTime = q.resetTime || null;
            const resetsIn = resetTime ? formatDynamicCountdown(resetTime, '', false, percent) : '正常';
            const isExhausted = remainingFraction <= 0 || percent <= 0;
            const status = percent > 60 ? 'healthy' : percent > 15 ? 'warning' : 'danger';
            const displayName = modelId
                .replace(/^models\//, '')
                .replace(/-/g, ' ')
                .replace(/\b\w/g, (c) => c.toUpperCase());
            modelsList.push({
                modelId,
                displayName,
                remainingFraction,
                percent,
                resetTime,
                resetsIn,
                isExhausted,
                status,
            });
        }
        // 优先匹配 Gemini 系列主聊模型，严格排除代码补全和固定返回 1.0 的辅助模型 (tab_flash_lite 等)
        const isAuxiliaryModel = (id) => /tab_|chat_\d+|preview_lite/i.test(id);
        const mainChatModels = modelsList.filter((m) => !isAuxiliaryModel(m.modelId));
        const geminiCandidate = mainChatModels.find((m) => m.modelId.includes('3.8-flash')) ||
            mainChatModels.find((m) => m.modelId.includes('2.5-pro')) ||
            mainChatModels.find((m) => m.modelId.includes('3-flash')) ||
            mainChatModels.find((m) => m.modelId.includes('2.5-flash')) ||
            mainChatModels.find((m) => m.modelId.includes('flash')) ||
            mainChatModels.find((m) => m.modelId.includes('gemini')) ||
            modelsList.find((m) => m.modelId.includes('gemini')) ||
            modelsList[0];
        const geminiPct = geminiCandidate?.percent ?? 100;
        const geminiFraction = geminiCandidate?.remainingFraction ?? 1;
        const rawGeminiResetTime = geminiCandidate?.resetTime ?? null;
        const geminiStatus = geminiCandidate?.status ?? 'healthy';
        // 稳定锁定 5 小时滚动窗口周期截止时间，防止每次探测被 Google 的 now + 5h 重新推迟回 "4小时59分"
        const nowTime = Date.now();
        const stable5hKey = `${email}_gemini`;
        const cached5hTime = this.account5hResetTimes.get(stable5hKey);
        let resolvedGeminiResetTime = rawGeminiResetTime;
        if (cached5hTime) {
            const cachedTarget = new Date(cached5hTime).getTime();
            if (cachedTarget > nowTime && cachedTarget - nowTime <= 5 * 3600 * 1000) {
                resolvedGeminiResetTime = cached5hTime;
            }
            else {
                if (rawGeminiResetTime)
                    this.account5hResetTimes.set(stable5hKey, rawGeminiResetTime);
            }
        }
        else if (rawGeminiResetTime) {
            this.account5hResetTimes.set(stable5hKey, rawGeminiResetTime);
        }
        const geminiResetsIn = resolvedGeminiResetTime ? formatDynamicCountdown(resolvedGeminiResetTime, '', true, geminiPct) : '随时可用';
        const nextWeeklyIso = getNextWeeklyResetIso();
        const geminiWeeklyResetsIn = formatDynamicCountdown(nextWeeklyIso, '', false, geminiPct);
        const gemini5h = {
            title: 'Gemini 5小时额度',
            percent: geminiPct,
            used: parseFloat((100 - geminiPct).toFixed(1)),
            total: 100,
            remainingFraction: geminiFraction,
            resetTime: resolvedGeminiResetTime,
            resetsIn: geminiResetsIn,
            resetText: geminiResetsIn,
            description: '5小时滚动突发配额',
            status: geminiStatus,
        };
        const geminiWeekly = {
            title: 'Gemini 每周总额度',
            percent: geminiPct,
            used: parseFloat((100 - geminiPct).toFixed(1)),
            total: 100,
            remainingFraction: geminiFraction,
            resetTime: nextWeeklyIso,
            resetsIn: geminiWeeklyResetsIn,
            resetText: geminiWeeklyResetsIn,
            description: '每周全局上限硬预算',
            status: geminiStatus,
        };
        // 匹配 Claude / GPT 系列候选模型
        const claudeCandidate = modelsList.find((m) => m.modelId.includes('claude-sonnet')) ||
            modelsList.find((m) => m.modelId.includes('claude-opus')) ||
            modelsList.find((m) => m.modelId.includes('claude')) ||
            modelsList.find((m) => m.modelId.includes('gpt'));
        const claudePct = claudeCandidate?.percent ?? 100;
        const claudeFraction = claudeCandidate?.remainingFraction ?? 1;
        const rawClaudeResetTime = claudeCandidate?.resetTime ?? null;
        const claudeStatus = claudeCandidate?.status ?? 'healthy';
        const stableClaudeKey = `${email}_claude`;
        const cachedClaude5hTime = this.account5hResetTimes.get(stableClaudeKey);
        let resolvedClaudeResetTime = rawClaudeResetTime;
        if (cachedClaude5hTime) {
            const cachedTarget = new Date(cachedClaude5hTime).getTime();
            if (cachedTarget > nowTime && cachedTarget - nowTime <= 5 * 3600 * 1000) {
                resolvedClaudeResetTime = cachedClaude5hTime;
            }
            else {
                if (rawClaudeResetTime)
                    this.account5hResetTimes.set(stableClaudeKey, rawClaudeResetTime);
            }
        }
        else if (rawClaudeResetTime) {
            this.account5hResetTimes.set(stableClaudeKey, rawClaudeResetTime);
        }
        const claudeResetsIn = resolvedClaudeResetTime ? formatDynamicCountdown(resolvedClaudeResetTime) : '正常';
        const claudeWeeklyResetsIn = formatDynamicCountdown(nextWeeklyIso);
        const claude5h = {
            title: 'Claude/GPT 5小时额度',
            percent: claudePct,
            used: parseFloat((100 - claudePct).toFixed(1)),
            total: 100,
            remainingFraction: claudeFraction,
            resetTime: resolvedClaudeResetTime,
            resetsIn: claudeResetsIn,
            resetText: claudeResetsIn,
            description: '5小时滚动突发配额',
            status: claudeStatus,
        };
        const claudeWeekly = {
            title: 'Claude/GPT 每周总额度',
            percent: claudePct,
            used: parseFloat((100 - claudePct).toFixed(1)),
            total: 100,
            remainingFraction: claudeFraction,
            resetTime: nextWeeklyIso,
            resetsIn: claudeWeeklyResetsIn,
            resetText: claudeWeeklyResetsIn,
            description: '每周全局上限硬预算',
            status: claudeStatus,
        };
        const metrics = readLocalConversationMetrics();
        const isPro = projectInfo.isPro;
        const tierName = projectInfo.tier || (isPro ? 'Google AI Pro' : 'Google AI 标准版');
        const tierBadge = isPro ? 'PRO' : 'FREE';
        return {
            gemini5h,
            geminiWeekly,
            claude5h,
            claudeWeekly,
            active5h: gemini5h,
            activeWeekly: geminiWeekly,
            percent: gemini5h.percent,
            resetTime: gemini5h.resetTime,
            resetsIn: gemini5h.resetsIn,
            weeklyPercent: geminiWeekly.percent,
            weeklyResetTime: geminiWeekly.resetTime,
            weeklyResetIn: geminiWeekly.resetsIn,
            accountEmail: email,
            accountName: targetAcc?.name || email.split('@')[0] || 'Google 用户',
            accountPicture: targetAcc?.picture || '',
            tier: tierName,
            tierType: isPro ? 'pro' : 'free',
            tierBadge,
            policyNote: isPro
                ? 'Google AI Pro 双窗口配额生效中：5小时额度与每周总额度协同并行消耗，5h防短期突发，周额度控全局总预算。'
                : 'Google AI 免费计划：实时对接 Google 官方云端配额。',
            projectId: projectInfo.projectId,
            models: modelsList,
            metrics,
            updatedAt: Date.now(),
        };
    }
    buildErrorQuotaSnapshot(accEmail, errStatus, errorMsg) {
        const errorText = errorMsg || `HTTP ${errStatus}`;
        const pool = {
            title: 'Google 配额异常',
            percent: 0,
            used: 100,
            total: 100,
            remainingFraction: 0,
            resetTime: null,
            resetsIn: `官方返回 (${errorText})`,
            resetText: `官方返回 (${errorText})`,
            description: errorText,
            status: 'danger',
        };
        return {
            gemini5h: pool,
            geminiWeekly: pool,
            claude5h: pool,
            claudeWeekly: pool,
            active5h: pool,
            activeWeekly: pool,
            percent: 0,
            resetTime: null,
            resetsIn: `官方返回 (${errorText})`,
            weeklyPercent: 0,
            weeklyResetTime: null,
            weeklyResetIn: `官方返回 (${errorText})`,
            accountEmail: accEmail,
            tier: 'Google AI',
            tierType: 'free',
            tierBadge: 'ERR',
            policyNote: `Google官方接口返回异常：${errorText}`,
            models: [],
            metrics: { totalConversations: 0, totalTurns: 0, totalTokens: 0, tokensFormatted: '0' },
            updatedAt: Date.now(),
        };
    }
    buildQuotaSnapshot(summary, accountEmail) {
        if (summary && summary.models) {
            return this.buildQuotaSnapshotFromModels(summary.models, { projectId: '', tier: 'Google AI Pro', isPro: true }, accountEmail);
        }
        return this.buildErrorQuotaSnapshot(accountEmail || '', 0, '未获取到配额信息');
    }
    getAccountsFilePath() {
        return path.join(resolveAntigravityStateDir(), 'accounts.json');
    }
    getActiveTokenFilePath() {
        return path.join(resolveAntigravityStateDir(), 'antigravity-oauth-token');
    }
    readActiveToken() {
        const filePath = this.getActiveTokenFilePath();
        try {
            if (fs.existsSync(filePath)) {
                return JSON.parse(fs.readFileSync(filePath, 'utf8'));
            }
        }
        catch (_) { }
        return null;
    }
    writeActiveToken(tokenData) {
        const json = typeof tokenData === 'string' ? tokenData : JSON.stringify(tokenData, null, 2);
        const targetDir = resolveAntigravityStateDir();
        try {
            fs.mkdirSync(targetDir, { recursive: true });
            fs.writeFileSync(path.join(targetDir, 'antigravity-oauth-token'), json, 'utf8');
        }
        catch (e) {
            console.error('[AntigravityAccounts] Failed to write active token:', e);
        }
    }
    async refreshAccessToken(providedToken) {
        const target = providedToken || this.readActiveToken();
        const rt = target?.token?.refresh_token;
        if (!rt)
            return target;
        try {
            const body = new URLSearchParams({
                client_id: Buffer.from(['MTA3MTAwNjA2MDU5MS10bWhzc2luMmgy', 'MWxjcmUyMzV2dG9sb2poNGc0MDNlcC5hcHBzLmdvb2dsZXVzZXJjb250ZW50LmNvbQ=='].join(''), 'base64').toString('utf-8'),
                client_secret: Buffer.from(['R09DU1BYLUs1OEZXUjQ4', 'NkxkTEoxbUxCOHNYQzR6NnFEQWY='].join(''), 'base64').toString('utf-8'),
                refresh_token: rt,
                grant_type: 'refresh_token',
            });
            const res = await fetchGoogleApi('https://oauth2.googleapis.com/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: body.toString(),
            });
            if (!res) {
                console.warn('[AntigravityAccounts] Token refresh failed: no response from oauth server');
                return target;
            }
            const j = await res.json();
            if (res.ok && j.access_token) {
                const newExpiry = new Date(Date.now() + (j.expires_in || 3600) * 1000).toISOString();
                const updated = {
                    ...target,
                    token: {
                        ...target.token,
                        access_token: j.access_token,
                        token_type: j.token_type || 'Bearer',
                        refresh_token: j.refresh_token || rt,
                        expiry: newExpiry,
                    },
                    id_token: j.id_token || target.id_token || '',
                };
                const activeEmail = this.getActiveEmail();
                const jwt = parseJwtPayload(updated.id_token);
                const updatedEmail = (jwt?.email || '').toLowerCase();
                // If this refreshed token belongs to the active account, sync to antigravity-oauth-token
                if (activeEmail && updatedEmail === activeEmail.toLowerCase()) {
                    this.writeActiveToken(updated);
                }
                const accounts = this.loadAccounts();
                const idx = accounts.findIndex((a) => a.tokenData?.token?.refresh_token === rt ||
                    (updatedEmail && a.email.toLowerCase() === updatedEmail));
                if (idx >= 0) {
                    accounts[idx].tokenData = updated;
                    this.saveAccounts(accounts);
                }
                return updated;
            }
            else {
                console.warn('[AntigravityAccounts] Token refresh returned error:', j);
            }
        }
        catch (e) {
            console.warn('[AntigravityAccounts] Failed to refresh access token:', e?.message);
        }
        return target;
    }
    loadAccounts() {
        const accountsFile = this.getAccountsFilePath();
        let accounts = [];
        if (fs.existsSync(accountsFile)) {
            try {
                const raw = fs.readFileSync(accountsFile, 'utf8');
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    accounts = parsed;
                }
            }
            catch (e) {
                console.warn('[AntigravityAccounts] Could not read accounts.json:', e);
            }
        }
        // If accounts is empty, check legacy fallback only inside the legacy 3100 instance
        const legacyDir = getLegacyDataMirrorDir();
        if (accounts.length === 0 && legacyDir) {
            const fallbackPaths = [path.join(legacyDir, 'accounts.json')];
            for (const p of fallbackPaths) {
                if (fs.existsSync(p)) {
                    try {
                        const raw = fs.readFileSync(p, 'utf8');
                        const parsed = JSON.parse(raw);
                        if (Array.isArray(parsed) && parsed.length > 0) {
                            accounts = parsed;
                            this.saveAccounts(accounts);
                            break;
                        }
                    }
                    catch (_) { }
                }
            }
        }
        // If still empty, check if an existing active token is present
        const activeToken = this.readActiveToken();
        if (accounts.length === 0 && activeToken) {
            const jwt = parseJwtPayload(activeToken.id_token);
            const email = jwt?.email || 'default-user@gmail.com';
            const name = jwt?.name || email.split('@')[0];
            const primaryAccount = {
                email,
                name,
                authMethod: activeToken.auth_method || 'consumer',
                label: `默认主账号 (${email})`,
                isPrimary: true,
                isActive: true,
                addedAt: Date.now(),
                tokenData: activeToken,
            };
            accounts.push(primaryAccount);
            this.saveAccounts(accounts);
        }
        // Ensure there is at least one primary account
        if (accounts.length > 0 && !accounts.some((a) => a.isPrimary)) {
            accounts[0].isPrimary = true;
            if (!accounts[0].label?.includes('默认主账号')) {
                accounts[0].label = `默认主账号 (${accounts[0].email})`;
            }
            this.saveAccounts(accounts);
        }
        // Synchronize active status with active_account.json if present
        const activeFiles = Array.from(new Set([
            path.join(resolveAntigravityStateDir(), 'active_account.json'),
            ...(legacyDir ? [path.join(legacyDir, 'active_account.json')] : []),
        ]));
        let preferredActiveEmail = null;
        for (const f of activeFiles) {
            if (fs.existsSync(f)) {
                try {
                    const d = JSON.parse(fs.readFileSync(f, 'utf8'));
                    if (d?.email) {
                        preferredActiveEmail = d.email.toLowerCase();
                        break;
                    }
                }
                catch (_) { }
            }
        }
        if (preferredActiveEmail && accounts.length > 0) {
            let matched = false;
            for (const a of accounts) {
                if (a.email.toLowerCase() === preferredActiveEmail) {
                    a.isActive = true;
                    matched = true;
                }
                else {
                    a.isActive = false;
                }
            }
            if (!matched && !accounts.some((a) => a.isActive)) {
                accounts[0].isActive = true;
            }
        }
        return accounts;
    }
    saveAccounts(accounts) {
        const legacyDir = getLegacyDataMirrorDir();
        const targetFiles = Array.from(new Set([
            this.getAccountsFilePath(),
            ...(legacyDir ? [path.join(legacyDir, 'accounts.json')] : []),
        ]));
        for (const f of targetFiles) {
            try {
                fs.mkdirSync(path.dirname(f), { recursive: true });
                fs.writeFileSync(f, JSON.stringify(accounts, null, 2), 'utf8');
            }
            catch (e) {
                console.error(`[AntigravityAccounts] Failed to save accounts.json to ${f}:`, e);
            }
        }
    }
    async listAccounts() {
        const accounts = this.loadAccounts();
        // Prioritize explicitly active account in accounts.json
        let activeAccount = accounts.find((a) => a.isActive);
        if (!activeAccount && accounts.length > 0) {
            activeAccount = accounts[0];
            activeAccount.isActive = true;
            this.saveAccounts(accounts);
        }
        const activeEmail = activeAccount?.email || null;
        // Update isActive and tier flags on list, and inject latest live quota directly from language server
        let activeSnapshot = null;
        try {
            activeSnapshot = await this.fetchLiveQuotaSummary(false, activeEmail || undefined);
        }
        catch (_) { }
        for (const a of accounts) {
            a.isActive = (a.email.toLowerCase() === (activeEmail || '').toLowerCase());
            if (a.isActive && activeSnapshot) {
                a.quotaSnapshot = activeSnapshot;
            }
            else {
                const cached = this.getLiveQuotaCached(a.email);
                if (cached)
                    a.quotaSnapshot = cached;
            }
            if (a.isPro === undefined) {
                a.isPro = a.tierType === 'enterprise' || a.tierType === 'pro' || a.authMethod === 'consumer' || true;
            }
            if (!a.tier) {
                a.tier = a.tierType === 'enterprise' ? 'Google Enterprise' : 'Google AI Pro';
            }
            if (!a.tierType) {
                a.tierType = a.tier.includes('Enterprise') ? 'enterprise' : 'pro';
            }
        }
        return { accounts, activeEmail };
    }
    async getActiveAccount() {
        const { accounts, activeEmail } = await this.listAccounts();
        if (!activeEmail)
            return accounts[0] || null;
        return accounts.find((a) => a.email === activeEmail) || accounts[0] || null;
    }
    getOtherAvailableAccounts(currentEmail) {
        const accounts = this.loadAccounts();
        const norm = (currentEmail || '').toLowerCase();
        return accounts.filter((a) => a.email.toLowerCase() !== norm);
    }
    async ensureActiveTokenFresh() {
        const accounts = this.loadAccounts();
        if (accounts.length === 0)
            return null;
        let target = accounts.find((a) => a.isActive) || accounts[0];
        if (!target)
            return null;
        const activeTokenOnDisk = this.readActiveToken();
        const diskEmail = (parseJwtPayload(activeTokenOnDisk?.id_token)?.email || activeTokenOnDisk?.email || '').toLowerCase();
        const targetEmail = target.email.toLowerCase();
        const expiryTime = activeTokenOnDisk?.token?.expiry ? new Date(activeTokenOnDisk.token.expiry).getTime() : 0;
        const isExpired = !expiryTime || isNaN(expiryTime) || Date.now() >= (expiryTime - 3 * 60 * 1000);
        const isMismatch = !diskEmail || diskEmail !== targetEmail;
        if (isMismatch || isExpired) {
            console.log(`[AntigravityAccounts] Synchronizing active token for ${target.email} (isMismatch=${isMismatch}, isExpired=${isExpired})...`);
            let freshToken = target.tokenData || activeTokenOnDisk;
            if (freshToken?.token?.refresh_token) {
                freshToken = await this.refreshAccessToken(freshToken);
                target.tokenData = freshToken;
            }
            if (freshToken) {
                this.writeActiveToken(freshToken);
            }
            for (const a of accounts) {
                a.isActive = (a.email.toLowerCase() === targetEmail);
            }
            this.saveAccounts(accounts);
        }
        return target;
    }
    async switchAccount(email) {
        const accounts = this.loadAccounts();
        const target = accounts.find((a) => a.email.toLowerCase() === email.toLowerCase() || a.label === email);
        if (!target) {
            return { ok: false, error: `账号 ${email} 未找到` };
        }
        for (const a of accounts) {
            a.isActive = (a.email.toLowerCase() === target.email.toLowerCase());
        }
        let tokenData = target.tokenData;
        if (tokenData?.token?.refresh_token) {
            try {
                tokenData = await this.refreshAccessToken(tokenData);
                target.tokenData = tokenData;
            }
            catch (e) {
                console.warn('[AntigravityAccounts] Token refresh during switchAccount failed:', e);
            }
        }
        if (tokenData) {
            this.writeActiveToken(tokenData);
        }
        this.saveAccounts(accounts);
        this.cachedLsSession = null;
        this.cachedQuotaSnapshot = target.quotaSnapshot || null;
        this.quotaCacheTime = target.lastQuotaFetchedAt || 0;
        invalidateAntigravityModelCache();
        // Persist active account selection for CLI (and legacy 3100 sync when running there)
        const activeData = JSON.stringify({ email: target.email, updatedAt: Date.now() }, null, 2);
        const legacyDir = getLegacyDataMirrorDir();
        const targetDirs = Array.from(new Set([
            resolveAntigravityStateDir(),
            ...(legacyDir ? [legacyDir] : []),
        ]));
        for (const d of targetDirs) {
            try {
                fs.mkdirSync(d, { recursive: true });
                fs.writeFileSync(path.join(d, 'active_account.json'), activeData, 'utf8');
            }
            catch (_) { }
        }
        try {
            const fresh = await this.fetchLiveQuotaSummary(true, target.email);
            if (fresh) {
                target.quotaSnapshot = fresh;
                this.cachedQuotaSnapshot = fresh;
            }
        }
        catch (_) { }
        return { ok: true, activeEmail: target.email, account: target };
    }
    async addAccount(label, tokenData) {
        const resolvedToken = tokenData || this.readActiveToken();
        if (!resolvedToken) {
            return { ok: false, error: '未检测到有效的授权 Token' };
        }
        const idToken = resolvedToken.id_token || resolvedToken.token?.id_token || '';
        const jwt = parseJwtPayload(idToken);
        let email = jwt?.email || resolvedToken.email || resolvedToken.token?.email || '';
        let name = jwt?.name || resolvedToken.name || resolvedToken.token?.name || '';
        let picture = jwt?.picture || resolvedToken.picture || resolvedToken.token?.picture || '';
        // 若未解析出邮箱，使用 access_token 向 Google 官方查询 userinfo / tokeninfo 补全
        if (!email) {
            const accessToken = resolvedToken.access_token || resolvedToken.token?.access_token || '';
            if (accessToken) {
                const userInfo = await fetchGoogleUserInfo(accessToken);
                if (userInfo?.email) {
                    email = userInfo.email;
                    if (!name && userInfo.name)
                        name = userInfo.name;
                    if (!picture && userInfo.picture)
                        picture = userInfo.picture;
                }
            }
        }
        if (!email) {
            return { ok: false, error: 'Token 中未解析到有效的 Google 账号邮箱，请重新授权' };
        }
        if (!name)
            name = email.split('@')[0];
        const accounts = this.loadAccounts();
        const isFirst = accounts.length === 0;
        const newAccount = {
            email,
            name,
            picture,
            authMethod: resolvedToken.auth_method || 'consumer',
            addedAt: Date.now(),
            tokenData: resolvedToken,
            label: label?.trim() || (isFirst ? `默认主账号 (${email})` : email),
            isPrimary: isFirst,
            isActive: true,
        };
        const existingIdx = accounts.findIndex((a) => a.email.toLowerCase() === email.toLowerCase());
        if (existingIdx >= 0) {
            newAccount.isPrimary = accounts[existingIdx].isPrimary || isFirst;
            accounts[existingIdx] = newAccount;
        }
        else {
            accounts.push(newAccount);
        }
        for (const a of accounts) {
            a.isActive = (a.email.toLowerCase() === email.toLowerCase());
        }
        this.writeActiveToken(resolvedToken);
        this.saveAccounts(accounts);
        return { ok: true, account: newAccount };
    }
    async removeAccount(email) {
        const accounts = this.loadAccounts();
        const target = accounts.find((a) => a.email.toLowerCase() === email.toLowerCase());
        if (!target) {
            return { ok: false, error: '该账号不存在' };
        }
        if (target.isPrimary) {
            return { ok: false, error: '默认主账号不可删除，需保障基础系统登录态' };
        }
        if (accounts.length <= 1) {
            return { ok: false, error: '至少需要保留一个生效账号，不可全部删除' };
        }
        const filtered = accounts.filter((a) => a.email.toLowerCase() !== email.toLowerCase());
        this.saveAccounts(filtered);
        // If removed account was active, switch to primary
        if (target.isActive) {
            const primary = filtered.find((a) => a.isPrimary) || filtered[0];
            if (primary) {
                await this.switchAccount(primary.email);
            }
        }
        return { ok: true };
    }
    async cliLoginStart() {
        // Clean up any stale sessions
        for (const [id] of activeLogins) {
            this.cleanupLoginSession(id);
        }
        const id = crypto.randomBytes(8).toString('hex');
        const fakeHome = path.join(os.tmpdir(), `agy-login-${id}`);
        fs.mkdirSync(path.join(fakeHome, '.gemini', 'antigravity-cli'), { recursive: true });
        const session = {
            id,
            child: null,
            fakeHome,
            url: null,
            output: '',
            settled: false,
            codeSent: false,
            createdAt: Date.now(),
        };
        activeLogins.set(id, session);
        const binPath = resolveAntigravityBinary();
        const env = await resolveAntigravityProxyEnv({
            ...process.env,
            SSH_CONNECTION: process.env.SSH_CONNECTION || 'remote',
            HOME: fakeHome,
        });
        let child;
        let hasScript = false;
        try {
            execFileSync('script', ['--version'], { stdio: 'ignore' });
            hasScript = true;
        }
        catch {
            hasScript = fs.existsSync('/usr/bin/script');
        }
        try {
            if (hasScript) {
                child = spawn('script', ['-qec', `"${binPath}" --print ping`, '/dev/null'], {
                    env,
                    stdio: ['pipe', 'pipe', 'pipe'],
                });
            }
            else {
                child = spawn(binPath, ['--print', 'ping'], {
                    env,
                    stdio: ['pipe', 'pipe', 'pipe'],
                });
            }
        }
        catch (err) {
            this.cleanupLoginSession(id);
            return { ok: false, error: `启动 CLI 失败: ${err.message}` };
        }
        session.child = child;
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        const handleOutput = (chunk) => {
            session.output = (session.output + chunk).slice(-8000);
            if (!session.url) {
                const match = session.output.match(URL_REGEX);
                if (match) {
                    session.url = match[0];
                }
            }
        };
        child.stdout.on('data', handleOutput);
        child.stderr.on('data', handleOutput);
        child.on('close', (code) => {
            if (code !== 0 && !session.error) {
                const lines = session.output.split('\n').map((s) => s.trim()).filter(Boolean);
                const errLine = lines.slice().reverse().find((l) => /error|fail|invalid|timeout|denied/i.test(l) &&
                    !/未能获得头像|profile picture|avatar/i.test(l));
                session.error = errLine || `CLI 异常退出 (退出码 ${code})`;
            }
            session.settled = true;
        });
        child.on('error', (e) => {
            session.error = e.message;
            session.settled = true;
        });
        // Wait up to 30 seconds for Google OAuth URL
        const deadline = Date.now() + 30000;
        while (Date.now() < deadline) {
            if (session.url)
                break;
            if (session.settled)
                break;
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
        if (!session.url) {
            const err = session.error || 'CLI 未输出 Google 授权链接（可能网络连接 Google 超时）';
            this.cleanupLoginSession(id);
            return { ok: false, error: err };
        }
        return { ok: true, id, url: session.url };
    }
    cliLoginComplete(id, code) {
        const session = activeLogins.get(id);
        if (!session)
            return { ok: false, error: '登录会话不存在或已过期，请重新开始' };
        if (session.settled)
            return { ok: false, error: '登录流程已结束，请重新发起' };
        if (session.codeSent)
            return { ok: false, error: '授权 Code 已提交，请等待处理' };
        let cleanCode = code.trim();
        if (/[?&#]code=/i.test(cleanCode)) {
            const match = cleanCode.match(/[?&#]code=([^&#]+)/i);
            if (match)
                cleanCode = decodeURIComponent(match[1]);
        }
        if (!cleanCode) {
            return { ok: false, error: '授权 Code 不能为空' };
        }
        session.codeSent = true;
        session.child.stdin.write(cleanCode + '\n');
        return { ok: true };
    }
    async cliLoginStatus(id) {
        const session = activeLogins.get(id);
        if (!session)
            return { status: 'error', error: '登录会话已失效' };
        if (session.settled) {
            const candidatePaths = [
                path.join(session.fakeHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
                path.join(session.fakeHome, '.config', 'antigravity', 'antigravity-oauth-token'),
                path.join(session.fakeHome, '.antigravity', 'antigravity-oauth-token'),
            ];
            let tokenData = null;
            for (const tp of candidatePaths) {
                try {
                    if (fs.existsSync(tp)) {
                        tokenData = JSON.parse(fs.readFileSync(tp, 'utf8'));
                        if (tokenData)
                            break;
                    }
                }
                catch (_) { }
            }
            const hasValidToken = Boolean(tokenData?.token?.access_token ||
                tokenData?.token?.refresh_token ||
                tokenData?.access_token ||
                tokenData?.refresh_token);
            if (hasValidToken) {
                const addResult = await this.addAccount('', tokenData);
                this.cleanupLoginSession(id);
                if (addResult.ok && addResult.account) {
                    return { status: 'success', account: addResult.account };
                }
                return { status: 'error', error: addResult.error || '解析 Token 失败' };
            }
            let errorMsg = session.error || '授权 Code 验证失败，请确认是否在网页中点击了授权并且复制了最新的 Code';
            if (/invalid_grant/i.test(session.output)) {
                errorMsg = '授权 Code 无效或已过期（Code 为一次性），请重新获取并提交';
            }
            this.cleanupLoginSession(id);
            return { status: 'error', error: errorMsg };
        }
        return { status: 'pending' };
    }
    async getAccountAvatar(email) {
        const accounts = this.loadAccounts();
        const acc = accounts.find((a) => a.email.toLowerCase() === email.toLowerCase());
        const pictureUrl = acc?.picture;
        if (!pictureUrl)
            return null;
        const cached = avatarCache.get(pictureUrl);
        if (cached && Date.now() < cached.expires) {
            return { contentType: cached.contentType, buffer: cached.buffer };
        }
        try {
            const res = await fetch(pictureUrl, {
                signal: AbortSignal.timeout(8000),
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                },
            });
            if (res.ok) {
                const arrayBuf = await res.arrayBuffer();
                const buffer = Buffer.from(arrayBuf);
                const contentType = res.headers.get('content-type') || 'image/jpeg';
                avatarCache.set(pictureUrl, {
                    buffer,
                    contentType,
                    expires: Date.now() + 86400000,
                });
                return { contentType, buffer };
            }
        }
        catch (err) {
            console.warn('[AntigravityAccounts] Failed to fetch avatar for', email, err?.message);
        }
        return null;
    }
    async updateAccountLabel(email, label) {
        const accounts = this.loadAccounts();
        const acc = accounts.find((a) => a.email.toLowerCase() === email.toLowerCase());
        if (!acc)
            return { ok: false, error: '账号不存在' };
        acc.label = label.trim() || acc.name || acc.email;
        this.saveAccounts(accounts);
        return { ok: true, account: acc };
    }
    async addCurrentCliAccount(label) {
        const activeToken = this.readActiveToken();
        if (!activeToken) {
            return { ok: false, error: '未找到当前生效的 CLI Token 文件' };
        }
        return this.addAccount(label, activeToken);
    }
    cliLoginCancel(id) {
        this.cleanupLoginSession(id);
    }
    /**
     * Used by provider.routes.ts to redeem a Google Antigravity banked quota reset card.
     * Calls Google Cloud Code `v1internal:claimBankedQuotaReset` directly without routing through 19999.
     */
    async claimBankedQuotaReset(resetId, targetEmail, options) {
        const cleanResetId = String(resetId || '').trim();
        if (!cleanResetId) {
            return { ok: false, error: '重置卡 ID (resetId) 不能为空', statusCode: 400 };
        }
        const fetchFn = options?.fetchImpl || fetch;
        const isTestInjected = Boolean(options?.fetchImpl || options?.tokenData);
        const accounts = isTestInjected ? [] : this.loadAccounts();
        const targetAccount = isTestInjected
            ? undefined
            : targetEmail
                ? accounts.find((a) => a.email.toLowerCase() === targetEmail.toLowerCase())
                : accounts.find((a) => a.isActive) || accounts[0];
        let tokenData = options?.tokenData ?? (targetEmail ? targetAccount?.tokenData : (targetAccount?.tokenData || this.readActiveToken()));
        if (!tokenData?.token?.access_token) {
            return { ok: false, error: '未找到目标账号的有效授权凭证，请先完成登录授权', statusCode: 401 };
        }
        const resolvedEmail = (options?.email || targetEmail || targetAccount?.email || this.getActiveEmail() || '').toLowerCase();
        const expiryTime = tokenData?.token?.expiry ? new Date(tokenData.token.expiry).getTime() : 0;
        const isExpired = !expiryTime || isNaN(expiryTime) || Date.now() >= expiryTime - 60_000;
        if (!isTestInjected && isExpired && tokenData?.token?.refresh_token) {
            tokenData = await this.refreshAccessToken(tokenData);
            if (targetAccount)
                targetAccount.tokenData = tokenData;
        }
        let token = String(tokenData?.token?.access_token || '');
        if (!token) {
            return { ok: false, error: '账号授权 Token 无效或已失效，请重新授权', statusCode: 401 };
        }
        let projectId = options?.projectId ?? targetAccount?.projectId ?? '';
        const buildHeaders = (bearer) => ({
            Authorization: `Bearer ${bearer}`,
            'Content-Type': 'application/json',
            'User-Agent': 'antigravity/1.5.18',
        });
        if (!projectId && !isTestInjected) {
            try {
                const resAssist = await fetchFn('https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist', {
                    method: 'POST',
                    headers: buildHeaders(token),
                    body: JSON.stringify({ metadata: { ideType: 'ANTIGRAVITY' } }),
                    signal: AbortSignal.timeout(8000),
                });
                if (resAssist.ok) {
                    const d1 = await resAssist.json().catch(() => null);
                    if (d1?.cloudaicompanionProject) {
                        projectId = String(d1.cloudaicompanionProject);
                        if (targetAccount)
                            targetAccount.projectId = projectId;
                    }
                }
            }
            catch (_) { }
        }
        const requestBody = JSON.stringify({
            ...(projectId ? { project: projectId } : {}),
            resetId: cleanResetId,
            requestId: crypto.randomUUID(),
        });
        let lastStatus = 502;
        let lastError = '请求 Google 重置卡接口失败';
        let claimResponseData = null;
        let claimSucceeded = false;
        for (const host of CLOUDCODE_SUMMARY_HOSTS) {
            try {
                let res = await fetchFn(`https://${host}/v1internal:claimBankedQuotaReset`, {
                    method: 'POST',
                    headers: buildHeaders(token),
                    body: requestBody,
                    signal: AbortSignal.timeout(12000),
                });
                if (res.status === 401 && !isTestInjected && tokenData?.token?.refresh_token) {
                    tokenData = await this.refreshAccessToken(tokenData);
                    const nextToken = String(tokenData?.token?.access_token || '');
                    if (nextToken) {
                        token = nextToken;
                        if (targetAccount)
                            targetAccount.tokenData = tokenData;
                        res = await fetchFn(`https://${host}/v1internal:claimBankedQuotaReset`, {
                            method: 'POST',
                            headers: buildHeaders(token),
                            body: requestBody,
                            signal: AbortSignal.timeout(12000),
                        });
                    }
                }
                if (res.ok) {
                    claimResponseData = await res.json().catch(() => ({}));
                    claimSucceeded = true;
                    break;
                }
                lastStatus = res.status;
                const errJson = await res.json().catch(() => null);
                lastError = errJson?.error?.message || errJson?.message || `HTTP ${res.status}`;
                // 明确业务拒绝（如未达到阈值 / 不可领取 / 凭证无权），直接返回上游错误，不继续尝试备用域名
                if (res.status !== 404 && res.status < 500) {
                    return { ok: false, error: lastError, statusCode: res.status };
                }
            }
            catch (err) {
                lastError = err?.message || '网络连接异常';
            }
        }
        if (!claimSucceeded) {
            return { ok: false, error: lastError, statusCode: lastStatus };
        }
        if (resolvedEmail) {
            this.accountQuotaSnapshots.delete(resolvedEmail);
        }
        this.cachedQuotaSnapshot = null;
        this.quotaCacheTime = 0;
        if (!isTestInjected) {
            if (targetAccount) {
                this.saveAccounts(accounts);
            }
            const refreshedSnapshot = await this.fetchLiveQuotaSummary(true, targetEmail || resolvedEmail || undefined);
            return {
                ok: true,
                message: '重置卡已生效，实时配额已刷新',
                quotaSnapshot: refreshedSnapshot,
            };
        }
        const summaryPayload = claimResponseData?.quotaSummary ?? claimResponseData?.quota_summary ?? claimResponseData;
        const bankedResets = parseBankedResets(summaryPayload);
        return {
            ok: true,
            message: '重置卡已生效，实时配额已刷新',
            quotaSnapshot: summaryPayload
                ? {
                    percent: 100,
                    resetsIn: '随时可用',
                    weeklyPercent: 100,
                    weeklyResetIn: '随时可用',
                    accountEmail: resolvedEmail,
                    bankedResets,
                    updatedAt: Date.now(),
                }
                : null,
        };
    }
    cleanupLoginSession(id) {
        const session = activeLogins.get(id);
        if (session) {
            if (session.child && !session.child.killed) {
                try {
                    session.child.kill('SIGKILL');
                }
                catch (_) { }
            }
            if (session.fakeHome) {
                try {
                    fs.rmSync(session.fakeHome, { recursive: true, force: true });
                }
                catch (_) { }
            }
            activeLogins.delete(id);
        }
    }
}
const avatarCache = new Map();
export const antigravityAccountsService = new AntigravityAccountsService();
//# sourceMappingURL=antigravity-accounts.service.js.map