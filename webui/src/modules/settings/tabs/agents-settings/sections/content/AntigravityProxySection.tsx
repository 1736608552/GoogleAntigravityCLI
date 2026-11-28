import { useState, useEffect, useCallback } from 'react';
import {
  Globe,
  Zap,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  RotateCw,
  Loader2,
  Shield,
  Users,
  Check,
  ChevronDown,
  ChevronUp,
  MapPin,
} from 'lucide-react';

import { api, readApiJson } from '@/shared/api';
import { Badge, Button } from '@/shared/ui';
import { AntigravityUrnBalanceCard } from '@/modules/settings/tabs/agents-settings/sections/content/AntigravityUrnBalanceCard';

type AntigravityProxySectionProps = {
  onNavigateToAccounts?: () => void;
};

type BringYourLocation = {
  name: string;
  code: string;
  zh: string;
  flag: string;
  count: number;
  stable: boolean;
  privacy: boolean;
};

type TestResult = {
  success: boolean;
  latencyMs: number;
  mode: 'yes' | 'no';
  message: string;
  httpCode?: number;
};

type ProxyStatusData = {
  enabled: boolean;
  mode: 'yes' | 'no';
  socksPort: number;
  socksListening: boolean;
  country: string;
  region: string;
  city: string;
  stable: boolean;
  privacy: boolean;
  quantum: boolean;
  activeProviderCount: number | null;
  activeCountry: string;
  scaleToZero?: boolean;
  idleState?: 'active' | 'idle' | 'sleeping';
  idleSecondsRemaining?: number;
  activeTurns?: number;
  health?: {
    lastCheckTime: number;
    healthy: boolean;
    latencyMs: number;
    message: string;
    rotateCount: number;
    lastRotatedTime: number;
    watchdogActive?: boolean;
    isRotating?: boolean;
    probeState?: 'sleeping' | 'probing' | 'verified' | 'failed';
  };
};

const DEFAULT_LOCATIONS: BringYourLocation[] = [
  { name: 'United States', code: 'us', zh: '美国', flag: '🇺🇸', count: 36948, stable: true, privacy: false },
  { name: 'Germany', code: 'de', zh: '德国', flag: '🇩🇪', count: 11537, stable: true, privacy: true },
  { name: 'Canada', code: 'ca', zh: '加拿大', flag: '🇨🇦', count: 3265, stable: true, privacy: true },
  { name: 'Vietnam', code: 'vn', zh: '越南', flag: '🇻🇳', count: 2890, stable: true, privacy: false },
  { name: 'United Kingdom', code: 'gb', zh: '英国', flag: '🇬🇧', count: 2410, stable: true, privacy: true },
  { name: 'Netherlands', code: 'nl', zh: '荷兰', flag: '🇳🇱', count: 1980, stable: true, privacy: true },
  { name: 'France', code: 'fr', zh: '法国', flag: '🇫🇷', count: 1820, stable: true, privacy: true },
  { name: 'Australia', code: 'au', zh: '澳大利亚', flag: '🇦🇺', count: 1650, stable: true, privacy: false },
  { name: 'Singapore', code: 'sg', zh: '新加坡', flag: '🇸🇬', count: 1420, stable: true, privacy: true },
  { name: 'Japan', code: 'jp', zh: '日本', flag: '🇯🇵', count: 1380, stable: true, privacy: true },
  { name: 'Hong Kong', code: 'hk', zh: '中国香港', flag: '🇭🇰', count: 1250, stable: true, privacy: true },
];

/** Used by AgentsSettingsTab to configure URnetwork SOCKS5 proxy settings and live status. */
export default function AntigravityProxySection({ onNavigateToAccounts }: AntigravityProxySectionProps) {
  const [proxyEnabled, setProxyEnabled] = useState(true);
  const [userAuth, setUserAuth] = useState('');
  const [password, setPassword] = useState('');
  const [hasPassword, setHasPassword] = useState(false);
  const [country, setCountry] = useState('United States');
  const [customCountry, setCustomCountry] = useState('');
  const [isCustomCountry, setIsCustomCountry] = useState(false);
  const [region, setRegion] = useState('');
  const [city, setCity] = useState('');
  const [providerId, setProviderId] = useState('');
  const [stable, setStable] = useState(false);
  const [privacy, setPrivacy] = useState(true);
  const [quantum, setQuantum] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [locations, setLocations] = useState<BringYourLocation[]>(DEFAULT_LOCATIONS);
  const [proxyStatus, setProxyStatus] = useState<ProxyStatusData | null>(null);

  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isRestarting, setIsRestarting] = useState(false);
  const [isRotating, setIsRotating] = useState(false);
  const [urnLoginStatus, setUrnLoginStatus] = useState<'idle' | 'logging_in' | 'logged_in' | 'failed'>('idle');
  const [urnLoginDetail, setUrnLoginDetail] = useState<string>('');
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);

  // Tracks pending manual sleep/wake requests for the Scale-to-Zero proxy mechanism
  const [isSleepingProxy, setIsSleepingProxy] = useState(false);

  // Incremented after credential updates to trigger live billing refresh in the child card.
  const [balanceRefreshKey, setBalanceRefreshKey] = useState(0);

  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadProxyStatusOnly = useCallback(async () => {
    try {
      const stRes = await api.providers.getAntigravityProxyStatus();
      if (stRes.ok) {
        const stData = await readApiJson<any>(stRes);
        const data = stData?.data || stData;
        if (data && typeof data === 'object') {
          setProxyStatus(data);
        }
      }
    } catch (_) {}
  }, []);

  const loadAllSettings = useCallback(async () => {
    setIsLoading(true);
    try {
      let resolvedLocations = DEFAULT_LOCATIONS;
      try {
        const locRes = await api.providers.getAntigravityProxyLocations();
        if (locRes.ok) {
          const locData = await readApiJson<any>(locRes);
          const locs = locData?.data?.locations || locData?.locations;
          if (Array.isArray(locs) && locs.length > 0) {
            resolvedLocations = locs;
            setLocations(locs);
          }
        }
      } catch (_) {}

      try {
        const sRes = await api.providers.getAntigravityProxySettings();
        if (sRes.ok) {
          const sData = await readApiJson<any>(sRes);
          const p = sData?.data?.proxy || sData?.proxy;
          if (p) {
            setProxyEnabled(p.enabled !== false && p.mode !== 'no');
            setUserAuth(p.userAuth || '');
            setHasPassword(Boolean(p.hasPassword));
            const currentCountry = p.country || 'United States';
            const inList = resolvedLocations.some(
              (l) => l.name.toLowerCase() === currentCountry.toLowerCase(),
            );
            if (inList) {
              setIsCustomCountry(false);
              setCountry(currentCountry);
              setCustomCountry('');
            } else {
              setIsCustomCountry(true);
              setCustomCountry(currentCountry);
            }
            setRegion(p.region || '');
            setCity(p.city || '');
            setProviderId(p.providerId || '');
            if (p.region || p.city || p.providerId) {
              setShowAdvanced(true);
            }
            setStable(Boolean(p.stable));
            setPrivacy(p.privacy !== false);
            setQuantum(p.quantum !== false);
          }
        }
      } catch (_) {}

      await loadProxyStatusOnly();
    } catch (_) {
      // Graceful error handling - do not crash
    } finally {
      setIsLoading(false);
    }
  }, [loadProxyStatusOnly]);

  useEffect(() => {
    void loadAllSettings();
  }, [loadAllSettings]);

  // 轻量本地状态同步（只查本地后端内存/端口状态，绝不发送外网 Ping 或账单请求）
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadProxyStatusOnly();
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [loadProxyStatusOnly]);

  // 本地 1 秒平滑递减空闲休眠倒计时，消除 UI 秒数卡死问题
  useEffect(() => {
    if (!proxyStatus?.enabled || !proxyStatus?.socksListening || proxyStatus?.idleState !== 'idle') {
      return;
    }
    const timer = window.setInterval(() => {
      setProxyStatus((prev) => {
        if (!prev || prev.idleState !== 'idle' || !prev.idleSecondsRemaining || prev.idleSecondsRemaining <= 0) {
          return prev;
        }
        return {
          ...prev,
          idleSecondsRemaining: Math.max(0, prev.idleSecondsRemaining - 1),
        };
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [proxyStatus?.enabled, proxyStatus?.socksListening, proxyStatus?.idleState]);

  const handleCountryChange = (val: string) => {
    if (val === '__custom__') {
      setIsCustomCountry(true);
      if (!customCountry) setCustomCountry(country);
    } else {
      setIsCustomCountry(false);
      setCountry(val);
    }
  };

  const waitForUrnLoginCompletion = useCallback(async () => {
    setUrnLoginStatus('logging_in');
    setUrnLoginDetail('正在登录 URnetwork 并建立多节点连接...');
    setSuccessMsg('⏳ 正在登录 URnetwork 并建立连接，请稍候...');
    setErrorMsg(null);
    for (let i = 0; i < 8; i += 1) {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        const testRes = await api.providers.testAntigravityProxy('yes');
        if (testRes.ok) {
          const td = await readApiJson<any>(testRes);
          const result = td?.data || td;
          if (result?.success || result?.ok) {
            const ms = result.latencyMs ? `${result.latencyMs}ms` : '已连通';
            setUrnLoginStatus('logged_in');
            setUrnLoginDetail(`URnetwork 已登录并就绪 (${ms})`);
            setTestResult(result);
            setSuccessMsg(`✅ URnetwork 登录成功，代理已就绪 (${ms})`);
            void loadProxyStatusOnly();
            return;
          }
        }
      } catch {
        // continue polling
      }
    }
    setUrnLoginStatus('failed');
    setUrnLoginDetail('节点建连较慢或暂不可达，请尝试切换国家（如 United States）或点击测速');
    setSuccessMsg(null);
    setErrorMsg('代理节点建连超时，建议切换国家（如 United States）后重试，或点击「测速」查看详细状态');
    void loadProxyStatusOnly();
  }, [loadProxyStatusOnly]);

  const handleSwitchProxyMode = async (enable: boolean) => {
    setProxyEnabled(enable);
    setIsSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await api.providers.saveAntigravityProxySettings({
        proxy: {
          enabled: enable,
          mode: enable ? 'yes' : 'no',
          restartImmediately: enable && Boolean(userAuth.trim()) && (Boolean(password) || hasPassword),
        },
      });
      if (!res.ok) {
        setProxyEnabled(!enable);
        const d = await readApiJson<any>(res);
        setErrorMsg('切换模式失败: ' + (d?.data?.error || d?.error || '未知错误'));
        return;
      }
      if (!enable) {
        setUrnLoginStatus('idle');
        setUrnLoginDetail('');
        setTestResult(null);
        setSuccessMsg('网络连接模式已切换为：⚡ 直连模式 (Direct)');
        setTimeout(() => setSuccessMsg(null), 4000);
        await loadProxyStatusOnly();
      } else {
        setSuccessMsg('网络连接模式已切换为：🌐 SOCKS5 代理模式');
        await loadProxyStatusOnly();
        if (userAuth.trim() && (Boolean(password) || hasPassword)) {
          void waitForUrnLoginCompletion();
        } else {
          setTimeout(() => setSuccessMsg(null), 4000);
        }
      }
    } catch (e: any) {
      setProxyEnabled(!enable);
      setErrorMsg('切换网络模式异常: ' + (e?.message || '网络异常'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveSettings = async () => {
    setIsSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    const finalCountry = isCustomCountry ? customCountry.trim() : country;
    const hasCreds = Boolean(userAuth.trim()) && (Boolean(password) || hasPassword);
    const shouldRestartNow = proxyEnabled && hasCreds;
    const payload = {
      proxy: {
        enabled: proxyEnabled,
        mode: proxyEnabled ? 'yes' : 'no',
        userAuth: userAuth.trim(),
        password: password ? password : undefined,
        country: finalCountry || 'United States',
        region: region.trim(),
        city: city.trim(),
        providerId: providerId.trim(),
        stable,
        privacy,
        quantum,
        restartImmediately: shouldRestartNow,
      },
    };

    try {
      const res = await api.providers.saveAntigravityProxySettings(payload);
      if (res.ok) {
        const d = await readApiJson<any>(res);
        setSuccessMsg('✓ ' + (d?.data?.message || d?.message || '代理配置已保存成功！'));
        if (password) {
          setHasPassword(true);
          setPassword('');
        }
        setBalanceRefreshKey((prev) => prev + 1);
        await loadProxyStatusOnly();
        if (shouldRestartNow) {
          void waitForUrnLoginCompletion();
        } else {
          if (!proxyEnabled) {
            setUrnLoginStatus('idle');
            setTestResult(null);
          }
          setTimeout(() => setSuccessMsg(null), 4000);
        }
      } else {
        const d = await readApiJson<any>(res);
        setErrorMsg('保存失败: ' + (d?.data?.error || d?.error || '未知错误'));
      }
    } catch (e: any) {
      setErrorMsg('保存代理设置异常: ' + (e?.message || '网络异常'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleRestartProxy = async () => {
    setIsRestarting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await api.providers.restartAntigravityProxy();
      const d = await readApiJson<any>(res);
      const data = d?.data || d;
      if (res.ok && data?.ok !== false) {
        await loadProxyStatusOnly();
        await waitForUrnLoginCompletion();
      } else {
        setErrorMsg('重启失败: ' + (data?.message || d?.error || '无法重启代理'));
        await loadProxyStatusOnly();
      }
    } catch (e: any) {
      setErrorMsg('重启请求异常: ' + (e?.message || '网络中断'));
    } finally {
      setIsRestarting(false);
    }
  };

  const handleRotateNode = async () => {
    setIsRotating(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await api.providers.rotateAntigravityProxyNode();
      if (res.ok) {
        const d = await readApiJson<any>(res);
        const data = d?.data || d;
        const latency = data?.health?.latencyMs;
        if (data?.success) {
          setUrnLoginStatus('logged_in');
          setUrnLoginDetail(latency > 0 ? `已换IP并连通 (${latency}ms)` : '已换IP并连通');
          setSuccessMsg(latency > 0 ? `✓ 已成功换 IP 且验证通畅！新出口延迟: ${latency}ms` : '✓ 已成功换 IP 且验证通畅！');
          setTimeout(() => setSuccessMsg(null), 4000);
        } else {
          setErrorMsg('更换节点已完成，但连续测速均未通过，建议切换出口国家后重试');
        }
        await loadProxyStatusOnly();
      } else {
        const d = await readApiJson<any>(res);
        setErrorMsg('切换节点失败: ' + (d?.data?.error || d?.error || '未能获得通畅节点'));
      }
    } catch (e: any) {
      setErrorMsg('换节点异常: ' + (e?.message || '网络异常'));
    } finally {
      setIsRotating(false);
    }
  };

  const handleTestConnection = async () => {
    setIsTesting(true);
    setTestResult(null);
    const activeMode = (proxyStatus ? proxyStatus.enabled : proxyEnabled) ? 'yes' : 'no';
    try {
      const res = await api.providers.testAntigravityProxy(activeMode);
      if (res.ok) {
        const d = await readApiJson<any>(res);
        const result: TestResult = d?.data || d;
        setTestResult(result);
        if (activeMode === 'yes') {
          if (result?.success) {
            setUrnLoginStatus('logged_in');
            setUrnLoginDetail(result.latencyMs > 0 ? `URnetwork 已登录并就绪 (${result.latencyMs}ms)` : '已连通');
          } else {
            setUrnLoginStatus('failed');
            setUrnLoginDetail(result?.message || '代理连通性测试未通过');
          }
        }
        await loadProxyStatusOnly();
      }
    } catch (e: any) {
      setTestResult({
        success: false,
        latencyMs: 0,
        mode: activeMode,
        message: '连通性测试请求失败: ' + (e?.message || '网络中断'),
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSleepProxy = async () => {
    setIsSleepingProxy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await api.providers.sleepAntigravityProxy();
      const d = await readApiJson<any>(res);
      const data = d?.data || d;
      if (res.ok && data?.ok !== false) {
        setSuccessMsg('✓ ' + (data?.message || '代理已进入空闲休眠（已断开住宅链路，0流量消耗）'));
        setTimeout(() => setSuccessMsg(null), 4000);
      } else {
        setErrorMsg('休眠失败: ' + (data?.message || d?.error || '无法执行休眠'));
      }
      await loadProxyStatusOnly();
    } catch (e: any) {
      setErrorMsg('休眠异常: ' + (e?.message || '网络中断'));
    } finally {
      setIsSleepingProxy(false);
    }
  };

  const handleWakeProxy = async () => {
    setIsSleepingProxy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await api.providers.wakeAntigravityProxy();
      const d = await readApiJson<any>(res);
      const data = d?.data || d;
      if (res.ok && data?.ok !== false) {
        setSuccessMsg('✓ ' + (data?.message || '代理已按需唤醒就绪！'));
        setTimeout(() => setSuccessMsg(null), 4000);
      } else {
        setErrorMsg('唤醒失败: ' + (data?.message || d?.error || '无法唤醒代理'));
      }
      await loadProxyStatusOnly();
    } catch (e: any) {
      setErrorMsg('唤醒异常: ' + (e?.message || '网络中断'));
    } finally {
      setIsSleepingProxy(false);
    }
  };

  const runtimeEnabled = proxyStatus ? proxyStatus.enabled : proxyEnabled;
  const socksListening = Boolean(proxyStatus?.socksListening);
  const effectiveIdleState = proxyStatus?.idleState ?? (socksListening ? 'idle' : 'sleeping');
  const probeState = proxyStatus?.health?.probeState;
  const formTargetCountry = (isCustomCountry ? customCountry.trim() : country) || 'United States';
  const configuredCountry = proxyStatus?.country || formTargetCountry;
  const activeCountryName = socksListening ? (proxyStatus?.activeCountry || configuredCountry) : configuredCountry;
  const hasUnsavedCountryDraft = formTargetCountry.toLowerCase() !== configuredCountry.toLowerCase();
  const formatCountryLabel = (name: string) => {
    const loc = locations.find(
      (l) => l.name.toLowerCase() === name.toLowerCase() || l.code.toLowerCase() === name.toLowerCase(),
    );
    return loc ? `${loc.flag} ${loc.zh} (${loc.name})` : name;
  };

  return (
    <div className="space-y-4 text-xs max-w-2xl mx-auto pt-2 pb-8 px-1 sm:px-2">
      {/* Navigation Header between Accounts and Proxy */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2 border-b border-border/60">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-500/10 text-blue-600 dark:bg-blue-500/20 shadow-xs">
            <Globe className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-foreground leading-tight">Google Antigravity 系统设置</h3>
            <p className="text-[11px] text-muted-foreground">管理 Google 账号凭据与 BringYour SOCKS5 代理网络</p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 self-start sm:self-auto">
          {onNavigateToAccounts && (
            <Button
              variant="outline"
              size="sm"
              onClick={onNavigateToAccounts}
              className="h-7 px-2.5 text-xs gap-1 rounded-lg border-border/70 hover:bg-muted"
            >
              <Users className="h-3 w-3 text-muted-foreground" />
              <span>账号列表</span>
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadAllSettings()}
            disabled={isLoading}
            className="h-7 px-2.5 text-xs gap-1 rounded-lg border-border/70 hover:bg-muted"
          >
            <RefreshCw className={`h-3 w-3 ${isLoading ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </Button>
        </div>
      </div>

      {/* Alert Notifications */}
      {successMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span className="flex-1 font-medium">{successMsg}</span>
        </div>
      )}
      {errorMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span className="flex-1 font-medium">{errorMsg}</span>
        </div>
      )}

      {/* 1. Network Mode Quick Status Card */}
      <div className="rounded-2xl border border-border/70 bg-card/60 p-3.5 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-500/10 text-blue-600 dark:bg-blue-500/20 shadow-xs shrink-0">
              {runtimeEnabled ? <Globe className="h-4 w-4" /> : <Zap className="h-4 w-4 text-amber-500" />}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-foreground whitespace-nowrap">网络连接模式</span>
                <span className={`inline-flex items-center px-1.5 py-0.2 text-[9.5px] rounded-md font-medium ${
                  runtimeEnabled
                    ? "bg-blue-500/10 text-blue-600 dark:text-blue-300 border border-blue-500/30"
                    : "bg-amber-500/10 text-amber-600 dark:text-amber-300 border border-amber-500/30"
                }`}>
                  {runtimeEnabled ? "SOCKS5 代理模式" : "直连模式 (Direct)"}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground mt-0.5 leading-normal">
                {runtimeEnabled
                  ? "通过本地 SOCKS5 代理 (127.0.0.1:19999) 访问 Google 云端"
                  : "纯直连 Google 官方 API 接口，极速无中转"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
            <div className="flex items-center rounded-lg border border-border bg-background/80 p-0.5 shadow-xs">
              <button
                type="button"
                disabled={isSaving}
                onClick={() => void handleSwitchProxyMode(false)}
                className={`px-2.5 py-1 text-[11px] rounded-md font-medium transition-all ${
                  !runtimeEnabled
                    ? "bg-amber-500 text-white shadow-xs font-semibold"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                ⚡ 直连
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => void handleSwitchProxyMode(true)}
                className={`px-2.5 py-1 text-[11px] rounded-md font-medium transition-all ${
                  runtimeEnabled
                    ? "bg-blue-600 text-white shadow-xs font-semibold"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                🌐 代理
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 2. SOCKS5 Proxy Master Switch & Status Card */}
      <div className="rounded-2xl border border-border/70 bg-card/60 p-4 shadow-xs space-y-4">
        {/* Toggle Switch */}
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-foreground whitespace-nowrap">URnetwork SOCKS5 代理</span>
              <span className={`inline-flex items-center px-1.5 py-0.2 text-[9.5px] rounded-md font-medium ${
                runtimeEnabled
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                  : 'bg-muted text-muted-foreground border border-border/50'
              }`}>
                {runtimeEnabled ? '已开启' : '已关闭'}
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground mt-0.5 leading-normal">
              通过 BringYour 全球边缘中继节点加速并保护 Google 云端通信
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className={`text-xs font-medium whitespace-nowrap ${runtimeEnabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground'}`}>
              {runtimeEnabled ? '开启代理' : '直连模式'}
            </span>
            <button
              type="button"
              role="switch"
              aria-label="切换 URnetwork SOCKS5 代理"
              aria-checked={runtimeEnabled}
              disabled={isSaving}
              onClick={() => void handleSwitchProxyMode(!runtimeEnabled)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-primary/40 ${
                runtimeEnabled ? 'bg-emerald-500' : 'bg-muted'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${
                  runtimeEnabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        </div>

        {/* Status Indicator Banner (严格只反映服务端真实运行态) */}
        <div className="rounded-xl border border-border/60 bg-muted/25 p-3 text-xs leading-relaxed space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className={`inline-block h-2 w-2 rounded-full ${
                  !runtimeEnabled
                    ? 'bg-amber-500'
                    : socksListening
                    ? 'bg-emerald-500 animate-pulse'
                    : 'bg-muted-foreground'
                }`}
              />
              <span className="font-semibold text-foreground">
                {!runtimeEnabled
                  ? '⚡ 直连模式 (Direct Mode)'
                  : effectiveIdleState === 'sleeping'
                  ? '🌿 SOCKS5 代理（热休眠待命中 · 0额度）'
                  : socksListening
                  ? '🌐 SOCKS5 代理运行中'
                  : '🌿 SOCKS5 代理已启用（空闲休眠）'}
              </span>
            </div>
            <Badge variant="outline" className="text-[10px] px-1.5 py-0 font-mono">
              端口 19999
            </Badge>
          </div>

          <div className="text-[11.5px] text-muted-foreground flex items-center gap-2 flex-wrap">
            <span>
              状态:{' '}
              {!runtimeEnabled ? (
                socksListening ? (
                  <span className="font-medium text-amber-600 dark:text-amber-400">正在断开 127.0.0.1:19999 回收节点...</span>
                ) : (
                  <span className="font-medium text-muted-foreground">已停用监听（直连运行中）</span>
                )
              ) : socksListening && effectiveIdleState === 'sleeping' ? (
                <span className="font-medium text-emerald-600 dark:text-emerald-400">🌿 热待命中 (0合约/0流量，127.0.0.1:19999 就绪)</span>
              ) : socksListening ? (
                <span className="font-medium text-emerald-600 dark:text-emerald-400">✓ 正常监听中 (127.0.0.1:19999)</span>
              ) : (
                <span className="font-medium text-emerald-600 dark:text-emerald-400">休眠待命中（发起对话时自动按需唤醒）</span>
              )}
            </span>
            <span>·</span>
            <span>
              {socksListening && effectiveIdleState !== 'sleeping' ? '当前出口: ' : '目标出口: '}
              <b className="text-foreground font-mono">{formatCountryLabel(activeCountryName)}</b>
              {socksListening && effectiveIdleState !== 'sleeping' && activeCountryName.toLowerCase() !== configuredCountry.toLowerCase() && (
                <span className="ml-1 text-[10.5px] text-amber-600 dark:text-amber-400 font-normal">
                  （已配置为 {formatCountryLabel(configuredCountry)}，重启后生效）
                </span>
              )}
              {hasUnsavedCountryDraft && (
                <span className="ml-1 text-[10.5px] text-amber-600 dark:text-amber-400 font-normal">
                  （表单待保存: {formatCountryLabel(formTargetCountry)}）
                </span>
              )}
              {runtimeEnabled && !socksListening && !hasUnsavedCountryDraft && (
                <span className="ml-1 text-[10.5px] text-muted-foreground font-normal">
                  （已配置生效，发起对话时自动连通）
                </span>
              )}
            </span>
            {socksListening && proxyStatus?.activeProviderCount != null && (
              <>
                <span>·</span>
                <span>活跃节点池: <b className="text-foreground font-mono">{proxyStatus.activeProviderCount.toLocaleString()}</b> 个</span>
              </>
            )}
          </div>

          {runtimeEnabled && (
            <>
              <div className="pt-2 border-t border-border/40 flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] font-semibold text-foreground">🌿 智能休眠 (Scale-to-Zero):</span>
                  {(!socksListening || effectiveIdleState === 'sleeping') ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      空闲休眠中（0流量/0心跳消耗，发起对话时自动唤醒）
                    </span>
                  ) : effectiveIdleState === 'active' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-500/15 text-blue-600 dark:text-blue-400 border border-blue-500/30">
                      <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-pulse" />
                      活跃工作中（活跃会话 {proxyStatus?.activeTurns ?? 1}，结束后自动倒计时休眠）
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                      {(proxyStatus?.idleSecondsRemaining ?? 0) > 0
                        ? `空闲倒计时中（将在 ${proxyStatus?.idleSecondsRemaining} 秒后休眠断开）`
                        : '空闲待命中（无活跃会话，可随时休眠省流）'}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {(!socksListening || effectiveIdleState === 'sleeping') ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleWakeProxy()}
                      disabled={isSleepingProxy}
                      className="h-6 px-2 text-[10.5px] rounded-lg border-emerald-500/40 text-emerald-600 hover:bg-emerald-500/10"
                      title="立即唤醒 SOCKS5 代理"
                    >
                      {isSleepingProxy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />}
                      <span>立即唤醒</span>
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleSleepProxy()}
                      disabled={isSleepingProxy}
                      className="h-6 px-2 text-[10.5px] rounded-lg border-border/70 text-muted-foreground hover:text-foreground hover:bg-muted"
                      title="立即进入空闲休眠断开连接"
                    >
                      {isSleepingProxy ? <Loader2 className="h-3 w-3 animate-spin" /> : <span>立即休眠省流</span>}
                    </Button>
                  )}
                </div>
              </div>

              {/* 链路健康与节点状态 (已取消10s后台轮询Ping，保持省流与按需静默) */}
              <div className="pt-2 border-t border-border/40 flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] font-semibold text-foreground">🛡️ 链路健康与节点状态:</span>
                  {proxyStatus?.health?.isRotating || isRotating ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-spin" />
                      更换节点并验证中...
                    </span>
                  ) : (!socksListening || effectiveIdleState === 'sleeping' || probeState === 'sleeping') ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-muted text-muted-foreground border border-border/40">
                      休眠挂起（0流量消耗）
                    </span>
                  ) : proxyStatus?.health?.healthy && (probeState === 'verified' || (proxyStatus.health.lastCheckTime ?? 0) > 0) ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      {proxyStatus.health.latencyMs > 0 ? `链路通畅 (${proxyStatus.health.latencyMs}ms)` : '链路实测通畅'}
                      {proxyStatus.health.rotateCount > 0 && ` · 已换IP ${proxyStatus.health.rotateCount} 次`}
                    </span>
                  ) : (probeState === 'failed' || (!proxyStatus?.health?.healthy && (proxyStatus?.health?.lastCheckTime ?? 0) > 0)) ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30">
                      <span className="h-1.5 w-1.5 rounded-full bg-rose-500 animate-pulse" />
                      {proxyStatus?.health?.message || '节点连通异常，建议换 IP'}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/30">
                      <span className="h-1.5 w-1.5 rounded-full bg-blue-500" />
                      已监听待验证（按需静默省流，可点下方测速）
                    </span>
                  )}
                </div>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleRotateNode}
                  disabled={isRotating}
                  className="h-6 px-2 text-[10.5px] rounded-lg border-border/70 text-foreground hover:bg-muted"
                  title="立即轮换并验证新住宅节点"
                >
                  <RotateCw className={`h-3 w-3 ${isRotating ? 'animate-spin' : ''}`} />
                  <span>{isRotating ? '换IP验证中...' : '换IP并验证'}</span>
                </Button>
              </div>
            </>
          )}
        </div>

        {/* BringYour Live Balance & Settlement Card */}
        <AntigravityUrnBalanceCard refreshKey={balanceRefreshKey} />

        {/* Proxy Form Settings */}
        <div className={`space-y-3.5 pt-1 transition-opacity ${proxyEnabled ? 'opacity-100' : 'opacity-60'}`}>
          {/* URnetwork Login Status Bar */}
          <div className="flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/30 px-3 py-2 text-[11px]">
            <span className="font-medium text-muted-foreground">URnetwork 登录状态</span>
            {urnLoginStatus === 'logging_in' ? (
              <span className="inline-flex items-center gap-1.5 font-semibold text-blue-600 dark:text-blue-400">
                <RefreshCw className="h-3 w-3 animate-spin" />
                {urnLoginDetail || '正在登录中...'}
              </span>
            ) : !runtimeEnabled ? (
              <span className="text-muted-foreground">○ 当前为直连模式（已停用代理）</span>
            ) : urnLoginStatus === 'failed' || testResult?.success === false || (probeState === 'failed' && (proxyStatus?.health?.lastCheckTime ?? 0) > 0) ? (
              <span className="inline-flex items-center gap-1 font-semibold text-rose-600 dark:text-rose-400">
                ✕ {urnLoginDetail || testResult?.message || proxyStatus?.health?.message || '登录/建连失败，请检查账号密码'}
              </span>
            ) : (urnLoginStatus === 'logged_in' || testResult?.success || (proxyStatus?.health?.healthy && probeState === 'verified')) ? (
              <span className="inline-flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400">
                ✓ {urnLoginDetail || (proxyStatus?.health?.latencyMs ? `已登录并连通 (${proxyStatus.health.latencyMs}ms)` : '已登录并连通')}
              </span>
            ) : userAuth && hasPassword ? (
              <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                ● 已保存凭证（{socksListening ? '端口已监听，点击测速验证登录' : '休眠待唤醒登录'}）
              </span>
            ) : (
              <span className="text-muted-foreground">○ 未配置账号密码</span>
            )}
          </div>

          {/* URN_USER_AUTH */}
          <div>
            <label className="block font-medium text-foreground text-xs mb-1">
              代理账号 (URN_USER_AUTH)
            </label>
            <input
              type="text"
              value={userAuth}
              onChange={(e) => setUserAuth(e.target.value)}
              placeholder="如 123456@qq.com"
              className="h-9 w-full rounded-xl border border-border/70 bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground/50 transition-colors focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/40"
            />
          </div>

          {/* URN_PASSWORD */}
          <div>
            <label className="block font-medium text-foreground text-xs mb-1">
              代理密码 <span className="text-muted-foreground font-normal">(留空表示不修改)</span>
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={hasPassword ? '已配置，留空保持不变' : '留空保持不变'}
              className="h-9 w-full rounded-xl border border-border/70 bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground/50 transition-colors focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/40"
            />
          </div>

          {/* Country Selection */}
          <div>
            <label className="block font-medium text-foreground text-xs mb-1">
              出口节点 — 国家 (COUNTRY)
            </label>
            <select
              value={isCustomCountry ? '__custom__' : country}
              onChange={(e) => handleCountryChange(e.target.value)}
              className="h-9 w-full rounded-xl border border-border/70 bg-background px-3 text-xs text-foreground transition-colors focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/40"
            >
              {locations.map((loc) => (
                <option key={loc.code} value={loc.name}>
                  {loc.flag} {loc.zh} ({loc.name}) — {loc.count.toLocaleString()} 个可用节点
                </option>
              ))}
              <option value="__custom__">🌐 自定义国家代码 (手动输入)...</option>
            </select>

            {isCustomCountry && (
              <div className="mt-2">
                <input
                  type="text"
                  value={customCountry}
                  onChange={(e) => setCustomCountry(e.target.value)}
                  placeholder="如: Japan, Singapore 或国家二字代码 (us, jp, de)"
                  className="h-9 w-full rounded-xl border border-border/70 bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground/50 transition-colors focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/40"
                />
              </div>
            )}
          </div>

          {/* Advanced Location & Node Options */}
          <div className="rounded-xl border border-border/60 bg-muted/20 p-3 space-y-2.5">
            <button
              type="button"
              onClick={() => setShowAdvanced(!showAdvanced)}
              className="w-full flex items-center justify-between text-xs font-semibold text-foreground hover:text-primary transition-colors"
            >
              <div className="flex items-center gap-1.5">
                <MapPin className="h-3.5 w-3.5 text-primary" />
                <span>高级定位与节点配置</span>
                {(region || city || providerId) && (
                  <Badge variant="outline" className="text-[10px] px-1 py-0 h-4 border-primary/30 text-primary">
                    已自定义
                  </Badge>
                )}
              </div>
              <div className="flex items-center gap-1 text-[11px] text-muted-foreground font-normal">
                <span>{showAdvanced ? '收起' : '展开省份/城市/节点ID'}</span>
                {showAdvanced ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </div>
            </button>

            {showAdvanced && (
              <div className="space-y-3 pt-2 border-t border-border/40 animate-in fade-in duration-200">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block font-medium text-foreground text-[11px] mb-1">
                      州 / 省份 (REGION) <span className="text-muted-foreground font-normal">(可选)</span>
                    </label>
                    <input
                      type="text"
                      value={region}
                      onChange={(e) => setRegion(e.target.value)}
                      placeholder="如: California, Texas, Tokyo"
                      className="h-8 w-full rounded-xl border border-border/70 bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground/50 transition-colors focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/40"
                    />
                  </div>

                  <div>
                    <label className="block font-medium text-foreground text-[11px] mb-1">
                      城市 (CITY) <span className="text-muted-foreground font-normal">(可选)</span>
                    </label>
                    <input
                      type="text"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      placeholder="如: Los Angeles, Frankfurt"
                      className="h-8 w-full rounded-xl border border-border/70 bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground/50 transition-colors focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/40"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-medium text-foreground text-[11px] mb-1">
                    指定节点提供商 (PROVIDER_ID) <span className="text-muted-foreground font-normal">(留空由 BringYour 自动负载均衡)</span>
                  </label>
                  <input
                    type="text"
                    value={providerId}
                    onChange={(e) => setProviderId(e.target.value)}
                    placeholder="留空为自动智能优选（推荐）"
                    className="h-8 w-full rounded-xl border border-border/70 bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground/50 transition-colors focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/40"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Feature Modes */}
          <div className="rounded-xl border border-border/60 bg-muted/20 p-3 space-y-3">
            <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
              <Shield className="h-3.5 w-3.5 text-primary" />
              <span>连接特性模式</span>
            </div>

            <div className="space-y-2.5 text-[11px]">
              {/* Stable Mode */}
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-foreground">固定 IP / 稳定连接</div>
                  <div className="text-muted-foreground text-[10px]">优先分配 IP 不频繁变动的节点，防频繁换 IP</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={stable}
                  onClick={() => setStable(!stable)}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                    stable ? 'bg-primary' : 'bg-muted'
                  }`}
                >
                  <span className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${stable ? 'translate-x-4' : 'translate-x-0'}`} />
                </button>
              </div>

              {/* Privacy Mode */}
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-foreground">强匿名化</div>
                  <div className="text-muted-foreground text-[10px]">多跳混淆伪装链路，阻断真实出口 IP 关联</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={privacy}
                  onClick={() => setPrivacy(!privacy)}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                    privacy ? 'bg-primary' : 'bg-muted'
                  }`}
                >
                  <span className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${privacy ? 'translate-x-4' : 'translate-x-0'}`} />
                </button>
              </div>

              {/* Quantum Safe */}
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-foreground flex items-center gap-1">
                    <span>后量子加密</span>
                    <Badge variant="outline" className="text-[9px] px-1 py-0 h-3.5 border-blue-500/30 text-blue-500">
                      ML-KEM-1024
                    </Badge>
                  </div>
                  <div className="text-muted-foreground text-[10px]">NIST 标准 Kyber 抗量子密码算法，抵御未来量子破译</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={quantum}
                  onClick={() => setQuantum(!quantum)}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                    quantum ? 'bg-primary' : 'bg-muted'
                  }`}
                >
                  <span className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${quantum ? 'translate-x-4' : 'translate-x-0'}`} />
                </button>
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/60 flex-wrap">
            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                onClick={handleRotateNode}
                disabled={isRotating}
                className="h-8 px-2.5 text-xs gap-1 rounded-xl border-border/70 hover:bg-muted"
              >
                <RotateCw className={`h-3 w-3 ${isRotating ? 'animate-spin' : ''}`} />
                <span>自动换一个节点</span>
              </Button>

              <Button
                variant="outline"
                size="sm"
                onClick={handleRestartProxy}
                disabled={isRestarting}
                className="h-8 px-2.5 text-xs gap-1 rounded-xl border-border/70 hover:bg-muted"
              >
                <RefreshCw className={`h-3 w-3 ${isRestarting ? 'animate-spin' : ''}`} />
                <span>重启代理</span>
              </Button>
            </div>

            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                onClick={handleTestConnection}
                disabled={isTesting}
                className="h-8 px-2.5 text-xs gap-1 rounded-xl border-border/70 hover:bg-muted"
              >
                <Zap className="h-3 w-3 text-amber-500" />
                <span>{isTesting ? '测速中...' : '测速'}</span>
              </Button>

              <Button
                size="sm"
                onClick={handleSaveSettings}
                disabled={isSaving}
                className="h-8 px-4 text-xs gap-1 rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 shadow-xs"
              >
                {isSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                <span>保存配置</span>
              </Button>
            </div>
          </div>

          {/* Test Result Display */}
          {testResult && (
            <div
              className={`rounded-xl border p-3 text-xs space-y-1 ${
                testResult.success
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'border-destructive/30 bg-destructive/10 text-destructive'
              }`}
            >
              <div className="font-semibold flex items-center justify-between">
                <span>{testResult.success ? '✓ 连通性测试通过' : '✗ 连通性测试失败'}</span>
                {testResult.latencyMs > 0 && <span className="font-mono">{testResult.latencyMs}ms</span>}
              </div>
              <div className="text-[11px] opacity-90">{testResult.message}</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
