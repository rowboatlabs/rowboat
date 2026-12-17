import { z } from 'zod';

/**
 * Local sidebar sections the user turns on in Settings › Sidebar.
 * (2026-12-17, local-app huddle Task 1) The local sidebar shows only
 * Assistant, Meetings, Brain and Chats by default; each of these is off
 * until the user turns it on. Email also gates mail indexing: while it is
 * off, the Gmail and Outlook sync loops do not sync.
 */
export const SidebarSectionIdSchema = z.enum(['todo', 'projects', 'agents', 'apps', 'email']);
export type SidebarSectionId = z.infer<typeof SidebarSectionIdSchema>;

export const SidebarSectionsSchema = z.object({
  todo: z.boolean(),
  projects: z.boolean(),
  agents: z.boolean(),
  apps: z.boolean(),
  email: z.boolean(),
});
export type SidebarSections = z.infer<typeof SidebarSectionsSchema>;

export const DEFAULT_SIDEBAR_SECTIONS: SidebarSections = {
  todo: false,
  projects: false,
  agents: false,
  apps: false,
  email: false,
};

/** Fills missing or malformed entries from the defaults (all off). */
export function normalizeSidebarSections(raw: unknown): SidebarSections {
  const out: SidebarSections = { ...DEFAULT_SIDEBAR_SECTIONS };
  if (raw && typeof raw === 'object') {
    for (const id of SidebarSectionIdSchema.options) {
      const value = (raw as Record<string, unknown>)[id];
      if (typeof value === 'boolean') out[id] = value;
    }
  }
  return out;
}
