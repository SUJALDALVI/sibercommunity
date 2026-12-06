"use client";

import { useEffect, useRef } from "react";

/**
 * RecommendationSection — top-level section wrapper used inside
 * TrendingCommunities. Consumes the useRecommendations hook and
 * orchestrates user identity lookup before rendering the list.
 *
 * This is a self-contained client component; it fetches user identity
 * from AuthContext (read-only, no modification to shared context).
 */

import useAuth from "@/hooks/useAuth";
import { useRecommendations } from "@/hooks/recommendations/useRecommendations";
import { trackRecommendationEvent } from "@/lib/recommendations/recommendCommunities";
import RecommendationList from "./RecommendationList";

export default function RecommendationSection() {
  const { user } = useAuth();
  const { recommendations, loading, error, hasNoUserSignals } =
    useRecommendations(user?.id);
  const recordedImpressions = useRef(new Set<string>());

  useEffect(() => {
    if (!user?.id || loading || error) return;

    for (const community of recommendations) {
      const key = `${user.id}:${community.id}`;
      if (recordedImpressions.current.has(key)) continue;

      const storageKey = `siber:recommendation-impression:${key}`;
      try {
        if (window.sessionStorage.getItem(storageKey)) {
          recordedImpressions.current.add(key);
          continue;
        }
        window.sessionStorage.setItem(storageKey, "1");
      } catch (storageError) {
        console.warn("Unable to persist recommendation impression state:", storageError);
      }

      recordedImpressions.current.add(key);
      void trackRecommendationEvent(user.id, community.id, "impression").catch(
        (trackingError: unknown) => {
          console.warn("Unable to track recommendation impression:", trackingError);
        }
      );
    }
  }, [error, loading, recommendations, user?.id]);

  return (
    <div className="mt-6">
      <RecommendationList
        recommendations={recommendations}
        loading={loading}
        error={error}
        hasNoUserSignals={hasNoUserSignals}
      />
    </div>
  );
}
