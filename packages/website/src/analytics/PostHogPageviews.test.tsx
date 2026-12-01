import { render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PostHogPageviews } from "./PostHogPageviews";
import { websiteAnalytics } from "./analytics";

vi.mock("./analytics", () => ({
  initializeWebsiteAnalytics: vi.fn(),
  websiteAnalytics: { capture: vi.fn() },
}));

describe("PostHogPageviews", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("ignores a protected URL even when a public pageview effect was pending", async () => {
    window.history.replaceState({}, "", "/sign-in?token=opaque");
    render(
      <MemoryRouter initialEntries={["/pricing"]}>
        <PostHogPageviews />
      </MemoryRouter>,
    );
    expect(websiteAnalytics.capture).not.toHaveBeenCalled();
  });

  it("captures a pageview with only the public route pathname", async () => {
    window.history.replaceState({}, "", "/pricing?annual=true");

    render(
      <MemoryRouter initialEntries={["/pricing?annual=true"]}>
        <Routes>
          <Route path="*" element={<PostHogPageviews />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(websiteAnalytics.capture).toHaveBeenCalledWith("$pageview", {
        $current_url: window.location.origin + "/pricing",
      });
    });
  });
});
