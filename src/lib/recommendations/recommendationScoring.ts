import type {
  CommunityWithStats,
  RecommendationReasonCode,
  RecentRecommendationEvents,
  ScoreBreakdown,
  ScoredCommunity,
  UserSignals,
} from "./recommendationTypes";

const BASE_TAG_WEIGHT = 0.45;
const BASE_READINESS_WEIGHT = 0.25;
const ACTIVITY_WEIGHT = 0.15;
const FRESHNESS_WEIGHT = 0.15;
const MAX_COLLAB_WEIGHT = 0.25;

const TOPIC_SYNONYMS: Record<string, string[]> = {
  Coding: [
    "code", "coding", "computer science", "programming", "developer",
    "development", "software", "web", "react", "typescript", "python",
    "javascript", "java", "node", "frontend", "backend", "ide", "git",
  ],
  "Gym/Fitness": [
    "gym", "fitness", "workout", "workouts", "nutrition", "exercise",
    "strength training",
  ],
  Trekking: ["trek", "trekking", "hike", "hiking", "trail", "camping"],
  AI: [
    "ai", "artificial intelligence", "machine learning", "ml", "llm",
    "deep learning", "neural",
  ],
};

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9+#.]+/g, " ").trim();
}

function containsPhrase(text: string, phrase: string): boolean {
  const normalizedPhrase = normalizeText(phrase);
  if (!normalizedPhrase) return false;
  return ` ${normalizeText(text)} `.includes(` ${normalizedPhrase} `);
}

function topicsIn(text: string): string[] {
  return Object.entries(TOPIC_SYNONYMS)
    .filter(([, terms]) => terms.some((term) => containsPhrase(text, term)))
    .map(([topic]) => topic);
}

function communityText(community: CommunityWithStats): string {
  return `${community.name} ${community.goal} ${community.description ?? ""}`;
}

interface MatchedSignal {
  kind: "interest" | "skill" | "role";
  value: string;
  topic: string;
}

interface ScoredCandidate {
  community: CommunityWithStats;
  score: number;
  breakdown: ScoreBreakdown;
  reasonBadge: string;
  reasonCode: RecommendationReasonCode;
  reasonMatch: string | null;
}

function matchTagSkill(
  community: CommunityWithStats,
  signals: UserSignals
): { score: number; matched: MatchedSignal | null } {
  const text = communityText(community);
  const communityTopics = new Set(topicsIn(text));
  const userSignals: Array<{ kind: MatchedSignal["kind"]; value: string }> = [
    ...signals.interests.map((value) => ({ kind: "interest" as const, value })),
    ...signals.skills.map((value) => ({ kind: "skill" as const, value })),
    ...(signals.role ? [{ kind: "role" as const, value: signals.role }] : []),
  ];

  if (userSignals.length === 0) return { score: 0, matched: null };

  let matches = 0;
  let firstMatch: MatchedSignal | null = null;

  for (const signal of userSignals) {
    const signalTopics = topicsIn(signal.value);
    const sharedTopic = signalTopics.find((topic) => communityTopics.has(topic));
    const directMatch =
      normalizeText(signal.value).length > 1 &&
      containsPhrase(text, signal.value);

    if (!sharedTopic && !directMatch) continue;

    matches++;
    if (!firstMatch) {
      firstMatch = {
        ...signal,
        topic: sharedTopic ?? signal.value,
      };
    }
  }

  return { score: matches / userSignals.length, matched: firstMatch };
}

function readinessScore(community: CommunityWithStats): number {
  let score = 0;

  if ((community.description ?? "").trim().length > 20) {
    score += 0.4;
  }

  if (community.member_count === 1) {
    score += 0.1;
  } else if (community.member_count === 2) {
    score += 0.25;
  } else if (community.member_count >= 3) {
    score += 0.4;
  }

  const hasCapacity =
    community.max_members === null ||
    community.member_count < community.max_members * 0.9;
  if (hasCapacity) {
    score += 0.2;
  }

  return Math.min(1, score);
}

function activityScore(community: CommunityWithStats): number {
  const posters = Math.max(0, community.active_posters_14d);
  const meetings = Math.max(0, community.meetings_14d);
  const posterScore = Math.min(1, Math.log1p(posters) / Math.log1p(10));
  const meetingScore = Math.min(1, Math.log1p(meetings) / Math.log1p(5));
  return 0.7 * posterScore + 0.3 * meetingScore;
}

function freshnessScore(createdAt: string, now: number): number {
  const createdTime = new Date(createdAt).getTime();
  if (!Number.isFinite(createdTime)) return 0;

  const ageDays = Math.max(0, (now - createdTime) / (1000 * 60 * 60 * 24));
  return Math.exp((-Math.LN2 * ageDays) / 14);
}

function collaborationConfidence(totalMemberships: number): number {
  return Math.min(1, Math.max(0, totalMemberships) / 200);
}

function scoreWeights(confidence: number) {
  const collabWeight = MAX_COLLAB_WEIGHT * confidence;
  const shiftedWeight = collabWeight;
  const signalBaseWeight = BASE_TAG_WEIGHT + BASE_READINESS_WEIGHT;

  return {
    tagWeight:
      BASE_TAG_WEIGHT -
      shiftedWeight * (BASE_TAG_WEIGHT / signalBaseWeight),
    readinessWeight:
      BASE_READINESS_WEIGHT -
      shiftedWeight * (BASE_READINESS_WEIGHT / signalBaseWeight),
    collabWeight,
  };
}

function collaborativeScore(
  communityId: string,
  signals: UserSignals
): number {
  const candidateMembers =
    signals.membershipsByCommunity.get(communityId) ?? new Set<string>();
  if (candidateMembers.size === 0 || signals.memberCommunityIds.size === 0) {
    return 0;
  }

  let bestSimilarity = 0;
  for (const memberCommunityId of signals.memberCommunityIds) {
    const memberSet =
      signals.membershipsByCommunity.get(memberCommunityId) ?? new Set<string>();
    if (memberSet.size === 0) continue;

    let sharedMembers = 0;
    for (const memberId of candidateMembers) {
      if (memberSet.has(memberId)) sharedMembers++;
    }

    const unionSize = candidateMembers.size + memberSet.size - sharedMembers;
    if (unionSize > 0) {
      bestSimilarity = Math.max(bestSimilarity, sharedMembers / unionSize);
    }
  }

  return bestSimilarity;
}

function seenPenalty(events?: RecentRecommendationEvents): number {
  if (!events) return 0;
  return events.impressions >= 3 && events.views + events.requests === 0
    ? 0.2
    : 0;
}

function scoreBreakdown(
  community: CommunityWithStats,
  signals: UserSignals,
  now: number
): { breakdown: ScoreBreakdown; matched: MatchedSignal | null } {
  const tagMatch = matchTagSkill(community, signals);
  return {
    breakdown: {
      tagSkillMatch: tagMatch.score,
      readiness: readinessScore(community),
      activity: activityScore(community),
      freshness: freshnessScore(community.created_at, now),
      collabScore: collaborativeScore(community.id, signals),
      seenPenalty: seenPenalty(
        signals.recentEventsByCommunity.get(community.id)
      ),
    },
    matched: tagMatch.matched,
  };
}

function weightedScore(
  breakdown: ScoreBreakdown,
  confidence: number
): number {
  // Preserve the requested cold-start formula while keeping all weights
  // normalized as collaborative confidence grows.
  const { tagWeight, readinessWeight, collabWeight } = scoreWeights(confidence);

  const total =
    tagWeight * breakdown.tagSkillMatch +
    readinessWeight * breakdown.readiness +
    ACTIVITY_WEIGHT * breakdown.activity +
    FRESHNESS_WEIGHT * breakdown.freshness +
    collabWeight * breakdown.collabScore -
    breakdown.seenPenalty;

  return Math.max(0, Math.min(1, total));
}

function reasonFor(
  breakdown: ScoreBreakdown,
  matched: MatchedSignal | null,
  confidence: number,
  community: CommunityWithStats
): { badge: string; code: RecommendationReasonCode; match: string | null } {
  const { tagWeight, readinessWeight, collabWeight } = scoreWeights(confidence);

  const contributions: Array<{
    key: "tag" | "collab" | "activity" | "freshness" | "readiness";
    value: number;
  }> = [
    { key: "tag", value: tagWeight * breakdown.tagSkillMatch },
    { key: "collab", value: collabWeight * breakdown.collabScore },
    { key: "activity", value: ACTIVITY_WEIGHT * breakdown.activity },
    { key: "freshness", value: FRESHNESS_WEIGHT * breakdown.freshness },
    { key: "readiness", value: readinessWeight * breakdown.readiness },
  ];

  contributions.sort((a, b) => b.value - a.value);
  const top = contributions[0];

  switch (top.key) {
    case "tag":
      if (!matched) break;
      if (matched.kind === "skill") {
        return { badge: "Matches your skills", code: "skill", match: matched.value };
      }
      if (matched.kind === "role") {
        return {
          badge: `Matches your ${matched.value.toLowerCase()} role`,
          code: "interest",
          match: matched.value,
        };
      }
      return {
        badge: `Matches your ${matched.topic} interests`,
        code: "interest",
        match: matched.topic,
      };
    case "collab":
      return { badge: "Popular with similar members", code: "popular", match: null };
    case "activity":
      return { badge: "Active this week", code: "available", match: null };
    case "freshness":
      return { badge: "New community", code: "new", match: null };
    case "readiness":
      return {
        badge: `${community.member_count} members • Open spots`,
        code: "available",
        match: null,
      };
  }

  return { badge: "", code: "none", match: null };
}

function communityCategory(community: CommunityWithStats): string {
  const text = `${community.goal} ${community.name}`;
  const topic = topicsIn(text)[0];
  return topic ?? (normalizeText(community.goal) || normalizeText(community.name));
}

function toScoredCandidate(
  community: CommunityWithStats,
  signals: UserSignals,
  now: number,
  confidence: number
): ScoredCandidate {
  const { breakdown, matched } = scoreBreakdown(community, signals, now);
  const reason = reasonFor(breakdown, matched, confidence, community);

  return {
    community,
    score: weightedScore(breakdown, confidence),
    breakdown,
    reasonBadge: reason.badge,
    reasonCode: reason.code,
    reasonMatch: reason.match,
  };
}

function toRecommendation(candidate: ScoredCandidate): ScoredCommunity {
  return {
    ...candidate.community,
    score: candidate.score,
    scoreBreakdown: candidate.breakdown,
    reasonBadge: candidate.reasonBadge,
    reasonCode: candidate.reasonCode,
    reasonLabel: candidate.reasonBadge,
    reasonMatch: candidate.reasonMatch,
  };
}

/** Score a candidate using normalized signals, with collaborative weight scaled by data volume. */
export function scoreCommunity(
  community: CommunityWithStats,
  signals: UserSignals,
  now = Date.now()
): { score: number; scoreBreakdown: ScoreBreakdown } {
  const { breakdown } = scoreBreakdown(community, signals, now);
  return {
    score: weightedScore(breakdown, collaborationConfidence(signals.totalMemberships)),
    scoreBreakdown: breakdown,
  };
}

/**
 * Rank eligible candidates while keeping small datasets complete and larger
 * result sets diverse across community goals.
 */
export function rankCommunities(
  candidates: CommunityWithStats[],
  signals: UserSignals,
  limit = 5,
  now = Date.now()
): ScoredCommunity[] {
  const maxResults = Math.max(0, Math.min(5, limit));
  if (maxResults === 0) return [];

  const confidence = collaborationConfidence(signals.totalMemberships);
  const seen = new Set<string>();
  const scored = candidates
    .filter((community) => {
      if (seen.has(community.id)) return false;
      seen.add(community.id);
      return !signals.memberCommunityIds.has(community.id);
    })
    .map((community) => toScoredCandidate(community, signals, now, confidence))
    .sort((a, b) =>
      b.score !== a.score
        ? b.score - a.score
        : a.community.name.localeCompare(b.community.name)
    );

  if (scored.length <= maxResults) {
    return scored.map(toRecommendation);
  }

  const selected: ScoredCandidate[] = [];
  const selectedIds = new Set<string>();
  const categoryCounts = new Map<string, number>();

  for (const candidate of scored) {
    if (selected.length >= Math.min(3, maxResults)) break;
    const category = communityCategory(candidate.community);
    const count = categoryCounts.get(category) ?? 0;
    if (count >= 2) continue;

    selected.push(candidate);
    selectedIds.add(candidate.community.id);
    categoryCounts.set(category, count + 1);
  }

  const bestBy = (values: ScoredCandidate[]) =>
    values.sort((a, b) =>
      b.score !== a.score
        ? b.score - a.score
        : a.community.name.localeCompare(b.community.name)
    );

  if (selected.length < maxResults) {
    const unused = scored.filter(
      (candidate) => !selectedIds.has(candidate.community.id)
    );

    const socialProofCandidate = bestBy([...unused]).sort((a, b) => {
      const readinessActivity =
        b.breakdown.readiness +
        b.breakdown.activity -
        (a.breakdown.readiness + a.breakdown.activity);
      return readinessActivity || b.score - a.score;
    })[0];

    if (socialProofCandidate) {
      selected.push(socialProofCandidate);
      selectedIds.add(socialProofCandidate.community.id);
    }
  }

  if (selected.length < maxResults) {
    const topThreeCategories = new Set(
      selected.slice(0, 3).map((candidate) => communityCategory(candidate.community))
    );
    const unused = scored.filter(
      (candidate) =>
        !selectedIds.has(candidate.community.id) &&
        !topThreeCategories.has(communityCategory(candidate.community))
    );
    const explorationCandidate = unused[0];

    if (explorationCandidate) {
      selected.push(explorationCandidate);
      selectedIds.add(explorationCandidate.community.id);
    }
  }

  for (const candidate of scored) {
    if (selected.length >= maxResults) break;
    if (selectedIds.has(candidate.community.id)) continue;
    selected.push(candidate);
    selectedIds.add(candidate.community.id);
  }

  return selected.slice(0, maxResults).map(toRecommendation);
}
