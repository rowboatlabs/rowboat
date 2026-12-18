import {
    normalizeSidebarSections,
    type SidebarSectionId,
    type SidebarSections,
} from '@x/shared/dist/sidebar-sections.js';
import { loadAppSettings, saveAppSettings } from './app_settings.js';

// Optional local sidebar sections, kept in config/app_settings.json.
// (2026-12-17, local-app huddle Task 1) Every section is off until the user
// turns it on, for new and existing installs alike.

export function loadSidebarSections(): SidebarSections {
    return normalizeSidebarSections(loadAppSettings().sidebarSections);
}

export function setSidebarSection(section: SidebarSectionId, enabled: boolean): SidebarSections {
    const next = { ...loadSidebarSections(), [section]: enabled };
    saveAppSettings({ sidebarSections: next });
    return next;
}

/** Email indexing (Gmail and Outlook sync) runs only while Email is on. */
export function isEmailSectionEnabled(): boolean {
    return loadSidebarSections().email;
}
