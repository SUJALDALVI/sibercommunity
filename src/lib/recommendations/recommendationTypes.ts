/** Events recorded for a recommendation card. */
export type RecommendationEventType =
  | "impression"
  | "view"
  | "request"
  | "dismiss";

/** Community fields returned by the discovery-candidate RPC. */
export interface CommunityWithStats {
  id: string;
  name: string;
  goal: string;
  description: string | null;
  max_members: number | null;
  created_at: string;
  member_count: number;
  active_posters_14d: number;
  meetings_14d: number;
  last_activity_at: string | null;
}

export interface RecentRecommendationEvents {
  impressions: number;
  views: number;
  requests: number;
}

/** User-only inputs and aggregate community membership data for scoring. */
export interface UserSignals {
  interests: string[];
  skills: string[];
  role: string | null;
  memberCommunityIds: Set<string>;
  membershipsByCommunity: Map<string, Set<string>>;
  totalMemberships: number;
  recentEventsByCommunity: Map<string, RecentRecommendationEvents>;
}

export interface ScoreBreakdown {
  tagSkillMatch: number;
  readiness: number;
  activity: number;
  freshness: number;
  collabScore: number;
  seenPenalty: number;
}

export type RecommendationReasonCode =
  | "interest"
  | "skill"
  | "available"
  | "popular"
  | "new"
  | "none";

/** Scored community ready for the Home recommendation rail. */
export interface ScoredCommunity extends CommunityWithStats {
  score: number;
  reasonBadge: string;
  scoreBreakdown: ScoreBreakdown;
  /** Kept for the existing badge color mapping and callers. */
  reasonCode: RecommendationReasonCode;
  reasonLabel: string;
  reasonMatch: string | null;
}
