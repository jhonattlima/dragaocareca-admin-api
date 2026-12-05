type CandidateStartupState = "pending" | "ready" | "failed";
let candidateRecoveryState: CandidateStartupState = "pending";
let candidateCleanupState: CandidateStartupState = "pending";

export const beginCandidateLifecycleStartup = (): void => {
  candidateRecoveryState = "pending";
  candidateCleanupState = "pending";
};

export const markCandidateRecoveryReady = (): void => {
  candidateRecoveryState = "ready";
};
export const markCandidateRecoveryFailed = (): void => {
  candidateRecoveryState = "failed";
};
export const markCandidateCleanupReady = (): void => {
  candidateCleanupState = "ready";
};
export const markCandidateCleanupFailed = (): void => {
  candidateCleanupState = "failed";
};

export const candidateLifecycleState = () => ({ recovery: candidateRecoveryState, cleanup: candidateCleanupState });
