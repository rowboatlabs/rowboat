// Read in core too (the talker's last_huddle), so it lives in shared since 2026-11-30.
export { HUDDLE_CARRY_ON, HUDDLE_MORE_MARKER, HUDDLE_TASKS_MARKER, huddleDoneIn, huddleTaskStatuses, parseHuddleMore, parseHuddleTasks, withHuddleMore, type HuddleTaskItem, type HuddleTaskStatus } from '@x/shared/dist/huddle-tasks.js'
