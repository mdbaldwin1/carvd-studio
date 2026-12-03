import posthog, { type CaptureResult } from "posthog-js";

import { hasReferral, isProtectedPath, publicMetric } from "./route-privacy";

let initialized = false;

// Rebuild the final network envelope. The SDK can add entry URLs, referrers,
// campaigns and nested person properties after the application's capture call.
const eventFields = new Map<string, readonly string[]>([
  ["$pageview", []],
  ["download_clicked", ["platform", "location"]],
  ["checkout_started", ["product", "location"]],
]);
const transportFields = [
  "token",
  "distinct_id",
  "$device_id",
  "$session_id",
  "$window_id",
  "$lib",
  "$lib_version",
  "$process_person_profile",
];
function publicCapture(event: CaptureResult | null): CaptureResult | null {
  if (!event) return null;
  const fields = eventFields.get(event.event);
  if (!fields) return null;
  const current = event.properties.$current_url;
  const metric = publicMetric({
    url: typeof current === "string" ? current : window.location.href,
  });
  if (!metric) return null;
  const properties: CaptureResult["properties"] = { $current_url: metric.url };
  for (const field of [...transportFields, ...fields]) {
    const value = event.properties[field];
    if (typeof value === "string" || typeof value === "boolean")
      properties[field] = value;
  }
  return {
    uuid: event.uuid,
    timestamp: event.timestamp,
    event: event.event,
    properties,
  };
}

export function initializeWebsiteAnalytics(): void {
  if (
    initialized ||
    isProtectedPath(window.location.pathname) ||
    hasReferral(window.location)
  )
    return;

  const key = import.meta.env.VITE_POSTHOG_KEY?.trim();
  const host = import.meta.env.VITE_POSTHOG_HOST?.trim();
  if (!key || !host) return;

  try {
    posthog.init(key, {
      api_host: host,
      autocapture: false,
      disable_session_recording: true,
      capture_pageview: false,
      capture_pageleave: false,
      save_campaign_params: false,
      save_referrer: false,
      before_send: publicCapture,
      advanced_disable_flags: true,
      persistence: "localStorage",
      request_batching: import.meta.env.VITE_ANALYTICS_E2E !== "true",
    });
    initialized = true;
  } catch {
    // Analytics configuration must never interrupt website rendering.
  }
}

export const websiteAnalytics = {
  capture(event: string, properties: Record<string, string>): void {
    if (
      !initialized ||
      isProtectedPath(window.location.pathname) ||
      hasReferral(window.location)
    )
      return;

    try {
      posthog.capture(event, properties);
    } catch {
      // Analytics delivery must never interrupt navigation or interaction.
    }
  },
};
