import { matchRoutes } from "react-router-dom";

const privateRoutes = ["sign-in", "admin", "affiliate", "checkout"].map(
  (name) => ({
    path: "/" + name + "/*",
  }),
);

export function isProtectedPath(pathname: string) {
  return matchRoutes(privateRoutes, pathname) !== null;
}

// Vendor callbacks may run after a history change, before document replacement.
export function publicMetric<T extends { url: string }>(event: T): T | null {
  const url = new URL(event.url, window.location.origin);
  return isProtectedPath(url.pathname) ||
    isProtectedPath(window.location.pathname)
    ? null
    : event;
}
