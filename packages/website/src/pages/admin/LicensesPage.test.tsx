import { expect, it, vi } from "vitest";
import { act, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  cid,
  lid,
  license,
  fetchMock,
  open,
  page,
  response,
  dialogFor,
  confirm,
} from "./support-test-helpers";
it("opens the customer from a masked license, hiding an unavailable suffix", async () => {
  fetchMock.mockResolvedValueOnce(
    response(page([license, { ...license, id: cid, keyLastFour: null }])),
  );
  open("/admin/licenses");
  expect(await screen.findByText(/••••.*9XZ1/)).toBeVisible();
  expect(screen.getByText(/suffix unavailable/i)).toBeVisible();
  expect(
    screen.getAllByRole("link", { name: /view customer/i })[0],
  ).toHaveAttribute("href", "/admin/customers/" + cid);
});
it("reuses the confirmed command and key after an ambiguous failure and refreshes the license list", async () => {
  open("/admin/licenses");
  const dialog = await dialogFor("Change activation limit");
  fireEvent.change(dialog.getByLabelText("Activation limit"), {
    target: { value: "7" },
  });
  fetchMock
    .mockRejectedValueOnce(new Error("private diagnostic"))
    .mockResolvedValueOnce(response({ licenseId: lid, activationLimit: 7 }));
  confirm(dialog);
  await dialog.findByRole("alert");
  expect(dialog.getByLabelText("Activation limit")).toBeDisabled();
  confirm(dialog);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const posts = fetchMock.mock.calls.filter(
    ([, opts]) => opts.method === "POST",
  );
  expect(posts).toHaveLength(2);
  expect(posts[0][0]).toBe("/v1/admin/licenses/" + lid + "/activation-limit");
  expect(posts[0][1].body).toEqual(
    JSON.stringify({ confirm: true, activationLimit: 7 }),
  );
  const key = new window.Headers(posts[0][1].headers).get("Idempotency-Key");
  expect(key).toBeTruthy();
  expect(new window.Headers(posts[1][1].headers).get("Idempotency-Key")).toBe(
    key,
  );
});
it("handles a refused command without confirming success or replaying a reveal", async () => {
  open("/admin/licenses");
  const dialog = await dialogFor("Reveal key");
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 409 }));
  confirm(dialog);
  expect(await dialog.findByRole("alert")).toHaveTextContent(
    /conflict|already/i,
  );
  expect(dialog.queryByRole("button", { name: "Confirm" })).toBeNull();
});
it("blocks duplicate clicks while a command is pending and explains rate limiting", async () => {
  open("/admin/licenses");
  const dialog = await dialogFor("Resend license");
  let deliver!: (r: Response) => void;
  fetchMock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        deliver = resolve;
      }),
  );
  confirm(dialog);
  expect(
    dialog.getByRole("button", { name: /confirm|working/i }),
  ).toBeDisabled();
  await act(async () => deliver(new Response(null, { status: 429 })));
  expect(await dialog.findByRole("alert")).toHaveTextContent(/wait|too many/i);
  fireEvent.click(dialog.getByRole("button", { name: /cancel|close/i }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("requires the API receipt before reporting a successful resend", async () => {
  open("/admin/licenses");
  const dialog = await dialogFor("Resend license");
  fetchMock.mockResolvedValueOnce(response({}));
  confirm(dialog);
  expect(await dialog.findByRole("alert")).toHaveTextContent(
    /could not be confirmed/i,
  );
  expect(screen.queryByText(/delivery queued/i)).toBeNull();
});

it("makes an unanswered command retryable with its original idempotency key", async () => {
  open("/admin/licenses");
  const dialog = await dialogFor("Resend license");
  fetchMock.mockImplementationOnce(
    (_path, opts) =>
      new Promise((_resolve, reject) => {
        opts.signal?.addEventListener(
          "abort",
          () => reject(new Error("aborted")),
          { once: true },
        );
      }),
  );
  vi.useFakeTimers();
  confirm(dialog);
  await act(async () => {
    vi.advanceTimersByTime(31000);
  });
  expect(dialog.getByRole("alert")).toHaveTextContent(
    /could not be confirmed/i,
  );
  const first = fetchMock.mock.calls.at(-1)![1];
  fetchMock.mockResolvedValueOnce(response({ deliveryId: cid }));
  await act(async () => confirm(dialog));
  const posts = fetchMock.mock.calls.filter(
    ([, opts]) => opts.method === "POST",
  );
  expect(new window.Headers(posts[1][1].headers).get("Idempotency-Key")).toBe(
    new window.Headers(first.headers).get("Idempotency-Key"),
  );
});

it("closes the license workspace when a sensitive command reports revoked access", async () => {
  open("/admin/licenses");
  const dialog = await dialogFor("Reveal key");
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
  confirm(dialog);
  expect(
    await screen.findByRole("heading", {
      name: "Administrator session unavailable",
    }),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Reveal key" })).toBeNull();
  expect(screen.queryByRole("navigation")).toBeNull();
});
