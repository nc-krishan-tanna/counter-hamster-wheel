/**
 * The proposal ETag (C1 If-Match). It changes when the proposal is decided, goes out of date, is
 * resubmitted (revision) or gains an approval. U6 BR2.9: `"<id>:<status>:<revision>:<approvals>"`;
 * a first revision with no approvals keeps the original `"<id>:<status>"` form.
 */
export const etagOf = (p: {
  proposalId: string;
  status: string;
  revision?: number;
  approvalCount?: number;
}) => {
  const revision = p.revision ?? 1;
  const approvals = p.approvalCount ?? 0;
  return revision === 1 && approvals === 0
    ? `"${p.proposalId}:${p.status}"`
    : `"${p.proposalId}:${p.status}:${revision}:${approvals}"`;
};

/** The item ETag: its current version. */
export const itemEtag = (versionId: string) => `"${versionId}"`;
