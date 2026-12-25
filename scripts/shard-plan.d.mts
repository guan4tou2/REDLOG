export interface ShardTimings { durations?: Record<string, number>; defaultMs?: number; overheadMs?: number }
export const TIMINGS_FILE: string
export function readTimings(platform?: string, file?: string): { defaultMs: number; overheadMs: number; durations: Record<string, number> }
export function planShards(files: readonly string[], count: number, timings?: ShardTimings): string[][]
export function shardTotals(plan: readonly (readonly string[])[], timings?: ShardTimings): number[]
export function weigher(timings?: ShardTimings): (file: string) => number
