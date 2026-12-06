import { supabase } from "@/lib/supabase/supabase";
import type {
  CommunityWithStats,
  RecommendationEventType,
  RecentRecommendationEvents,
  ScoredCommunity,
  UserSignals,
} from "./recommendationTypes";
import { rankCommunities } from "./recommendationScoring";

const MAX_CANDIDATES = 50;
export const MAX_RECOMMENDATIONS = 5;
const SEEN_WINDOW_DAYS = 7;

export interface RecommendationResult {
  recommendations: ScoredCommunity[];
  hasNoUserSignals: boolean;
}

async function fetchCandidateCommunities(
  userId: string
): Promise<CommunityWithStats[]> {
  const { data, error } = await supabase.rpc("get_discovery_candidates", {
    p_user_id: userId,
    p_limit: MAX_CANDIDATES,
  });

  if (error) {
    throw new Error(`Failed to fetch discovery candidates: ${error.message}`);
  }

  return (data ?? []) as CommunityWithStats[];
}

async function fetchUserInterests(userId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from("user_interests")
    .select("interest")
    .eq("user_id", userId);

  if (error) {
    console.warn("fetchUserInterests:", error.message);
    return [];
  }

  return (data ?? []).map((row: { interest: string }) => row.interest);
}

async function fetchUserSkills(userId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from("user_skills")
    .select("skill")
    .eq("user_id", userId);

  if (error) {
    console.warn("fetchUserSkills:", error.message);
    return [];
  }

  return (data ?? []).map((row: { skill: string }) => row.skill);
}

async function fetchUserRole(userId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", userId)
    .maybeSingle();

  if (error) {
    console.warn("fetchUserRole:", error.message);
    return null;
  }

  return data?.role ?? null;
}

async function fetchUserCommunityIds(userId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from("community_members")
    .select("community_id")
    .eq("user_id", userId);

  if (error) {
    console.warn("fetchUserCommunityIds:", error.message);
    return [];
  }

  return (data ?? []).map((row: { community_id: string }) => row.community_id);
}

async function fetchTotalMemberships(): Promise<number> {
  const { count, error } = await supabase
    .from("community_members")
    .select("community_id", { count: "exact", head: true });

  if (error) {
    console.warn("fetchTotalMemberships:", error.message);
    return 0;
  }

  return count ?? 0;
}

async function fetchMembershipsByCommunity(
  communityIds: string[]
): Promise<Map<string, Set<string>>> {
  if (communityIds.length === 0) return new Map();

  const { data, error } = await supabase
    .from("community_members")
    .select("community_id, user_id")
    .in("community_id", communityIds);

  if (error) {
    console.warn("fetchMembershipsByCommunity:", error.message);
    return new Map();
  }

  const memberships = new Map<string, Set<string>>();
  for (const row of data ?? []) {
    const members = memberships.get(row.community_id) ?? new Set<string>();
    members.add(row.user_id);
    memberships.set(row.community_id, members);
  }
  return memberships;
}

async function fetchRecentEvents(
  userId: string,
  communityIds: string[]
): Promise<Map<string, RecentRecommendationEvents>> {
  if (communityIds.length === 0) return new Map();

  const since = new Date(
    Date.now() - SEEN_WINDOW_DAYS * 24 * 60 * 60 * 1000
  ).toISOString();
  const { data, error } = await supabase
    .from("recommendation_events")
    .select("community_id, event_type")
    .eq("user_id", userId)
    .gte("created_at", since)
    .in("community_id", communityIds);

  if (error) {
    console.warn("fetchRecentRecommendationEvents:", error.message);
    return new Map();
  }

  const events = new Map<string, RecentRecommendationEvents>();
  for (const row of data ?? []) {
    const counts = events.get(row.community_id) ?? {
      impressions: 0,
      views: 0,
      requests: 0,
    };

    if (row.event_type === "impression") counts.impressions++;
    if (row.event_type === "view") counts.views++;
    if (row.event_type === "request") counts.requests++;
    events.set(row.community_id, counts);
  }

  return events;
}

export async function fetchRecommendations(
  userId: string
): Promise<RecommendationResult> {
  const [
    candidates,
    interests,
    skills,
    role,
    memberCommunityIds,
    totalMemberships,
  ] = await Promise.all([
    fetchCandidateCommunities(userId),
    fetchUserInterests(userId),
    fetchUserSkills(userId),
    fetchUserRole(userId),
    fetchUserCommunityIds(userId),
    fetchTotalMemberships(),
  ]);

  const candidateIds = candidates.map((candidate) => candidate.id);
  const relevantCommunityIds = [
    ...new Set([...candidateIds, ...memberCommunityIds]),
  ];
  const [membershipsByCommunity, recentEventsByCommunity] = await Promise.all([
    fetchMembershipsByCommunity(relevantCommunityIds),
    fetchRecentEvents(userId, candidateIds),
  ]);

  const signals: UserSignals = {
    interests,
    skills,
    role,
    memberCommunityIds: new Set(memberCommunityIds),
    membershipsByCommunity,
    totalMemberships,
    recentEventsByCommunity,
  };

  return {
    recommendations: rankCommunities(
      candidates,
      signals,
      MAX_RECOMMENDATIONS
    ),
    hasNoUserSignals:
      interests.length === 0 && skills.length === 0 && !role,
  };
}

export async function trackRecommendationEvent(
  userId: string,
  communityId: string,
  eventType: RecommendationEventType
): Promise<void> {
  const { error } = await supabase.from("recommendation_events").insert({
    user_id: userId,
    community_id: communityId,
    event_type: eventType,
  });

  if (error) {
    throw new Error(`Failed to track recommendation event: ${error.message}`);
  }
}
