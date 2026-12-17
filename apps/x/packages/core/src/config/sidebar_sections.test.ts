import { describe, it, expect, beforeEach, vi } from 'vitest';

let mockSettings: Record<string, unknown> = {};

vi.mock('./app_settings.js', () => ({
  loadAppSettings: vi.fn(() => mockSettings),
  saveAppSettings: vi.fn((patch: Record<string, unknown>) => {
    mockSettings = { ...mockSettings, ...patch };
  }),
}));

import { isEmailSectionEnabled, loadSidebarSections, setSidebarSection } from './sidebar_sections.js';

describe('sidebar sections', () => {
  beforeEach(() => { mockSettings = {}; });

  it('starts with every optional section off', () => {
    expect(loadSidebarSections()).toEqual({ todo: false, projects: false, agents: false, apps: false, email: false });
    expect(isEmailSectionEnabled()).toBe(false);
  });

  it('persists one section without touching the others or other settings', () => {
    mockSettings = { telemetryOptOut: true };
    expect(setSidebarSection('email', true)).toMatchObject({ email: true, todo: false });
    expect(isEmailSectionEnabled()).toBe(true);
    setSidebarSection('apps', true);
    expect(loadSidebarSections()).toEqual({ todo: false, projects: false, agents: false, apps: true, email: true });
    expect(mockSettings.telemetryOptOut).toBe(true);
  });

  it('treats a hand-edited, malformed value as off', () => {
    mockSettings = { sidebarSections: { email: 'yes', todo: true, bogus: true } };
    expect(loadSidebarSections()).toEqual({ todo: true, projects: false, agents: false, apps: false, email: false });
  });
});
