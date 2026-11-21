"use client";

import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { ChartColumn, ShieldCheck } from "lucide-react";

export function AdminNav({ inAdmin }: { inAdmin: boolean }) {
  const segment = useSelectedLayoutSegment();
  const analytics = segment === "analytics";
  return (
    <>
      {[
        {
          href: "/admin",
          label: "Admin review",
          active: inAdmin && !analytics,
          Icon: ShieldCheck,
        },
        {
          href: "/admin/analytics",
          label: "Analytics",
          active: inAdmin && analytics,
          Icon: ChartColumn,
        },
      ].map(({ href, label, active, Icon }) => (
        <Link
          key={href}
          className={`nav-link ${active ? "active" : ""}`}
          href={href}
          aria-current={active ? "page" : undefined}
          title={label}
        >
          <Icon size={16} aria-hidden="true" /> {label}
        </Link>
      ))}
    </>
  );
}
