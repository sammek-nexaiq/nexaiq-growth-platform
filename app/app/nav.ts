import type { Membership, Role } from "@/lib/auth/roles";

/** Screens (BUILD_PACK §8) and the weakest role that sees each. Operator sees everything. */
export const NAV: { href: string; label: string; min: Role; operatorOnly?: boolean }[] = [
  { href: "/app", label: "Dashboard", min: "client_viewer" },
  { href: "/app/firms", label: "Firms", min: "client_viewer" },
  { href: "/app/review", label: "Review", min: "operator", operatorOnly: true },
  { href: "/app/outreach", label: "Outreach", min: "client_approver" },
  { href: "/app/intake", label: "Intake", min: "client_viewer" },
  { href: "/app/pipeline", label: "Pipeline", min: "client_viewer" },
  { href: "/app/radar", label: "Radar", min: "client_viewer" },
  { href: "/app/lessons", label: "Lessons", min: "client_approver" },
  { href: "/app/settings", label: "Settings", min: "client_admin" },
];

const RANK: Record<Role, number> = { client_viewer: 1, client_approver: 2, client_admin: 3, operator: 4 };

export function navFor(ms: Membership[]) {
  const best = Math.max(0, ...ms.map((m) => RANK[m.role]));
  return NAV.filter((n) => (n.operatorOnly ? best === RANK.operator : best >= RANK[n.min]));
}
