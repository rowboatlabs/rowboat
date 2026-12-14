import { WorkDir } from '../config/config.js';
import type { ISessions } from '../runtime/sessions/index.js';
import { ProjectStore } from './store.js';

const store = new ProjectStore(WorkDir);
export const listProjects = (sessions: ISessions) => store.list(sessions);
export const createProjectChat = (sessions: ISessions, projectId: string) => store.createChat(sessions, projectId);
