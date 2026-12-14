import type { QuorumVoteRecord } from "../store/db.js";

export const STREAM_QUORUM_DEFAULTS = {
  targetGoal: 2, // 2-of-3 agreeing moderators
  durationSec: 300,
  pledgeWindowSec: 180,
  pledgeOptionsCkb: [1, 5, 10, 25],
  verifierLabel: "2-of-3 Moderator Quorum (Manual)",
  requiredAgreement: 2,
};

export interface QuorumTally {
  requiredAgreement: number;
  wonVotes: number;
  failedVotes: number;
  totalVotes: number;
  decidedVerdict: "won" | "failed" | null;
  votes: Array<{
    modName: string;
    verdict: "won" | "failed";
    createdAt: number;
  }>;
}

export function tallyQuorumVotes(votes: QuorumVoteRecord[]): QuorumTally {
  let wonVotes = 0;
  let failedVotes = 0;
  for (const v of votes) {
    if (v.verdict === "won") wonVotes++;
    else if (v.verdict === "failed") failedVotes++;
  }

  let decidedVerdict: "won" | "failed" | null = null;
  if (wonVotes >= STREAM_QUORUM_DEFAULTS.requiredAgreement) {
    decidedVerdict = "won";
  } else if (failedVotes >= STREAM_QUORUM_DEFAULTS.requiredAgreement) {
    decidedVerdict = "failed";
  }

  return {
    requiredAgreement: STREAM_QUORUM_DEFAULTS.requiredAgreement,
    wonVotes,
    failedVotes,
    totalVotes: votes.length,
    decidedVerdict,
    votes: votes.map((v) => ({
      modName: v.modName,
      verdict: v.verdict,
      createdAt: v.createdAt,
    })),
  };
}
