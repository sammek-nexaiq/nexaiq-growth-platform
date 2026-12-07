/**
 * Pipeline stages (BUILD_PACK §4.5). Code sets the early stages; people set
 * quote, sample, validation, order and lost (AI never sets a price).
 */
export const STAGES = ["candidate", "researched", "approved", "contacted", "replied", "intake", "fit_confirmed", "quoted", "sample_requested", "validation", "ordered", "lost"] as const;
export type Stage = (typeof STAGES)[number];
export const MANUAL_STAGES = ["quoted", "sample_requested", "validation", "ordered", "lost"] as const;
export const LOST_REASONS = ["price", "delivery", "capability", "no_reply", "project_cancelled", "other"] as const;
export const STAGE_LABEL: Record<Stage, string> = {
  candidate: "Candidate", researched: "Researched", approved: "Approved", contacted: "Contacted", replied: "Replied", intake: "Intake",
  fit_confirmed: "Fit confirmed", quoted: "Quoted", sample_requested: "Sample", validation: "Validation", ordered: "Ordered", lost: "Lost",
};
