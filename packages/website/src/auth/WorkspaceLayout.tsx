import { NavLink, Outlet } from "react-router-dom";
import SignOutButton from "./SignOutButton";
import { buttonVariants } from "../components/ui/button";
import type { WorkspaceRole } from "./ProtectedRoute";

export default function WorkspaceLayout({
  role,
  title,
}: {
  role: WorkspaceRole;
  title: string;
}) {
  return (
    <div className="workspace">
      <title>{title + " | Carvd Studio"}</title>
      <a className="workspace-skip" href="#workspace-content">
        Skip to content
      </a>
      <header className="workspace-header">
        <img
          src="/branding/CarvdStudio-Horizontal-WHT.svg"
          alt="Carvd Studio"
          width="152"
          height="40"
        />
        <span>{title}</span>
        <SignOutButton />
      </header>
      <div className="workspace-body">
        <nav aria-label={title + " workspace"}>
          <NavLink
            end
            to={"/" + role}
            className={buttonVariants({ variant: "outline" })}
          >
            Overview
          </NavLink>
          {(role === "admin"
            ? [
                "Customers",
                "Licenses",
                "Affiliates",
                "Commissions",
                "Audit",
                "Security",
              ]
            : ["Program", "Sales", "Payouts"]
          ).map((label) => (
            <NavLink
              key={label}
              to={"/" + role + "/" + label.toLowerCase()}
              className={buttonVariants({ variant: "outline" })}
            >
              {label}
            </NavLink>
          ))}
        </nav>
        <main id="workspace-content" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
