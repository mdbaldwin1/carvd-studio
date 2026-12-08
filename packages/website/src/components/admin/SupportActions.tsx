import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import ConfirmAdminAction, { type Action } from "./ConfirmAdminAction";

interface Controls {
  select: (action: Action) => void;
  revision: number;
  auditRevision: number;
}
export default function SupportActions({
  children,
}: {
  children: (controls: Controls) => ReactNode;
}) {
  const [action, setAction] = useState<Action>();
  const [notice, setNotice] = useState("");
  const noticeElement = useRef<ComponentRef<"p">>(null);
  useLayoutEffect(() => {
    if (notice) noticeElement.current?.focus();
  }, [notice]);
  const [revision, setRevision] = useState(0);
  const [auditRevision, setAuditRevision] = useState(0);
  const kind = action?.kind;
  const finish = useCallback(
    (message?: string, refresh = false) => {
      setAction(undefined);
      setNotice(message ?? "");
      if (refresh) {
        setAuditRevision((n) => n + 1);
        if (kind !== "email" && kind !== "key") setRevision((n) => n + 1);
      }
    },
    [kind],
  );
  function select(value: Action) {
    setNotice("");
    setAction(value);
  }
  return (
    <>
      {notice && (
        <p
          ref={noticeElement}
          tabIndex={-1}
          role="status"
          className="support-notice"
        >
          {notice}
        </p>
      )}
      {children({ select, revision, auditRevision })}
      {action && <ConfirmAdminAction action={action} onFinish={finish} />}
    </>
  );
}
