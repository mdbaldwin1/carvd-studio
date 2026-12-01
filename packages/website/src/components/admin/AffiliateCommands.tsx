import {
  createContext,
  useContext,
  useRef,
  useState,
  useLayoutEffect,
  useId,
  type ReactNode,
} from "react";
import {
  supportRequest,
  errorMessage,
  type SupportPath,
} from "../../api/admin";
import { ApiError } from "../../api/request";
import { Button } from "../ui/button";

import { cycleDialogFocus } from "./dialog-focus";

type Values = Record<string, string | number | boolean>;
interface Command {
  label: string;
  path: SupportPath;
  values: Values;
  subject: string;
  description?: string;
}
const Commands = createContext<((command: Command) => void) | null>(null);
const labels: Record<string, string> = {
  email: "Invitation email",
  rateBps: "Rate (basis points)",
  windowDays: "Attribution window (days)",
  status: "Membership status",
  operation: "Code operation",
  createCustomer: "Create customer",
  customerId: "Customer ID",
  purchaseId: "Purchase ID",
  decision: "Review decision",
  currency: "Currency",
  amountMinor: "Signed amount (minor units)",
  reason: "Correction reason",
  expectedMinor: "Amount (minor units)",
  batchId: "Batch ID",
  reference: "External reference",
  paidOn: "Payment date",
  method: "Payment method",
  coupon: "Coupon ID",
  note: "Private note",
};
function Confirmation({
  command,
  close,
}: {
  command: Command;
  close: (message?: string, refresh?: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    active = useRef<AbortController | null>(null),
    key = useRef<string | null>(null);
  const [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [conflict, setConflict] = useState(false),
    [blocked, setBlocked] = useState(false);
  const title = useId();
  useLayoutEffect(() => {
    const el = dialog.current!,
      trigger = document.activeElement;
    el.showModal();
    return () => {
      active.current?.abort();
      el.close();
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus();
    };
  }, []);
  const dismiss = () => close(undefined, Boolean(key.current));
  async function submit() {
    if (active.current || blocked) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError("");
    const timer = window.setTimeout(() => {
      controller.abort();
      active.current = null;
      setPending(false);
      setError(errorMessage(undefined, true));
    }, 30_000);
    try {
      key.current ??= window.crypto.randomUUID();
      const result = await supportRequest<{
        resultId?: string;
        invitationId?: string;
      }>(
        command.path,
        {
          method: "POST",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": key.current,
          },
          body: JSON.stringify({ confirm: true, ...command.values }),
        },
        true,
      );
      if (controller.signal.aborted) return;
      const receipt =
        command.path === "/v1/admin/affiliate-invitations"
          ? result.invitationId
          : result.resultId;
      if (typeof receipt !== "string" || !receipt) throw new Error();
      close(command.label + " confirmed. Reference " + receipt + ".", true);
    } catch (err) {
      if (controller.signal.aborted) return;
      const reconcile = err instanceof ApiError && err.reconciliationPending;
      setConflict(reconcile);
      setBlocked(
        err instanceof ApiError &&
          [400, 401, 403, 404, 409].includes(err.status),
      );
      setError(
        reconcile
          ? "Refund or dispute reconciliation is pending. Refresh the balances after reconciliation, then retry the reservation."
          : errorMessage(err, true),
      );
    } finally {
      window.clearTimeout(timer);
      if (!controller.signal.aborted) {
        active.current = null;
        setPending(false);
      }
    }
  }
  return (
    <dialog
      className="support-dialog"
      ref={dialog}
      onKeyDown={cycleDialogFocus}
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) dismiss();
      }}
    >
      <h2 id={title}>{command.label}</h2>
      <p>{command.subject}</p>
      {command.description && <p>{command.description}</p>}
      <dl className="support-fields">
        {Object.entries(command.values).map(([field, value]) => (
          <div key={field}>
            <dt>{labels[field]}</dt>
            <dd>{String(value)}</dd>
          </div>
        ))}
      </dl>
      {error && <p role="alert">{error}</p>}
      <div className="support-buttons">
        <Button
          variant="outline"
          autoFocus
          disabled={pending}
          onClick={dismiss}
        >
          {conflict ? "Refresh balances" : blocked ? "Close" : "Cancel"}
        </Button>
        {!blocked && (
          <Button disabled={pending} onClick={() => void submit()}>
            {pending ? "Working…" : "Confirm"}
          </Button>
        )}
      </div>
    </dialog>
  );
}
export function AffiliateCommands({
  children,
}: {
  children: (revision: number) => ReactNode;
}) {
  const [command, setCommand] = useState<Command | null>(null),
    [revision, setRevision] = useState(0),
    [notice, setNotice] = useState("");
  return (
    <Commands.Provider
      value={(selection) => {
        setNotice("");
        setCommand(selection);
      }}
    >
      {notice && <p role="status">{notice}</p>}
      {children(revision)}
      {command && (
        <Confirmation
          command={command}
          close={(message, refresh) => {
            setCommand(null);
            if (message) setNotice(message);
            if (refresh) setRevision((n) => n + 1);
          }}
        />
      )}
    </Commands.Provider>
  );
}
export function CommandForm({
  label,
  path,
  subject,
  description,
  values,
  children,
  disabled = false,
}: {
  label: string;
  path: SupportPath;
  subject: string;
  description?: string;
  values?: Values | ((fields: FormData) => Values);
  children?: ReactNode;
  disabled?: boolean;
}) {
  const select = useContext(Commands);
  return (
    <form
      className={children ? "support-search" : "affiliate-action"}
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled)
          select?.({
            label,
            path,
            subject,
            description,
            values:
              typeof values === "function"
                ? values(new FormData(event.currentTarget))
                : (values ?? {}),
          });
      }}
    >
      {children}
      <Button type="submit" variant="outline" disabled={disabled}>
        {label}
      </Button>
    </form>
  );
}
