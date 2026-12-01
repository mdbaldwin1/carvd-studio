import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { isProtectedPath } from "./route-privacy";
import { initializeWebsiteAnalytics, websiteAnalytics } from "./analytics";

export function PostHogPageviews() {
  const { pathname, search } = useLocation();

  useEffect(() => {
    if (isProtectedPath(pathname) || isProtectedPath(window.location.pathname))
      return;
    initializeWebsiteAnalytics();
    websiteAnalytics.capture("$pageview", {
      $current_url: window.location.origin + window.location.pathname,
    });
  }, [pathname, search]);

  return null;
}
