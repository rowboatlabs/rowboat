import type { AgentEvent } from './api.js';

export interface BackgroundWork {
  tasks: { id: string; description: string }[];
  awaitingReply: boolean;
  through?: string;
}

function payload(event: AgentEvent) {
  return event.payload as Record<string, unknown> | undefined;
}

export function eventUuid(event: AgentEvent): string | undefined {
  const uuid = payload(event)?.uuid;
  return typeof uuid === 'string' ? uuid : undefined;
}

// 2026-12-10: keep only lifecycle events from older history pages. Tool output can be megabytes.
export function lifecycleEvent(event: AgentEvent): boolean {
  return event.type === 'claude-result' || (event.type === 'claude-system' &&
    ['background_tasks_changed', 'task_started', 'task_notification'].includes(String(payload(event)?.subtype)));
}

// 2026-12-10: a snapshot belongs to the whole chat. Only a start in this request owns a task.
// When its last task exits, Claude still has to handle the wake-up before Spaces can say done.
export function backgroundWork(events: AgentEvent[], previous?: BackgroundWork): BackgroundWork {
  const tasks = new Map(previous?.tasks.map(task => [task.id, task.description]));
  let awaitingReply = previous?.awaitingReply ?? false;
  let through = previous?.through;
  for (const event of events) {
    const p = payload(event);
    if (!p || p.parent_tool_use_id) continue;
    through = eventUuid(event) ?? through;
    if (event.type === 'claude-result') {
      awaitingReply = false;
    } else if (event.type === 'claude-system') {
      if (p.subtype === 'task_started' && p.is_backgrounded === true && typeof p.task_id === 'string') {
        tasks.set(p.task_id, typeof p.description === 'string' ? p.description.slice(0, 200) : 'Background task');
      } else if (p.subtype === 'task_notification' && typeof p.task_id === 'string' && tasks.delete(p.task_id)) {
        awaitingReply = true;
      } else if (p.subtype === 'background_tasks_changed' && Array.isArray(p.tasks)) {
        const active = new Set(p.tasks.map(task => task?.task_id));
        for (const id of tasks.keys()) {
          if (!active.has(id)) {
            tasks.delete(id);
            awaitingReply = true;
          }
        }
      }
    }
  }
  return { tasks: Array.from(tasks, ([id, description]) => ({ id, description })), awaitingReply, through };
}
