import assert from "node:assert/strict";
import {
  rankCommunities,
  scoreCommunity,
} from "../recommendationScoring";
import type {
  CommunityWithStats,
  UserSignals,
} from "../recommendationTypes";

const fixtureCreatedAt = new Date(
  Date.now() - 3 * 24 * 60 * 60 * 1000
).toISOString();

function makeCommunity(
  overrides: Partial<CommunityWithStats> = {}
): CommunityWithStats {
  return {
    id: "community-1",
    name: "Community",
    goal: "Coding",
    description: "A welcoming group for people to learn and collaborate.",
    max_members: 20,
    created_at: fixtureCreatedAt,
    member_count: 3,
    active_posters_14d: 0,
    meetings_14d: 0,
    last_activity_at: null,
    ...overrides,
  };
}

function makeSignals(overrides: Partial<UserSignals> = {}): UserSignals {
  return {
    interests: [],
    skills: [],
    role: null,
    memberCommunityIds: new Set(),
    membershipsByCommunity: new Map(),
    totalMemberships: 0,
    recentEventsByCommunity: new Map(),
    ...overrides,
  };
}

function test(name: string, run: () => void): void {
  run();
  console.log(`✓ ${name}`);
}

test("matches related interests and skills through topic synonyms", () => {
  const community = makeCommunity({
    name: "TypeScript Builders",
    goal: "Build modern web tools",
  });
  const result = scoreCommunity(
    community,
    makeSignals({ interests: ["Web Development"], skills: ["React"] })
  );

  assert.equal(result.scoreBreakdown.tagSkillMatch, 1);
});

test("uses the specified cold-start weights when there are no memberships", () => {
  const result = scoreCommunity(
    makeCommunity({
      active_posters_14d: 2,
      meetings_14d: 1,
    }),
    makeSignals({ interests: ["Web Development"] })
  );
  const breakdown = result.scoreBreakdown;
  const expected =
    0.45 * breakdown.tagSkillMatch +
    0.25 * breakdown.readiness +
    0.15 * breakdown.activity +
    0.15 * breakdown.freshness -
    breakdown.seenPenalty;

  assert.ok(Math.abs(result.score - expected) < 1e-10);
});

test("chooses a reason badge from the strongest weighted signal", () => {
  const community = makeCommunity({
    name: "TypeScript Builders",
    goal: "Build modern web tools",
  });
  const results = rankCommunities(
    [community],
    makeSignals({ interests: ["Web Development"] })
  );

  assert.equal(results[0].reasonBadge, "Matches your Coding interests");
});

test("matches the profile role without reading other profile fields", () => {
  const result = scoreCommunity(
    makeCommunity({ goal: "Student community for learning together" }),
    makeSignals({ role: "Student" })
  );

  assert.equal(result.scoreBreakdown.tagSkillMatch, 1);
});

test("readiness rewards complete communities and scales member counts", () => {
  const incomplete = scoreCommunity(
    makeCommunity({ description: "", member_count: 0 }),
    makeSignals()
  );
  const oneMember = scoreCommunity(
    makeCommunity({ description: "", member_count: 1 }),
    makeSignals()
  );
  const established = scoreCommunity(
    makeCommunity({ member_count: 3 }),
    makeSignals()
  );

  assert.equal(incomplete.scoreBreakdown.readiness, 0.2);
  assert.equal(oneMember.scoreBreakdown.readiness, 0.3);
  assert.equal(established.scoreBreakdown.readiness, 1);
});

test("activity and freshness remain normalized and decay over time", () => {
  const recent = scoreCommunity(
    makeCommunity({ active_posters_14d: 10, meetings_14d: 5 }),
    makeSignals()
  );
  const old = scoreCommunity(
    makeCommunity({
      created_at: new Date(Date.now() - 28 * 24 * 60 * 60 * 1000).toISOString(),
    }),
    makeSignals()
  );

  assert.equal(recent.scoreBreakdown.activity, 1);
  assert.ok(old.scoreBreakdown.freshness < 0.3);
  assert.ok(old.scoreBreakdown.freshness > 0);
});

test("collaboration contribution scales with total membership volume", () => {
  const community = makeCommunity({ id: "candidate" });
  const membershipsByCommunity = new Map([
    ["candidate", new Set(["member-a", "member-b"])],
    ["joined", new Set(["member-a", "member-b"])],
  ]);
  const baseSignals = {
    memberCommunityIds: new Set(["joined"]),
    membershipsByCommunity,
  };

  const coldStart = scoreCommunity(
    community,
    makeSignals({ ...baseSignals, totalMemberships: 0 })
  );
  const established = scoreCommunity(
    community,
    makeSignals({ ...baseSignals, totalMemberships: 200 })
  );

  assert.equal(established.scoreBreakdown.collabScore, 1);
  assert.ok(established.score > coldStart.score);
});

test("three unseen impressions apply a penalty only without view or request", () => {
  const community = makeCommunity({ id: "seen" });
  const noEngagement = scoreCommunity(
    community,
    makeSignals({
      recentEventsByCommunity: new Map([
        ["seen", { impressions: 3, views: 0, requests: 0 }],
      ]),
    })
  );
  const engaged = scoreCommunity(
    community,
    makeSignals({
      recentEventsByCommunity: new Map([
        ["seen", { impressions: 3, views: 1, requests: 0 }],
      ]),
    })
  );

  assert.equal(noEngagement.scoreBreakdown.seenPenalty, 0.2);
  assert.equal(engaged.scoreBreakdown.seenPenalty, 0);
});

test("large result sets enforce category diversity and reserve exploration", () => {
  const candidates = [
    makeCommunity({ id: "a", name: "A Coding", goal: "Coding" }),
    makeCommunity({ id: "b", name: "B Coding", goal: "Coding" }),
    makeCommunity({ id: "c", name: "C Coding", goal: "Coding" }),
    makeCommunity({ id: "d", name: "D Gym", goal: "Gym" }),
    makeCommunity({ id: "e", name: "E Trek", goal: "Trekking" }),
    makeCommunity({ id: "f", name: "F AI", goal: "AI" }),
    makeCommunity({ id: "g", name: "G Science", goal: "Science" }),
  ];
  const results = rankCommunities(candidates, makeSignals());
  const topThreeCoding = results
    .slice(0, 3)
    .filter((community) => community.goal === "Coding");
  const topThreeGoals = new Set(results.slice(0, 3).map((community) => community.goal));

  assert.equal(results.length, 5);
  assert.ok(topThreeCoding.length <= 2);
  assert.ok(!topThreeGoals.has(results[4].goal));
});

test("small datasets return all eligible candidates even within one category", () => {
  const candidates = [
    makeCommunity({ id: "a", name: "A Coding", goal: "Coding" }),
    makeCommunity({ id: "b", name: "B Coding", goal: "Coding" }),
    makeCommunity({ id: "c", name: "C Coding", goal: "Coding" }),
    makeCommunity({ id: "d", name: "D Coding", goal: "Coding" }),
  ];
  const results = rankCommunities(candidates, makeSignals());

  assert.equal(results.length, 4);
});
