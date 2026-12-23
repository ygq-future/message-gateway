import type { HubNetworkState, NetworkInterfaceAddress } from '@mg/shared/contracts';
import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { IngressQr } from '../src/features/network/IngressQr';
import {
  draftFromState,
  previewIngressBaseUrl,
  previewIngressUrls,
} from '../src/features/network/model';
import {
  fallbackIngressBaseUrl,
  hookUrlFor,
  publicHookUrl,
  setIngressBaseUrl,
} from '../src/shared/presentation';

const INTERFACES: NetworkInterfaceAddress[] = [
  { name: 'Ethernet', address: '192.168.1.108' },
  { name: 'Wi-Fi', address: '10.0.0.24' },
];

const MESH: NetworkInterfaceAddress = {
  name: 'sheepyu-msi',
  address: '10.1.1.2',
};

function state(): HubNetworkState {
  return {
    ok: true,
    mode: 'loopback',
    port: 3000,
    interfaceName: null,
    address: null,
    customBindHost: null,
    externalBaseUrl: null,
    interfaces: INTERFACES,
    selectedInterface: null,
    bindHost: '127.0.0.1',
    publicBaseUrl: 'http://127.0.0.1:3000',
    adminPort: 3001,
    stale: false,
    staleReason: null,
    restartRequired: false,
  };
}

describe('ingress URL presentation', () => {
  it('joins hook keys against the advertised base and falls back to the console host', () => {
    setIngressBaseUrl('https://hub.example.com/ingress/');
    expect(publicHookUrl('android-sms')).toBe('https://hub.example.com/ingress/hooks/android-sms');
    expect(hookUrlFor('http://192.168.1.108:3000', 'a b')).toBe(
      'http://192.168.1.108:3000/hooks/a%20b',
    );

    setIngressBaseUrl(null);
    expect(publicHookUrl('demo')).toBe(`${fallbackIngressBaseUrl()}/hooks/demo`);
  });

  it('previews loopback, NIC and all-IPv4 URLs from the live interface list', () => {
    const base = state();
    const loopback = previewIngressBaseUrl(base, {
      mode: 'loopback',
      port: '3000',
      interfaceValue: '',
      customBindHost: '',
      externalBaseUrl: '',
    });
    expect(loopback).toBe('http://127.0.0.1:3000');

    const lan = previewIngressBaseUrl(base, {
      mode: 'lan',
      port: '4000',
      interfaceValue: `Wi-Fi\u000010.0.0.24`,
      customBindHost: '',
      externalBaseUrl: '',
    });
    expect(lan).toBe('http://10.0.0.24:4000');

    const all = previewIngressBaseUrl(base, {
      mode: 'all',
      port: '3000',
      interfaceValue: '',
      customBindHost: '',
      externalBaseUrl: '',
    });
    expect(all).toBe('http://192.168.1.108:3000');

    const external = previewIngressBaseUrl(base, {
      mode: 'all',
      port: '3000',
      interfaceValue: '',
      customBindHost: '',
      externalBaseUrl: 'https://hooks.example.com/',
    });
    expect(external).toBe('https://hooks.example.com');
  });

  it('previews a custom wildcard bind and exposes every active NIC in all mode', () => {
    const base = state();
    const custom = previewIngressBaseUrl(base, {
      mode: 'custom',
      port: '3000',
      interfaceValue: '',
      customBindHost: '0.0.0.0',
      externalBaseUrl: '',
    });
    expect(custom).toBe('http://192.168.1.108:3000');

    const customHost = previewIngressBaseUrl(base, {
      mode: 'custom',
      port: '3000',
      interfaceValue: '',
      customBindHost: 'hooks.internal.example',
      externalBaseUrl: '',
    });
    expect(customHost).toBe('http://hooks.internal.example:3000');

    const allUrls = previewIngressUrls(base, {
      mode: 'all',
      port: '3000',
      interfaceValue: '',
      customBindHost: '',
      externalBaseUrl: '',
    });
    expect(allUrls).toEqual([
      { label: 'Ethernet · 192.168.1.108', baseUrl: 'http://192.168.1.108:3000' },
      { label: 'Wi-Fi · 10.0.0.24', baseUrl: 'http://10.0.0.24:3000' },
    ]);
  });

  it('previews the advertised URL for a point-to-point NIC selection', () => {
    const base = { ...state(), interfaces: [...INTERFACES, MESH] };
    const preview = previewIngressBaseUrl(base, {
      mode: 'lan',
      port: '3000',
      interfaceValue: `sheepyu-msi\u000010.1.1.2`,
      customBindHost: '',
      externalBaseUrl: '',
    });
    expect(preview).toBe('http://10.1.1.2:3000');
  });

  it('requires a fresh explicit NIC choice when the saved adapter disappeared', () => {
    const available = draftFromState({
      ...state(),
      mode: 'lan',
      interfaceName: 'Ethernet',
      address: '192.168.1.108',
      selectedInterface: INTERFACES[0] ?? null,
    });
    expect(available.interfaceValue).toBe(`Ethernet\u0000192.168.1.108`);

    const stale = draftFromState({
      ...state(),
      mode: 'lan',
      interfaceName: 'Ethernet',
      address: '192.168.1.99',
      stale: true,
      staleReason: 'address_changed',
    });
    expect(stale.interfaceValue).toBe('');
  });

  it('renders an offline QR SVG with an accessible label', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="light">
        <IngressQr value="http://192.168.1.108:3000/hooks/android-sms" />
      </MgUiProvider>,
    );
    expect(html).toContain('<svg');
    expect(html).toContain('role="img"');
    expect(html).toContain('QR code for http://192.168.1.108:3000/hooks/android-sms');
    expect(html).toContain('<path');
  });
});
