import assert from 'node:assert/strict';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, test, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({
  mockApi: {
    providers: {
      getAntigravityProxySettings: vi.fn(),
      getAntigravityProxyStatus: vi.fn(),
      getAntigravityProxyLocations: vi.fn(),
      saveAntigravityProxySettings: vi.fn(),
      restartAntigravityProxy: vi.fn(),
      rotateAntigravityProxyNode: vi.fn(),
      testAntigravityProxy: vi.fn(),
      sleepAntigravityProxy: vi.fn(),
      wakeAntigravityProxy: vi.fn(),
      getAntigravityUrnBalance: vi.fn(),
    },
  },
}));

vi.mock('@/shared/api', () => ({
  api: mockApi,
  readApiJson: async (res: Response) => res.json(),
}));

import AntigravityProxySection from '@/modules/settings/tabs/agents-settings/sections/content/AntigravityProxySection';

function jsonResponse(payload: unknown, ok = true, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('AntigravityProxySection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.providers.getAntigravityProxyLocations.mockResolvedValue(
      jsonResponse({
        ok: true,
        data: {
          locations: [
            { name: 'United States', code: 'us', zh: '美国', flag: '🇺🇸', count: 36948, stable: true, privacy: false },
            { name: 'United Kingdom', code: 'gb', zh: '英国', flag: '🇬🇧', count: 2410, stable: true, privacy: true },
          ],
        },
      }),
    );
    mockApi.providers.getAntigravityUrnBalance.mockResolvedValue(
      jsonResponse({ ok: false, error: 'skip' }),
    );
  });

  afterEach(() => {
    cleanup();
  });

  test('renders probing status instead of fake green/red state when listening without prior probe and preserves custom country', async () => {
    mockApi.providers.getAntigravityProxySettings.mockResolvedValue(
      jsonResponse({
        data: {
          proxy: {
            enabled: true,
            mode: 'yes',
            userAuth: 'user@example.com',
            hasPassword: true,
            country: 'Switzerland',
            region: '',
            city: '',
            providerId: '',
            stable: false,
            privacy: true,
            quantum: true,
          },
        },
      }),
    );
    mockApi.providers.getAntigravityProxyStatus.mockResolvedValue(
      jsonResponse({
        data: {
          enabled: true,
          mode: 'yes',
          socksPort: 19999,
          socksListening: true,
          country: 'Switzerland',
          activeCountry: 'Switzerland',
          activeProviderCount: 120,
          idleState: 'idle',
          idleSecondsRemaining: 42,
          activeTurns: 0,
          health: {
            lastCheckTime: 0,
            healthy: false,
            latencyMs: 0,
            message: '节点初始化握手中（按需静默）',
            rotateCount: 0,
            lastRotatedTime: 0,
            probeState: 'probing',
          },
        },
      }),
    );

    render(<AntigravityProxySection />);

    await screen.findByText(/已监听待验证/);
    assert.ok(screen.getByText(/空闲倒计时中（将在 42 秒后休眠断开）/) !== null);
    assert.equal((screen.getByDisplayValue('Switzerland') as HTMLInputElement).value, 'Switzerland');
  });

  test('does not fabricate 450ms latency when rotate returns 0 latency and shows error on failed rotate', async () => {
    mockApi.providers.getAntigravityProxySettings.mockResolvedValue(
      jsonResponse({
        data: {
          proxy: {
            enabled: true,
            mode: 'yes',
            userAuth: 'user@example.com',
            hasPassword: true,
            country: 'United Kingdom',
          },
        },
      }),
    );
    mockApi.providers.getAntigravityProxyStatus.mockResolvedValue(
      jsonResponse({
        data: {
          enabled: true,
          mode: 'yes',
          socksPort: 19999,
          socksListening: true,
          country: 'United Kingdom',
          activeCountry: 'United Kingdom',
          activeProviderCount: 575,
          idleState: 'idle',
          idleSecondsRemaining: 30,
          health: {
            lastCheckTime: Date.now(),
            healthy: true,
            latencyMs: 320,
            message: '连接畅通',
            rotateCount: 1,
            lastRotatedTime: Date.now(),
            probeState: 'verified',
          },
        },
      }),
    );
    mockApi.providers.rotateAntigravityProxyNode.mockResolvedValue(
      jsonResponse({
        data: {
          ok: true,
          success: true,
          health: { latencyMs: 0, healthy: true },
        },
      }),
    );

    render(<AntigravityProxySection />);
    await screen.findByText(/链路通畅 \(320ms\)/);

    fireEvent.click(screen.getByText('换IP并验证'));
    await screen.findByText(/✓ 已成功换 IP 且验证通畅！/);
    assert.equal(screen.queryByText(/450ms/), null);

    mockApi.providers.rotateAntigravityProxyNode.mockResolvedValueOnce(
      jsonResponse({
        data: {
          ok: false,
          success: false,
          health: { latencyMs: 0, healthy: false },
        },
      }),
    );
    fireEvent.click(screen.getByText('换IP并验证'));
    await screen.findByText(/更换节点已完成，但连续测速均未通过/);
  });

  test('persists toggle immediately when clicking master switch', async () => {
    mockApi.providers.getAntigravityProxySettings.mockResolvedValue(
      jsonResponse({
        data: {
          proxy: {
            enabled: true,
            mode: 'yes',
            userAuth: 'user@example.com',
            hasPassword: true,
            country: 'United States',
          },
        },
      }),
    );
    mockApi.providers.getAntigravityProxyStatus.mockResolvedValue(
      jsonResponse({
        data: {
          enabled: true,
          mode: 'yes',
          socksPort: 19999,
          socksListening: false,
          country: 'United States',
          activeCountry: 'United States',
          activeProviderCount: null,
          idleState: 'sleeping',
          idleSecondsRemaining: 0,
        },
      }),
    );
    mockApi.providers.saveAntigravityProxySettings.mockResolvedValue(
      jsonResponse({ data: { ok: true } }),
    );

    render(<AntigravityProxySection />);
    const switchBtn = await screen.findByRole('switch', { name: '切换 URnetwork SOCKS5 代理' });

    fireEvent.click(switchBtn);
    await waitFor(() => {
      assert.equal(mockApi.providers.saveAntigravityProxySettings.mock.calls.length, 1);
    });
    assert.deepEqual(mockApi.providers.saveAntigravityProxySettings.mock.calls[0][0], {
      proxy: {
        enabled: false,
        mode: 'no',
        restartImmediately: false,
      },
    });
  });

  test('avoids unnecessary restart when saving unchanged config, but restarts and verifies when config changes', async () => {
    mockApi.providers.getAntigravityProxySettings.mockResolvedValue(
      jsonResponse({
        data: {
          proxy: {
            enabled: true,
            mode: 'yes',
            userAuth: 'user@example.com',
            hasPassword: true,
            country: 'United States',
          },
        },
      }),
    );
    mockApi.providers.getAntigravityProxyStatus.mockImplementation(() =>
      Promise.resolve(
        jsonResponse({
          data: {
            enabled: true,
            mode: 'yes',
            socksPort: 19999,
            socksListening: true,
            country: 'United States',
            activeCountry: 'United States',
            activeProviderCount: 36948,
            idleState: 'idle',
            idleSecondsRemaining: 50,
          },
        }),
      ),
    );
    mockApi.providers.saveAntigravityProxySettings.mockImplementation(() =>
      Promise.resolve(jsonResponse({ data: { ok: true, message: '配置已保存' } })),
    );
    mockApi.providers.testAntigravityProxy.mockImplementation(() =>
      Promise.resolve(
        jsonResponse({
          data: {
            success: true,
            latencyMs: 312,
            mode: 'yes',
            message: '连接畅通 (HTTP 204, 312ms)',
          },
        }),
      ),
    );

    render(<AntigravityProxySection />);
    await screen.findByText('保存配置');

    // 未做任何修改时点击保存，不应误杀重启正在运行的代理
    fireEvent.click(screen.getByText('保存配置'));
    await waitFor(() => {
      assert.equal(mockApi.providers.saveAntigravityProxySettings.mock.calls.length, 1);
    });
    assert.equal((mockApi.providers.saveAntigravityProxySettings.mock.calls[0][0] as any).proxy.restartImmediately, false);

    // 切换「固定 IP / 稳定连接」开关后保存，应触发 restartImmediately 并进入建连验证
    const stableSwitch = screen.getByRole('switch', { name: '固定 IP / 稳定连接' });
    fireEvent.click(stableSwitch);
    fireEvent.click(screen.getByText('保存配置'));

    await waitFor(
      () => {
        assert.ok(screen.getByText(/URnetwork 登录成功，代理已就绪 \(312ms\)/) !== null);
      },
      { timeout: 4000 },
    );
    assert.equal((mockApi.providers.saveAntigravityProxySettings.mock.calls[1][0] as any).proxy.restartImmediately, true);
    assert.equal((mockApi.providers.saveAntigravityProxySettings.mock.calls[1][0] as any).proxy.stable, true);
  });

  test('renders warm-standby sleeping state accurately when listening in 0-contract sleep mode', async () => {
    mockApi.providers.getAntigravityProxySettings.mockResolvedValue(
      jsonResponse({
        data: {
          proxy: {
            enabled: true,
            mode: 'yes',
            userAuth: 'user@example.com',
            hasPassword: true,
            country: 'United States',
          },
        },
      }),
    );
    mockApi.providers.getAntigravityProxyStatus.mockResolvedValue(
      jsonResponse({
        data: {
          enabled: true,
          mode: 'yes',
          socksPort: 19999,
          socksListening: true,
          country: 'United States',
          activeCountry: 'United States',
          activeProviderCount: 36948,
          idleState: 'sleeping',
          idleSecondsRemaining: 0,
          health: {
            lastCheckTime: 0,
            healthy: false,
            latencyMs: 0,
            message: '热待命中（0合约/0流量，对话秒醒）',
            rotateCount: 0,
            lastRotatedTime: 0,
            probeState: 'sleeping',
          },
        },
      }),
    );

    render(<AntigravityProxySection />);
    await screen.findByText(/热休眠待命中 · 0额度/);
    assert.ok(screen.getByText(/热待命中 \(0合约\/0流量，127\.0\.0\.1:19999 就绪\)/) !== null);
    assert.ok(screen.getByText(/目标出口:/) !== null);
    assert.ok(screen.getByText(/立即唤醒/) !== null);
  });

  test('formats multi-minute idle countdown clearly for 30-minute window', async () => {
    mockApi.providers.getAntigravityProxySettings.mockResolvedValue(
      jsonResponse({
        data: {
          proxy: {
            enabled: true,
            mode: 'yes',
            userAuth: 'user@example.com',
            hasPassword: true,
            country: 'United States',
          },
        },
      }),
    );
    mockApi.providers.getAntigravityProxyStatus.mockResolvedValue(
      jsonResponse({
        data: {
          enabled: true,
          mode: 'yes',
          socksPort: 19999,
          socksListening: true,
          country: 'United States',
          activeCountry: 'United States',
          activeProviderCount: 36948,
          idleState: 'idle',
          idleSecondsRemaining: 1745,
          health: {
            lastCheckTime: Date.now(),
            healthy: true,
            latencyMs: 280,
            message: '连接畅通',
            rotateCount: 0,
            lastRotatedTime: 0,
            probeState: 'verified',
          },
        },
      }),
    );

    render(<AntigravityProxySection />);
    await screen.findByText(/空闲倒计时中（将在 29 分 5 秒后休眠断开）/);
  });
});
