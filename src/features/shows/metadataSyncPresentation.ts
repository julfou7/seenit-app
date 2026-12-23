export interface MetadataSyncStatus { current: string; total: number; pending: number }

/** `pending` compte encore la série en cours : le pourcentage ne porte que sur les séries terminées. */
export function describeMetadataSync({ current, total, pending }: MetadataSyncStatus) {
  const done = Math.min(total, Math.max(0, total - pending));
  return {
    percent: total > 0 ? Math.round(done / total * 100) : 0,
    count: `${Math.min(total, done + 1)} / ${total}`,
    message: `Mise à jour de ${current}`,
  };
}
