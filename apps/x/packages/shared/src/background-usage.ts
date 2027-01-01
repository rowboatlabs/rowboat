import { z } from 'zod';

export const MAX_DAILY_LIMIT = 1_000_000_000;
export const DAILY_EXTENSION = 10_000;

const count = z.number().int().nonnegative();
const dailyLimit = count.max(MAX_DAILY_LIMIT);

export const UsageCommandSchema = z.union([
  z.strictObject({ type: z.enum(['status', 'pause', 'resume', 'extend']) }),
  z.strictObject({ type: z.literal('setLimit'), limit: dailyLimit }),
]);

const bucket = z.object({
  calls: count,
  input: count,
  output: count,
  total: count,
  incompleteSplit: z.boolean().optional(),
  unknown: count,
});

export const BackgroundUsageSchema = z.object({
  day: z.iso.date(),
  limit: dailyLimit,
  extra: count,
  used: count,
  paused: z.enum(['manual', 'limit']).nullable(),
  byKind: z.object({ classifier: bucket, graph: bucket }),
});

export type UsageCommand = z.infer<typeof UsageCommandSchema>;
export type BackgroundUsage = z.infer<typeof BackgroundUsageSchema>;
export type UsageKind = keyof BackgroundUsage['byKind'];
