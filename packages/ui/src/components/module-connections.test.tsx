import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { MgUiProvider } from '../provider';
import { ModuleConnectionsPanel } from './module-connections';
import type { ModuleConnectionsController } from '../federation/use-module-connections';
import type { ModuleDirectory } from '../federation/types';

const DIRECTORY: ModuleDirectory = {
  self: {
    id: 'webhook-hub',
    url: 'http://127.0.0.1:3001',
    adminUrl: 'http://127.0.0.1:3001',
    status: 'online',
    source: 'env',
  },
  peers: [
    {
      id: 'mail-collector',
      url: 'http://127.0.0.1:3100',
      adminUrl: 'http://127.0.0.1:3100',
      status: 'online',
      source: 'env',
    },
    {
      id: 'chat-gateway',
      url: 'https://gateway.example.com',
      adminUrl: 'https://gateway.example.com',
      status: 'offline',
      source: 'pair',
      pairedAt: '2026-12-12T08:00:00.000Z',
      latencyMs: 120,
    },
  ],
  updatedAt: '2026-12-14T08:00:00.000Z',
};

function createController(
  overrides: Partial<ModuleConnectionsController> = {},
): ModuleConnectionsController {
  return {
    directory: DIRECTORY,
    modules: [],
    loading: false,
    error: null,
    actionError: null,
    notice: null,
    busy: null,
    invite: {
      code: 'INV-ABC',
      expiresAt: '2026-12-14T12:15:00.000Z',
      url: 'http://127.0.0.1:3100',
      adminUrl: 'http://localhost:3100',
    },
    refresh: () => Promise.resolve(),
    refreshQuick: () => Promise.resolve(),
    createInvite: () => Promise.resolve(null),
    connect: () => Promise.resolve(true),
    revoke: () => Promise.resolve(true),
    restoreLocalDefaults: () => Promise.resolve(true),
    signOutAll: () => Promise.resolve(),
    ...overrides,
  };
}

function renderPanel(controller: ModuleConnectionsController): string {
  return renderToStaticMarkup(
    <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
      <ModuleConnectionsPanel
        currentId="webhook-hub"
        controller={controller}
        onRequestRevoke={() => {}}
        onRequestRestoreLocal={() => {}}
        onRequestSignOut={() => {}}
      />
    </MgUiProvider>,
  );
}

describe('module connection management', () => {
  test('lists trusted modules with current, reachability and local/remote markers', () => {
    const html = renderPanel(createController());

    expect(html).toContain('http://127.0.0.1:3100');
    expect(html).toContain('https://gateway.example.com');
    expect(html).toContain('当前模块');
    expect(html).toContain('本机');
    expect(html).toContain('远程');
    expect(html).toContain('在线');
    expect(html).toContain('离线');
    expect(html).toContain('120 ms');
    expect(html).toContain('INV-ABC');
    expect(html).toContain('退出所有模块');
  });

  test('paired and local peers expose removal while offline peers cannot be opened', () => {
    const html = renderPanel(createController());
    expect(html.match(/解除信任/g)).toHaveLength(1);
    expect(html.match(/移除本机模块/g)).toHaveLength(1);
    expect(html.match(/>打开</g)).toHaveLength(2);
    expect(html.match(/disabled=""/g)).toHaveLength(1);
  });

  test('labels modules reached through a shared hub and never offers revocation for them', () => {
    const html = renderPanel(
      createController({
        directory: {
          self: DIRECTORY.self,
          peers: [
            {
              id: 'mail-collector',
              url: 'http://127.0.0.1:3100',
              adminUrl: 'http://127.0.0.1:3100',
              status: 'online',
              source: 'env',
            },
          ],
          mediated: [
            {
              id: 'chat-gateway',
              url: 'http://127.0.0.1:3200',
              adminUrl: 'http://127.0.0.1:3200',
              via: 'mail-collector',
            },
          ],
        },
      }),
    );

    expect(html).toContain('经由 Mail Collector');
    expect(html.match(/解除信任/g)).toBeNull();
    expect(html.match(/移除本机模块/g)).toHaveLength(1);
    expect(html.match(/>打开</g)).toHaveLength(2);
  });

  test('shows the browser admin URL instead of the backend service URL', () => {
    const html = renderPanel(
      createController({
        directory: {
          self: DIRECTORY.self,
          peers: [
            {
              id: 'mail-collector',
              url: 'http://backend.internal:3100',
              adminUrl: 'https://mail.example.com',
              status: 'online',
              source: 'env',
            },
          ],
        },
      }),
    );

    expect(html).toContain('https://mail.example.com');
    expect(html).not.toContain('backend.internal');
  });

  test('offers restore local defaults only when the directory reports they are available', () => {
    expect(renderPanel(createController())).not.toContain('恢复本机默认模块');

    const html = renderPanel(
      createController({
        directory: { ...DIRECTORY, localDefaultsAvailable: true },
      }),
    );
    expect(html).toContain('恢复本机默认模块');
    expect(html).toContain('重新启用本地自动发现');
  });

  test('removes an offline local module without offering to open it', () => {
    const html = renderPanel(
      createController({
        directory: {
          self: DIRECTORY.self,
          peers: [
            {
              id: 'mail-collector',
              url: 'http://127.0.0.1:3100',
              adminUrl: 'http://127.0.0.1:3100',
              status: 'offline',
              source: 'env',
            },
          ],
        },
      }),
    );

    expect(html).toContain('移除本机模块');
    expect(html).toContain('模块离线，暂时无法打开');
    expect(html.match(/disabled=""/g)).toHaveLength(1);
  });

  test('explains how to connect when only this module is known', () => {
    const html = renderPanel(
      createController({
        directory: { self: DIRECTORY.self, peers: [] },
        invite: null,
      }),
    );
    expect(html).toContain('尚未连接其他模块');
    expect(html).toContain('创建邀请码');
  });

  test('allows retry after a directory or pairing failure', () => {
    const html = renderPanel(
      createController({
        directory: null,
        error: '无法加载模块连接',
        actionError: '一次性邀请码已失效',
      }),
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain('无法加载模块连接');
    expect(html).toContain('一次性邀请码已失效');
    expect(html).toContain('刷新状态');
    expect(html).toContain('创建邀请码');
  });

  test('renders localized English copy for remote management', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="dark">
        <ModuleConnectionsPanel
          currentId="webhook-hub"
          controller={createController()}
          onRequestRevoke={() => {}}
          onRequestRestoreLocal={() => {}}
          onRequestSignOut={() => {}}
        />
      </MgUiProvider>,
    );

    expect(html).toContain('Current module');
    expect(html).toContain('This device');
    expect(html).toContain('Remote');
    expect(html).toContain('Online');
    expect(html).toContain('Offline');
    expect(html).toContain('Sign out all modules');
    expect(html).toContain('Revoke trust');
    expect(html).toContain('Remove local module');
  });
});
