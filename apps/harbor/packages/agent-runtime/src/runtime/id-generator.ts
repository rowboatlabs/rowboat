// The loop's id seam: turn ids must sort in creation order. The desktop's
// generator is @x/core's IdGen; a host supplies its own.
export interface IMonotonicallyIncreasingIdGenerator {
    next(): Promise<string>;
}
