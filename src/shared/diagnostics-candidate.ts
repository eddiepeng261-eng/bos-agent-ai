// Spec 7: Candidate Case & Lifecycle Regression Verification

export type CandidateReplayMode =
  | 'fact_reconstruction'
  | 'protocol_projection_replay'
  | 'model_input_explanation'
  | 'reexecute_model_tool';

export type CandidateLifecycleStage =
  | 'candidate'
  | 'verified_failure_observed'
  | 'verified_pass_after_fix'
  | 'evaluated'
  | 'audited_and_retained'
  | 'rejected';

/** Local artifact digests establish integrity/linkage, not external identity or execution attestation. */
export interface CandidateVerificationArtifact {
  readonly pathOrRef: string;
  readonly sha256: string;
}

export interface CandidateVerificationRecord {
  readonly preFixFailed: boolean;
  readonly postFixPassed: boolean;
  readonly executionOrigin: string;
  readonly preFixArtifact: CandidateVerificationArtifact;
  readonly postFixArtifact: CandidateVerificationArtifact;
  readonly evaluatorArtifact?: CandidateVerificationArtifact;
  readonly auditArtifact?: CandidateVerificationArtifact;
  readonly evaluationScore?: number;
  readonly evaluatorVersion?: string;
  readonly auditPassed: boolean;
  readonly auditNotes?: string;
  readonly auditor?: string;
  readonly trustBoundary: 'local-artifact-declarations';
}

export interface CandidateCase {
  readonly schemaVersion: 1;
  readonly candidateId: string;
  readonly evidenceId: string;
  readonly caseId: string;
  readonly origin: {
    readonly reporter: string;
    readonly declaredAt: number;
    readonly externalRef?: string;
  };
  readonly mode: CandidateReplayMode;
  readonly input: {
    readonly boundary: string;
    readonly sequence: readonly unknown[];
    readonly unconfirmedAssumptions: readonly string[];
    readonly humanSupplements?: readonly string[];
  };
  readonly expectedAssertion: {
    readonly condition: string;
    readonly evaluationStandard: string;
    readonly minimumScore?: number;
  };
  readonly lifecycle: {
    readonly stage: CandidateLifecycleStage;
    readonly verification?: CandidateVerificationRecord;
    readonly canClose: boolean;
  };
}

export interface CandidateVerificationInput {
  readonly preFixArtifact: CandidateVerificationArtifact;
  readonly postFixArtifact: CandidateVerificationArtifact;
  readonly evaluatorArtifact?: CandidateVerificationArtifact;
  readonly auditArtifact?: CandidateVerificationArtifact;
}
