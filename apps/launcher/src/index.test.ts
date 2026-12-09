import { describe, expect, it } from 'bun:test';
import { parseLauncherArgs } from './index';

describe('launcher CLI argument parser', () => {
  it('defaults to all mode without version flag', () => {
    expect(parseLauncherArgs([])).toEqual({ mode: 'all', showVersion: false });
  });

  it('parses explicit mode and version flags', () => {
    expect(parseLauncherArgs(['--mode=hub'])).toEqual({ mode: 'hub', showVersion: false });
    expect(parseLauncherArgs(['--mode', 'gateway', '--version'])).toEqual({
      mode: 'gateway',
      showVersion: true,
    });
  });

  it('rejects unknown mode values', () => {
    expect(() => parseLauncherArgs(['--mode=invalid'])).toThrow('Invalid --mode value');
  });
});
