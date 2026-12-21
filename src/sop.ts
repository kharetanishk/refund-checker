/**
 * Chai Corner Café refund SOP (source of truth: "Cafe refund SOP.pdf").
 * Keep these rules and limits in sync with the SOP.
 */

export const SOP = {
  refundWindowDays: 7,
  managerApprovalThreshold: 500, // INR; strictly above this needs manager approval
} as const;

export type Decision = "APPROVE" | "REJECT" | "ASK_MANAGER";
export type PaymentMethod = "cash" | "upi";

export interface RefundRequest {
  daysSincePurchase: number;
  amount: number;
  billPresent: boolean;
  itemOpened: boolean;
  paymentMethod: PaymentMethod;
}

export interface RefundResult {
  decision: Decision;
  reasons: string[];
}

export function evaluateRefund(request: RefundRequest): RefundResult {
  const reasons: string[] = [];

  // Rule 1: refund only within 7 days of purchase.
  if (request.daysSincePurchase > SOP.refundWindowDays) {
    reasons.push(
      `Purchased ${request.daysSincePurchase} days ago; refunds are only allowed within ${SOP.refundWindowDays} days.`
    );
  }

  // Rule 2: customer must show the bill.
  if (!request.billPresent) {
    reasons.push("No bill was shown.");
  }

  // Rule 3: opened food or drink gets no refund.
  if (request.itemOpened) {
    reasons.push("The food/drink was opened.");
  }

  // Any of rules 1-3 fails -> REJECT (collect all failed reasons).
  if (reasons.length > 0) {
    return { decision: "REJECT", reasons };
  }

  // Rules 1-3 pass and amount is above ₹500 -> ASK_MANAGER.
  if (request.amount > SOP.managerApprovalThreshold) {
    return {
      decision: "ASK_MANAGER",
      reasons: [
        `Amount ₹${request.amount} is above ₹${SOP.managerApprovalThreshold}; manager approval required.`,
      ],
    };
  }

  // Otherwise -> APPROVE.
  return {
    decision: "APPROVE",
    reasons: [`All refund rules passed for ₹${request.amount}.`],
  };
}

export interface BillCheck {
  valid: boolean;
  reason: string;
}

// Bill number format: 2 capital letters + 5 digits whose sum is even, e.g. "CC24680".
export function checkBillNumber(raw: string): BillCheck {
  const bill = raw.trim();
  if (!/^[A-Z]{2}[0-9]{5}$/.test(bill)) {
    return {
      valid: false,
      reason: `"${bill}" is not a bill number: it must be 2 capital letters followed by 5 digits (e.g. CC24680).`,
    };
  }
  const sum = [...bill.slice(2)].reduce((total, d) => total + Number(d), 0);
  return sum % 2 === 0
    ? { valid: true, reason: `${bill} is a valid Chai Corner bill.` }
    : { valid: false, reason: `${bill} is not genuine: its digits add up to ${sum}, but a real bill's digits always add up to an even number.` };
}

export function formatDecision(request: RefundRequest, result: RefundResult): string {
  const rule = "=".repeat(52);
  const lines: string[] = [rule, "REFUND CHECK", rule, `Result : ${result.decision}`];

  if (result.reasons.length === 1) {
    lines.push(`Reason : ${result.reasons[0]}`);
  } else if (result.reasons.length > 1) {
    lines.push("Reasons:");
    result.reasons.forEach((reason, i) => {
      lines.push(`         ${i + 1}. ${reason}`);
    });
  }

  if (result.decision === "APPROVE") {
    lines.push(`Paid back via: ${request.paymentMethod} (original method)`);
  }

  lines.push(rule);
  return lines.join("\n");
}

export const SOP_TEXT = `Chai Corner Café - Customer Refund SOP
1. A refund is allowed only within 7 days of purchase.
2. The customer must show the bill.
3. Food or drink that has been opened gets no refund.
4. Refunds above ₹500 need manager approval.

Decision:
- If any of rules 1 to 3 fails: Reject.
- If rules 1 to 3 pass and the amount is above ₹500: Ask manager.
- Otherwise: Approve.

Refunds are paid back the same way the customer paid (cash or UPI).`;
