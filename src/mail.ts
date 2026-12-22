import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { RefundRequest, RefundResult } from "./sop.js";

const REFUND_PY = fileURLToPath(new URL("../refund.py", import.meta.url));

export const isEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

/** Decision JSON in the shape `refund.py --act-on-json` expects. */
export function decisionJson(request: RefundRequest, result: RefundResult): string {
  return JSON.stringify({
    decision: result.decision,
    reasons: result.reasons,
    request: {
      days_since_purchase: request.daysSincePurchase,
      amount_inr: request.amount,
      bill_present: request.billPresent,
      item_opened: request.itemOpened,
      payment_method: request.paymentMethod,
    },
  });
}

/** Let refund.py send the email. Resolves to its status line; rejects with its error text. */
export function sendDecisionMail(json: string, customerEmail?: string): Promise<string> {
  const args = [REFUND_PY, `--act-on-json=${json}`];
  if (customerEmail) args.push(`--customer-email=${customerEmail}`);
  return new Promise((resolve, reject) => {
    execFile("python3", args, { timeout: 45_000 }, (err, stdout, stderr) => {
      // Not err.message: it repeats the whole command line, customer email included.
      if (err) reject(new Error(stderr.trim().split("\n").pop() || `refund.py failed (${err.code ?? "timed out"})`));
      else resolve(stdout.trim().split("\n").pop() ?? "");
    });
  });
}
