"""Customer refund eligibility checker for Chai Corner Café.

This module implements the rules in ``Cafe refund SOP.pdf``:

1. A refund is allowed only within 7 days of purchase.
2. The customer must show the bill.
3. Opened food or drink gets no refund.
4. Refunds above ₹500 need manager approval.

Decision order:
    * Any of rules 1-3 fails -> REJECT
    * Rules 1-3 pass and amount > ₹500 -> ASK_MANAGER
    * Otherwise -> APPROVE

Approved refunds are paid back using the customer's original payment method
(cash or UPI).

The elapsed time is entered as a whole number of days since purchase - no
calendar dates are needed. Run ``python3 refund.py`` to answer the questions
interactively, or pass CLI flags for scripted use (see ``--help``).
"""

from __future__ import annotations

import argparse
import sys
from dataclasses import dataclass
from enum import Enum

# --- SOP configuration -----------------------------------------------------

REFUND_WINDOW_DAYS = 7
MANAGER_APPROVAL_THRESHOLD = 500.0  # INR; strictly above this needs approval


# --- Domain model ----------------------------------------------------------

class Decision(str, Enum):
    """Possible outcomes of a refund evaluation."""

    APPROVE = "APPROVE"
    REJECT = "REJECT"
    ASK_MANAGER = "ASK_MANAGER"


class PaymentMethod(str, Enum):
    """Payment methods the café can refund to."""

    CASH = "cash"
    UPI = "upi"


@dataclass(frozen=True)
class RefundRequest:
    """Everything needed to evaluate a customer's refund request."""

    days_since_purchase: int
    amount: float
    bill_present: bool
    item_opened: bool
    payment_method: PaymentMethod

    def __post_init__(self) -> None:
        if self.days_since_purchase < 0:
            raise ValueError("Days since purchase cannot be negative.")
        if self.amount < 0:
            raise ValueError("Refund amount cannot be negative.")


@dataclass(frozen=True)
class RefundResult:
    """A decision together with the reasons behind it."""

    decision: Decision
    reasons: tuple[str, ...]


# --- Rules -----------------------------------------------------------------

def evaluate_refund(request: RefundRequest) -> RefundResult:
    """Apply the SOP rules to ``request`` and return the decision + reasons.

    Rules 1-3 are hard gates: failing any one of them means REJECT. Only when
    all three pass does the amount matter for a manager escalation.
    """
    reasons: list[str] = []

    if request.days_since_purchase > REFUND_WINDOW_DAYS:
        reasons.append(
            f"Purchased {request.days_since_purchase} days ago; refunds are only "
            f"allowed within {REFUND_WINDOW_DAYS} days."
        )

    if not request.bill_present:
        reasons.append("No bill was shown.")

    if request.item_opened:
        reasons.append("The food/drink was opened.")

    if reasons:
        return RefundResult(Decision.REJECT, tuple(reasons))

    if request.amount > MANAGER_APPROVAL_THRESHOLD:
        return RefundResult(
            Decision.ASK_MANAGER,
            (
                f"Amount ₹{request.amount:g} is above ₹{MANAGER_APPROVAL_THRESHOLD:g}; "
                "manager approval required.",
            ),
        )

    return RefundResult(
        Decision.APPROVE,
        (f"All refund rules passed for ₹{request.amount:g}.",),
    )


# --- Presentation ----------------------------------------------------------

def format_decision(request: RefundRequest, result: RefundResult) -> str:
    """Render the outcome as a short, readable report for staff."""
    rule = "=" * 52
    lines = [rule, "REFUND CHECK", rule, f"Result : {result.decision.value}"]

    if len(result.reasons) == 1:
        lines.append(f"Reason : {result.reasons[0]}")
    elif result.reasons:
        lines.append("Reasons:")
        lines.extend(
            f"         {number}. {reason}"
            for number, reason in enumerate(result.reasons, 1)
        )

    if result.decision is Decision.APPROVE:
        lines.append(f"Paid back via: {request.payment_method.value} (original method)")

    lines.append(rule)
    return "\n".join(lines)


# --- Interactive input (CLI only) ------------------------------------------

def _prompt(label: str) -> str:
    """Ask for one value, re-asking until an answer is given."""
    while True:
        try:
            answer = input(f"{label}: ").strip()
        except EOFError as exc:
            raise SystemExit("No input available. Use --help for CLI options.") from exc
        if answer:
            return answer
        print("  Please enter a value.")


def _prompt_days() -> int:
    label = f"Days since purchase (refund window: {REFUND_WINDOW_DAYS} days)"
    while True:
        try:
            days = int(_prompt(label))
        except ValueError:
            print("  Enter a whole number, e.g. 3 or 8.")
            continue
        if days < 0:
            print("  Days cannot be negative.")
            continue
        return days


def _prompt_amount() -> float:
    while True:
        try:
            amount = float(_prompt("Refund amount (INR)"))
        except ValueError:
            print("  Enter a number, e.g. 250 or 600.")
            continue
        if amount < 0:
            print("  Amount cannot be negative.")
            continue
        return amount


def _prompt_yes_no(label: str) -> bool:
    while True:
        answer = _prompt(f"{label} (y/n) [n]").lower()
        if answer in {"y", "yes", "n", "no", ""}:
            return answer in {"y", "yes"}
        print("  Answer y or n.")


def _prompt_payment_method() -> PaymentMethod:
    choices = ", ".join(method.value for method in PaymentMethod)
    while True:
        raw = _prompt(f"Original payment method ({choices})").lower()
        try:
            return PaymentMethod(raw)
        except ValueError:
            print(f"  Choose one of: {choices}.")


def collect_request_interactively() -> RefundRequest:
    """Ask the staff member for each SOP input and build a request."""
    print("Chai Corner Café - refund check")
    print("Answer these questions to check the refund.\n")
    days_since_purchase = _prompt_days()
    amount = _prompt_amount()
    bill_present = _prompt_yes_no("Did the customer show the bill?")
    item_opened = _prompt_yes_no("Was the food or drink opened?")
    payment_method = _prompt_payment_method()
    return RefundRequest(
        days_since_purchase=days_since_purchase,
        amount=amount,
        bill_present=bill_present,
        item_opened=item_opened,
        payment_method=payment_method,
    )


# --- CLI -------------------------------------------------------------------

def build_parser() -> argparse.ArgumentParser:
    """Build the command-line argument parser for scripted use."""
    parser = argparse.ArgumentParser(
        description=(
            "Check whether a café refund should be approved, rejected, "
            "or escalated to a manager. Run with no arguments for questions."
        ),
    )
    parser.add_argument(
        "--days-since-purchase",
        type=int,
        required=True,
        metavar="DAYS",
        help=f"Whole days since purchase (refund window: {REFUND_WINDOW_DAYS} days).",
    )
    parser.add_argument(
        "--amount",
        type=float,
        required=True,
        metavar="INR",
        help="Refund amount in rupees.",
    )
    parser.add_argument(
        "--bill-present",
        action="store_true",
        help="Customer showed the bill.",
    )
    parser.add_argument(
        "--opened",
        action="store_true",
        help="The food/drink was opened.",
    )
    parser.add_argument(
        "--payment-method",
        type=PaymentMethod,
        choices=[method.value for method in PaymentMethod],
        required=True,
        help="Original payment method (refund goes back the same way).",
    )
    return parser


def main() -> None:
    """Ask questions when run bare; otherwise read CLI flags."""
    if len(sys.argv) == 1:
        try:
            request = collect_request_interactively()
        except KeyboardInterrupt:
            print("\nCancelled.")
            return
    else:
        args = build_parser().parse_args()
        request = RefundRequest(
            days_since_purchase=args.days_since_purchase,
            amount=args.amount,
            bill_present=args.bill_present,
            item_opened=args.opened,
            payment_method=args.payment_method,
        )

    print()
    print(format_decision(request, evaluate_refund(request)))


if __name__ == "__main__":
    main()
