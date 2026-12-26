import { Check, Download, Loader2, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { LLMProviderLogo } from '@/shared/ui';
import type { LLMProvider, ProviderAuthStatus } from '@/shared/types';

export type AntigravityCliCheckState = {
  loading: boolean;
  installed: boolean;
  version: string | null;
  binaryPath: string | null;
  installing: boolean;
  error: string | null;
};

type AgentConnectionsStepProps = {
  cliStatus: AntigravityCliCheckState;
  authStatus: ProviderAuthStatus;
  onRefreshCliStatus: () => void;
  onInstallCli: () => void;
  onOpenProviderLogin: (provider: LLMProvider) => void;
};

/** Rendered by Onboarding as its second step: detects Antigravity CLI, offers one-click install if missing, and gates completion until installed. */
export default function AgentConnectionsStep({
  cliStatus,
  authStatus,
  onRefreshCliStatus,
  onInstallCli,
  onOpenProviderLogin,
}: AgentConnectionsStepProps) {
  const { t } = useTranslation('auth');

  const containerClassName = cliStatus.installed
    ? 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-200 dark:border-blue-800/70'
    : cliStatus.loading
      ? 'border-border bg-card'
      : 'border-amber-300/80 bg-amber-50/60 dark:border-amber-700/60 dark:bg-amber-950/20';

  const statusText = cliStatus.loading
    ? '正在检测 Antigravity CLI...'
    : cliStatus.installing
      ? '正在自动下载并安装官方 Antigravity CLI...'
      : cliStatus.installed
        ? authStatus.authenticated && authStatus.email
          ? `已安装${cliStatus.version ? ` v${cliStatus.version}` : ''} · 已登录 ${authStatus.email}`
          : `已检测到 Antigravity CLI${cliStatus.version ? ` v${cliStatus.version}` : ''}`
        : cliStatus.error || '未检测到 Antigravity CLI，请先下载安装';

  return (
    <div className="space-y-4">
      <div className="text-center">
        <h2 className="font-serif text-xl font-bold tracking-tight text-foreground">{t('onboarding.agentsStepTitle')}</h2>
        <p className="mx-auto mt-1 max-w-sm text-sm leading-relaxed text-muted-foreground">
          {t('onboarding.agentsStepDescription')}
        </p>
      </div>

      <div className={`rounded-xl border px-3.5 py-3 transition-colors ${containerClassName}`}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-blue-100 dark:bg-blue-900/40">
              <LLMProviderLogo provider="antigravity" className="h-5 w-5" />
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                Antigravity CLI
                {cliStatus.installed && !cliStatus.loading && (
                  <Check className="h-3.5 w-3.5 flex-shrink-0 text-emerald-500" />
                )}
              </div>
              <div className="truncate text-xs text-muted-foreground" title={statusText}>
                {statusText}
              </div>
            </div>
          </div>

          <div className="flex flex-shrink-0 items-center gap-2">
            {cliStatus.loading || cliStatus.installing ? (
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-muted px-3 py-1.5 text-xs font-medium text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {cliStatus.installing ? '安装中…' : '检测中…'}
              </span>
            ) : !cliStatus.installed ? (
              <button
                type="button"
                onClick={onInstallCli}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground shadow-sm transition-colors hover:brightness-110"
              >
                <Download className="h-3.5 w-3.5" />
                立即下载安装
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onRefreshCliStatus}
                  title="重新检测"
                  aria-label="重新检测 Antigravity CLI"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-border/70 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
                {!authStatus.authenticated && !authStatus.loading && (
                  <button
                    type="button"
                    onClick={() => onOpenProviderLogin('antigravity')}
                    className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-700"
                  >
                    {t('onboarding.login')}
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {cliStatus.error && !cliStatus.installed && !cliStatus.installing && (
          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-amber-300/50 pt-2 text-[11px] text-destructive dark:border-amber-700/40">
            <span className="min-w-0 flex-1 break-words">{cliStatus.error}</span>
            <button
              type="button"
              onClick={onRefreshCliStatus}
              className="shrink-0 font-medium text-primary hover:underline"
            >
              重新检测
            </button>
          </div>
        )}
      </div>

      <p className="text-center text-xs text-muted-foreground">
        {cliStatus.installed
          ? t('onboarding.agentsLaterHint')
          : '只有检测到已安装 Antigravity CLI 后，才可点击「完成设置」进入工作台。'}
      </p>
    </div>
  );
}
