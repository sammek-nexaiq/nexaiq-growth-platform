import { describe, expect, it } from "vitest";
import { can, isOperator, roleFor, type Membership } from "@/lib/auth/roles";

const A = "11111111-1111-1111-1111-111111111111";
const B = "22222222-2222-2222-2222-222222222222";

describe("roles", () => {
  const operator: Membership[] = [{ tenant_id: null, role: "operator" }];
  const approverA: Membership[] = [{ tenant_id: A, role: "client_approver" }];

  it("operator sees every tenant", () => {
    expect(isOperator(operator)).toBe(true);
    expect(roleFor(operator, A)).toBe("operator");
    expect(can(operator, B, "client_admin")).toBe(true);
  });

  it("client roles are tenant-scoped", () => {
    expect(roleFor(approverA, A)).toBe("client_approver");
    expect(roleFor(approverA, B)).toBeNull();
    expect(can(approverA, B, "client_viewer")).toBe(false);
  });

  it("ranks roles", () => {
    expect(can(approverA, A, "client_viewer")).toBe(true);
    expect(can(approverA, A, "client_approver")).toBe(true);
    expect(can(approverA, A, "client_admin")).toBe(false);
    expect(isOperator(approverA)).toBe(false);
  });
});
