/** A deleted chat stays deleted until its DM has something unread: a new message brings it back. */
export function keepDeleted(deleted: readonly string[], unreadIn: (memberId: string) => number): string[] {
  return deleted.filter((id) => unreadIn(id) === 0);
}
