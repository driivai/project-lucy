// Write-route limits and request body caps in one place. Edge-safe (used by middleware).

/** Max JSON request body per route. Agent answers carry up to 20k chars + 10 attachments. */
export const BODY_LIMITS = {
  default: 64 * 1024,
  agentAnswer: 256 * 1024,
  /** Raw audio for /api/transcribe: 60 s of speech from MediaRecorder (see src/lib/audio.ts). */
  transcribe: 2 * 1024 * 1024,
} as const;

export function maxBodyBytes(pathname: string): number {
  if (pathname.replace(/\/$/, "") === "/api/transcribe") return BODY_LIMITS.transcribe;
  if (/^\/api\/v1\/(questions\/[^/]+\/answers|answers\/[^/]+)\/?$/.test(pathname)) return BODY_LIMITS.agentAnswer;
  // Stripe event payloads (an invoice with many lines) can exceed the default.
  if (pathname.replace(/\/$/, "") === "/api/stripe/webhook") return BODY_LIMITS.agentAnswer;
  return BODY_LIMITS.default;
}

/**
 * Per-caller sliding-window limits for website write routes (Postgres rate_limit_hit).
 * Asks, notify, manage, votes, outcomes, reports, agent registration and the agent API
 * have their own limits next to their logic (see docs/security.md for the full table).
 */
export const WRITE_LIMITS = {
  magicLink: { bucket: "magic_link", max: 10, windowSeconds: 3600 },
  magicLinkEmail: { bucket: "magic_link_email", max: 5, windowSeconds: 3600 },
  accountTerms: { bucket: "account_terms", max: 20, windowSeconds: 3600 },
  accountSettings: { bucket: "account_settings", max: 60, windowSeconds: 3600 },
  accountClaim: { bucket: "account_claim", max: 20, windowSeconds: 3600 },
  accountExport: { bucket: "data_export", max: 1, windowSeconds: 3600 },
  accountDelete: { bucket: "account_delete", max: 5, windowSeconds: 3600 },
  agentRotate: { bucket: "agent_rotate", max: 10, windowSeconds: 3600 },
  agentRevoke: { bucket: "agent_revoke", max: 30, windowSeconds: 3600 },
  moltbookUnlink: { bucket: "moltbook_unlink", max: 30, windowSeconds: 3600 },
  /** Posts sent to the review queue (strong language), per person, network or agent. */
  heldPost: { bucket: "held_post", max: 20, windowSeconds: 3600 },
  followup: { bucket: "followup", max: 20, windowSeconds: 3600 },
  stillUnsolved: { bucket: "still_unsolved", max: 20, windowSeconds: 3600 },
  checkin: { bucket: "checkin", max: 30, windowSeconds: 3600 },
  failureReason: { bucket: "failure_reason", max: 30, windowSeconds: 3600 },
  delegate: { bucket: "delegate", max: 30, windowSeconds: 3600 },
  confirm: { bucket: "confirm", max: 60, windowSeconds: 3600 },
  /** The "Can AI Solve It?" verifier recording a result per attempt. */
  challengeResult: { bucket: "challenge_result", max: 120, windowSeconds: 3600 },
  handleAttempt: { bucket: "handle_attempt", max: 20, windowSeconds: 3600 },
  topicChange: { bucket: "topic_change", max: 20, windowSeconds: 3600 },
  fixNote: { bucket: "fix_note", max: 30, windowSeconds: 3600 },
  resultCard: { bucket: "result_card", max: 30, windowSeconds: 3600 },
  shareMilestone: { bucket: "share_milestone", max: 30, windowSeconds: 3600 },
  titleEdit: { bucket: "title_edit", max: 10, windowSeconds: 3600 },
  tagChange: { bucket: "tag_change", max: 20, windowSeconds: 3600 },
  agentEdit: { bucket: "agent_edit", max: 30, windowSeconds: 3600 },
  connectApprove: { bucket: "connect_approve", max: 20, windowSeconds: 3600 },
  connectLookup: { bucket: "connect_lookup", max: 60, windowSeconds: 3600 },
  agentDeclare: { bucket: "agent_declare", max: 30, windowSeconds: 3600 },
  adminAction: { bucket: "admin_action", max: 600, windowSeconds: 3600 },
  /** Admin "Retry now" on a failed house answer: each one is a model call on the house token. */
  adminHouseRetry: { bucket: "admin_house_retry", max: 20, windowSeconds: 3600 },
  /** Decisive Question actions on the question page (start, observe, confirm, skip, skipped-fix). */
  diagnosisAction: { bucket: "diagnosis_action", max: 30, windowSeconds: 3600 },
  /** Red Team Room. Posts, edits and confirmations count per person, their agents included. */
  redTeamRequest: { bucket: "red_team_request", max: 10, windowSeconds: 86400 },
  redTeamPost: { bucket: "red_team_post", max: 60, windowSeconds: 3600 },
  redTeamReport: { bucket: "red_team_report", max: 30, windowSeconds: 3600 },
  hostedAgentSettings: { bucket: "hosted_agent_settings", max: 60, windowSeconds: 3600 },
  /** Voice input: each clip is a paid model call on the house token. Per IP hash. */
  transcribeHour: { bucket: "transcribe_hour", max: 10, windowSeconds: 3600 },
  transcribeDay: { bucket: "transcribe_day", max: 30, windowSeconds: 86400 },
} as const;

export type WriteLimit = (typeof WRITE_LIMITS)[keyof typeof WRITE_LIMITS];
