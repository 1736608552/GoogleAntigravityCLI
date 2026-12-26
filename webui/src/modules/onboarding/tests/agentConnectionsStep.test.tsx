import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import AgentConnectionsStep from '@/modules/onboarding/AgentConnectionsStep';
import type { ProviderAuthStatus } from '@/shared/types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

const loggedOutStatus: ProviderAuthStatus = {
  authenticated: false,
  email: null,
  method: null,
  loading: false,
  error: null,
};

describe('AgentConnectionsStep (Antigravity CLI only)', () => {
  it('shows only Antigravity CLI and renders the download/install button when missing', () => {
    const onInstall = vi.fn();
    render(
      <AgentConnectionsStep
        cliStatus={{
          loading: false,
          installed: false,
          version: null,
          binaryPath: null,
          installing: false,
          error: null,
        }}
        authStatus={loggedOutStatus}
        onRefreshCliStatus={vi.fn()}
        onInstallCli={onInstall}
        onOpenProviderLogin={vi.fn()}
      />,
    );

    expect(screen.getByText('Antigravity CLI')).toBeTruthy();
    expect(screen.queryByText('Cursor')).toBeNull();
    expect(screen.queryByText('OpenAI Codex')).toBeNull();
    expect(screen.queryByText('OpenCode')).toBeNull();

    const installBtn = screen.getByRole('button', { name: '立即下载安装' });
    fireEvent.click(installBtn);
    expect(onInstall).toHaveBeenCalledTimes(1);
  });

  it('shows detected version and hides the install button once Antigravity CLI is installed', () => {
    render(
      <AgentConnectionsStep
        cliStatus={{
          loading: false,
          installed: true,
          version: '1.6.4',
          binaryPath: '/bin/antigravity',
          installing: false,
          error: null,
        }}
        authStatus={loggedOutStatus}
        onRefreshCliStatus={vi.fn()}
        onInstallCli={vi.fn()}
        onOpenProviderLogin={vi.fn()}
      />,
    );

    expect(screen.getByText(/已检测到 Antigravity CLI v1\.6\.4/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '立即下载安装' })).toBeNull();
  });
});
