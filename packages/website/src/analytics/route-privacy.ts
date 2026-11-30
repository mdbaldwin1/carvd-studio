import { matchRoutes } from "react-router-dom";

const privateRoutes = ["sign-in", "admin", "affiliate", "checkout"].map(
  (name) => ({
    path: "/" + name + "/*",
  }),
);

export function isProtectedPath(pathname: string) {
  return matchRoutes(privateRoutes, pathname) !== null;
}

export function hasReferral(url: { search: string; hash: string }) {
  return (
    new URLSearchParams(url.search).has("ref") ||
    new URLSearchParams(url.hash.slice(1)).has("ref")
  );
}

// Vendor callbacks may run after a history change, before document replacement.
export function publicMetric<T extends { url: string }>(event: T): T | null {
  const url = new URL(event.url, window.location.origin);
  return hasReferral(url) ||
    hasReferral(window.location) ||
    isProtectedPath(url.pathname) ||
    isProtectedPath(window.location.pathname)
    ? null
    : event;
}
