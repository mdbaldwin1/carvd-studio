import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type FormEvent,
} from "react";
import { flushSync } from "react-dom";
import { ApiError } from "../../api/request";
import {
  errorMessage,
  supportRequest,
  type SupportPath,
} from "../../api/admin";
import { Button } from "../ui/button";
import KeyRevealDialog from "./KeyRevealDialog";
import { signOutStartedEvent } from "../../auth/SignOutButton";

const commands = {
  email: {
    label: "Reveal email",
    route: (id: string) => `customers/${id}/reveal-email`,
  },
  key: { label: "Reveal key", route: (id: string) => `licenses/${id}/reveal` },
  resend: {
    label: "Resend license",
    route: (id: string) => `licenses/${id}/resend`,
  },
  replace: {
    label: "Replace license",
    route: (id: string) => `licenses/${id}/replace`,
  },
  revoke: {
    label: "Revoke license",
    route: (id: string) => `licenses/${id}/revoke`,
  },
  limit: {
    label: "Change activation limit",
    route: (id: string) => `licenses/${id}/activation-limit`,
  },
  deactivate: {
    label: "Deactivate device",
    route: (id: string) => `devices/${id}/deactivate`,
  },
  issue: {
    label: "Issue complimentary license",
    route: (id: string) => `customers/${id}/licenses`,
  },
};
export type ActionKind = keyof typeof commands;
export interface Action {
  kind: ActionKind;
  id: string;
  subject: string;
  activationLimit?: number;
}
export function ActionButton({
  action,
  onSelect,
}: {
  action: Action;
  onSelect: (action: Action) => void;
}) {
  return (
    <Button size="sm" variant="outline" onClick={() => onSelect(action)}>
      {commands[action.kind].label}
    </Button>
  );
}
// Read only the fields specified by the selected command's response.
function readReceipt(
  action: Action,
  result: Record<string, unknown>,
  limit: number,
): string {
  switch (action.kind) {
    case "email":
    case "key": {
      const value = result[action.kind];
      if (typeof value === "string" && value.length) return value;
      break;
    }
    case "issue":
      if (typeof result.licenseId === "string" && result.licenseId)
        return "Complimentary license issued. License ID " + result.licenseId;
      break;
    case "replace":
      if (
        typeof result.licenseId === "string" &&
        result.licenseId &&
        result.offlineCertificatesRemainValid === true
      )
        return "Replacement issued. Successor license ID " + result.licenseId;
      break;
    case "revoke":
      if (
        result.licenseId === action.id &&
        result.status === "revoked" &&
        result.offlineCertificatesRemainValid === true
      )
        return "License revoked.";
      break;
    case "resend":
      if (typeof result.deliveryId === "string" && result.deliveryId)
        return "Delivery queued. Delivery ID " + result.deliveryId;
      break;
    case "deactivate":
      if (result.deviceId === action.id && result.deactivated === true)
        return "Device deactivated.";
      break;
    case "limit":
      if (result.licenseId === action.id && result.activationLimit === limit)
        return "Activation limit changed to " + limit + ".";
      break;
  }
  throw new Error("Unrecognized support response");
}

function cycleFocus(event: KeyboardEvent<HTMLDialogElement>) {
  if (event.key !== "Tab") return;
  const controls = event.currentTarget.querySelectorAll<HTMLElement>(
    "button:enabled, input:enabled",
  );
  const first = controls[0],
    last = controls[controls.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export default function ConfirmAdminAction({
  action,
  onFinish,
}: {
  action: Action;
  onFinish: (notice?: string, refresh?: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const completed = useRef(false);
  const idempotency = useRef<string | null>(null);
  const [value, setValue] = useState<string>();
  const [limit, setLimit] = useState(String(action.activationLimit ?? 1));
  const [pending, setPending] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState("");
  const { kind } = action;
  const command = commands[kind];
  const withLimit = kind === "limit" || kind === "issue";
  const close = useCallback(
    () =>
      onFinish(undefined, completed.current || idempotency.current !== null),
    [onFinish],
  );
  useLayoutEffect(() => {
    const element = dialog.current!;
    const trigger = document.activeElement;
    element.showModal();
    const dismiss = () => flushSync(close);
    // Route loads can suspend while the previous screen is still mounted.
    const followLink = (event: MouseEvent) => {
      if (
        event.target instanceof window.Element &&
        event.target.closest("a[href]")
      )
        dismiss();
    };
    document.addEventListener("click", followLink, true);
    window.addEventListener("popstate", dismiss);
    window.addEventListener("pagehide", dismiss);
    window.addEventListener(signOutStartedEvent, dismiss);
    return () => {
      request.current?.abort();
      document.removeEventListener("click", followLink, true);
      window.removeEventListener("popstate", dismiss);
      window.removeEventListener("pagehide", dismiss);
      window.removeEventListener(signOutStartedEvent, dismiss);
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus();
    };
  }, [close]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || blocked || completed.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setAttempted(true);
    setError("");
    const timer = window.setTimeout(() => {
      if (controller.signal.aborted) return;
      controller.abort();
      request.current = null;
      setPending(false);
      setError(errorMessage(undefined, true));
    }, 30_000);
    try {
      idempotency.current ??= window.crypto.randomUUID();
      const path: SupportPath = `/v1/admin/${command.route(encodeURIComponent(action.id))}`;
      const result = await supportRequest<Record<string, unknown>>(
        path,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotency.current,
          },
          signal: controller.signal,
          body: JSON.stringify({
            confirm: true,
            ...(withLimit ? { activationLimit: Number(limit) } : {}),
          }),
        },
        true,
      );
      if (controller.signal.aborted) return;
      const message = readReceipt(action, result, Number(limit));
      completed.current = true;
      if (kind === "key" || kind === "email") setValue(message);
      else onFinish(message, true);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(errorMessage(err, true));
      setBlocked(
        err instanceof ApiError &&
          [400, 401, 403, 404, 409].includes(err.status),
      );
    } finally {
      window.clearTimeout(timer);
      if (!controller.signal.aborted) {
        request.current = null;
        setPending(false);
      }
    }
  }
  return (
    <dialog
      className="support-dialog"
      ref={dialog}
      onKeyDown={cycleFocus}
      aria-labelledby="support-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending || kind === "email" || kind === "key") close();
      }}
    >
      <h2 id="support-dialog-title">{command.label}</h2>
      {value !== undefined ? (
        <KeyRevealDialog value={value} onClose={close} />
      ) : (
        <form onSubmit={submit}>
          <p>{action.subject}</p>
          {(kind === "replace" || kind === "revoke") && (
            <p>
              Already-issued perpetual offline certificates remain valid and
              cannot be remotely erased.
            </p>
          )}
          {kind === "replace" && (
            <p>
              The current license will be revoked and a successor will be
              issued.
            </p>
          )}
          {kind === "resend" && (
            <p>Queue a license delivery to the customer’s recorded email.</p>
          )}
          {kind === "issue" && (
            <p>Grant this customer a complimentary perpetual license.</p>
          )}
          {kind === "deactivate" && (
            <p>Release the activation slot used by this device.</p>
          )}
          {(kind === "key" || kind === "email") && (
            <p>
              Confirm to view this private value for 30 seconds. This access is
              audited.
            </p>
          )}
          {withLimit && (
            <label>
              Activation limit
              <input
                type="number"
                min={1}
                max={2147483647}
                step={1}
                required
                disabled={attempted}
                value={limit}
                onChange={(event) => setLimit(event.target.value)}
              />
            </label>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="support-buttons">
            <Button
              type="button"
              variant="outline"
              autoFocus
              disabled={pending && kind !== "email" && kind !== "key"}
              onClick={close}
            >
              {blocked ? "Close" : "Cancel"}
            </Button>
            {!blocked && (
              <Button type="submit" disabled={pending}>
                {pending ? "Working…" : "Confirm"}
              </Button>
            )}
          </div>
        </form>
      )}
    </dialog>
  );
}
