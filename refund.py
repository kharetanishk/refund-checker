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
interactively, pass CLI flags for scripted use, or pass ``--json`` with a JSON
object (useful for agent/scripted flows) (see ``--help``).

After the decision is made the code acts on it:
    * REJECT      -> prints the rejection message to the screen.
    * APPROVE     -> asks for the customer's email and sends a confirmation.
    * ASK_MANAGER -> emails the manager (MANAGER_MAIL from .env).

Email is sent via Resend (RESEND_API_KEY / SENDER_MAIL from .env). A decision
can also be passed in as JSON with ``--act-on-json`` so an agent can hand the
decision to this code directly.
"""

from __future__ import annotations

import argparse
import json
import os
import urllib.error
import urllib.request
from dataclasses import dataclass
from enum import Enum
from pathlib import Path

# --- SOP configuration -----------------------------------------------------

REFUND_WINDOW_DAYS = 7
MANAGER_APPROVAL_THRESHOLD = 500.0  # INR; strictly above this needs approval

ENV_PATH = Path(__file__).with_name(".env")
RESEND_API_URL = "https://api.resend.com/emails"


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


# --- Structured output -----------------------------------------------------

def request_details(request: RefundRequest) -> dict[str, object]:
    """JSON-serializable view of the request."""
    return {
        "days_since_purchase": request.days_since_purchase,
        "amount_inr": request.amount,
        "bill_present": request.bill_present,
        "item_opened": request.item_opened,
        "payment_method": request.payment_method.value,
    }


def decision_payload(request: RefundRequest, result: RefundResult) -> dict[str, object]:
    """Structured decision payload passed around by the code/agent."""
    return {
        "decision": result.decision.value,
        "reasons": list(result.reasons),
        "request": request_details(request),
    }


def parse_decision_payload(raw: str) -> dict[str, object]:
    """Parse and validate a decision JSON payload (from an agent or --act-on-json)."""
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise SystemExit(f"Invalid decision JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise SystemExit("Decision JSON must be an object.")

    decision = data.get("decision")
    valid = {item.value for item in Decision}
    if decision not in valid:
        raise SystemExit(
            f"Decision JSON 'decision' must be one of: {', '.join(sorted(valid))}."
        )

    reasons = data.get("reasons", [])
    if not isinstance(reasons, list) or not all(isinstance(item, str) for item in reasons):
        raise SystemExit("Decision JSON 'reasons' must be a list of strings.")

    request = data.get("request", {})
    if not isinstance(request, dict):
        raise SystemExit("Decision JSON 'request' must be an object.")

    # Normalize to a known shape so handlers can rely on it.
    return {
        "decision": decision,
        "reasons": reasons,
        "request": request,
    }


# --- Presentation ----------------------------------------------------------

def format_decision(request: RefundRequest, result: RefundResult) -> str:
    """Render the outcome as a short, readable report for staff."""
    rule = "=" * 52
    lines = [rule, "REFUND CHECK", rule, f"Result : {result.decision.value}"]

    if result.decision is Decision.REJECT:
        lines.append("Message: Your refund cannot be processed.")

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


# --- Email / action handling -----------------------------------------------

def load_env(path: Path = ENV_PATH) -> dict[str, str]:
    """Load a simple KEY=VALUE .env file. Real env vars take precedence."""
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        if key:
            values[key] = value.strip().strip('"').strip("'")
    # Existing environment variables win over .env values.
    for key in ("RESEND_API_KEY", "SENDER_MAIL", "MANAGER_MAIL"):
        env_value = os.environ.get(key)
        if env_value:
            values[key] = env_value
    return values


def _require_env(values: dict[str, str], key: str) -> str:
    value = values.get(key, "").strip()
    if not value:
        raise SystemExit(f"Missing {key}. Set it in {ENV_PATH.name} or the environment.")
    return value


def _format_request_details(request: dict[str, object]) -> str:
    if not request:
        return "  (no request details provided)"
    amount = request.get("amount_inr", request.get("amount", "n/a"))
    payment = request.get("payment_method", "n/a")
    return "\n".join(
        [
            f"  Days since purchase : {request.get('days_since_purchase', 'n/a')}",
            f"  Amount (INR)        : {amount}",
            f"  Bill shown          : {request.get('bill_present', 'n/a')}",
            f"  Item opened         : {request.get('item_opened', 'n/a')}",
            f"  Payment method      : {payment}",
        ]
    )


def _format_reasons(reasons: list[str]) -> str:
    if not reasons:
        return "  - (none)"
    return "\n".join(f"  - {reason}" for reason in reasons)


def build_email(
    decision: str, request: dict[str, object], reasons: list[str], recipient: str
) -> tuple[str, str]:
    """Return (subject, body) for the decision email."""
    details = _format_request_details(request)
    reason_block = _format_reasons(reasons)
    if decision == Decision.APPROVE.value:
        subject = "Chai Corner Café - Refund processed"
        body = (
            "Your refund got successfully processed.\n\n"
            "Refund details:\n"
            f"{details}\n\n"
            "Decision reasons:\n"
            f"{reason_block}\n"
        )
        return subject, body

    # ASK_MANAGER
    subject = "Chai Corner Café - Refund query needs manager attention"
    body = (
        "Please handle this refund query.\n\n"
        "Request details:\n"
        f"{details}\n\n"
        "Reasons:\n"
        f"{reason_block}\n"
    )
    return subject, body


def send_email(to_email: str, subject: str, body: str, env: dict[str, str]) -> dict[str, object]:
    """Send an email via the Resend API. Returns the API response JSON."""
    api_key = _require_env(env, "RESEND_API_KEY")
    sender = _require_env(env, "SENDER_MAIL")

    payload = json.dumps(
        {"from": sender, "to": [to_email], "subject": subject, "text": body}
    ).encode("utf-8")
    req = urllib.request.Request(
        RESEND_API_URL,
        data=payload,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "chai-corner-refund-cli/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            raw = response.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise SystemExit(f"Resend API error ({exc.code}): {detail}") from exc
    except urllib.error.URLError as exc:
        raise SystemExit(f"Could not reach Resend API: {exc.reason}") from exc

    try:
        parsed = json.loads(raw) if raw else {}
    except json.JSONDecodeError:
        parsed = {"raw": raw}
    return parsed if isinstance(parsed, dict) else {"raw": parsed}


def _prompt_email() -> str:
    """Ask for the customer's email address (CLI input)."""
    while True:
        try:
            value = input("Customer email address: ").strip()
        except EOFError as exc:
            raise SystemExit("No email provided.") from exc
        # Basic sanity check; Resend will do the real validation.
        if "@" in value and "." in value.split("@")[-1]:
            return value
        print("  Please enter a valid email address (e.g. name@example.com).")


def handle_decision(
    payload: dict[str, object],
    *,
    customer_email: str | None = None,
    env: dict[str, str] | None = None,
) -> None:
    """Act on a decision JSON payload.

    - REJECT      : print the rejection message to the screen.
    - APPROVE     : ask for (or use) customer email and send confirmation.
    - ASK_MANAGER : email the manager from .env.
    """
    decision = str(payload["decision"])
    reasons = [str(item) for item in payload.get("reasons", [])]  # type: ignore[arg-type]
    request = payload.get("request", {})
    request_dict = request if isinstance(request, dict) else {}
    env_values = env if env is not None else load_env()

    if decision == Decision.REJECT.value:
        print("Your refund cannot be processed.")
        return

    if decision == Decision.APPROVE.value:
        recipient = customer_email or _prompt_email()
        subject, body = build_email(decision, request_dict, reasons, recipient)
        send_email(recipient, subject, body, env_values)
        print(f"Approval email sent to {recipient}.")
        return

    if decision == Decision.ASK_MANAGER.value:
        recipient = _require_env(env_values, "MANAGER_MAIL")
        subject, body = build_email(decision, request_dict, reasons, recipient)
        send_email(recipient, subject, body, env_values)
        print(f"Manager notified at {recipient}.")
        return

    raise SystemExit(f"Unknown decision: {decision}")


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


def request_from_json(raw: str) -> RefundRequest:
    """Build a RefundRequest from a JSON object.

    Expected keys: days_since_purchase, amount, bill_present, item_opened,
    payment_method.
    """
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise SystemExit(f"Invalid JSON for --json: {exc}") from exc
    if not isinstance(data, dict):
        raise SystemExit("--json must be a JSON object.")

    required = {
        "days_since_purchase",
        "amount",
        "bill_present",
        "item_opened",
        "payment_method",
    }
    missing = sorted(required - set(data))
    if missing:
        raise SystemExit(f"--json is missing required keys: {', '.join(missing)}")

    try:
        payment_method = PaymentMethod(str(data["payment_method"]).lower())
    except ValueError as exc:
        choices = ", ".join(method.value for method in PaymentMethod)
        raise SystemExit(f"Invalid payment_method. Choose one of: {choices}.") from exc

    try:
        return RefundRequest(
            days_since_purchase=int(data["days_since_purchase"]),
            amount=float(data["amount"]),
            bill_present=bool(data["bill_present"]),
            item_opened=bool(data["item_opened"]),
            payment_method=payment_method,
        )
    except (TypeError, ValueError) as exc:
        raise SystemExit(f"Invalid --json values: {exc}") from exc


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
        "--json",
        metavar="JSON",
        help=(
            "JSON object with request details (keys: days_since_purchase, amount, "
            "bill_present, item_opened, payment_method). "
            "When provided, other request flags are ignored."
        ),
    )
    parser.add_argument(
        "--act-on-json",
        metavar="JSON",
        help=(
            "Act on a decision JSON payload (as printed under DECISION_JSON). "
            "This lets an agent pass the decision to the code; the code handles "
            "printing/rejection or sending the appropriate email."
        ),
    )
    parser.add_argument(
        "--customer-email",
        metavar="EMAIL",
        help="Customer email address (used when the decision is APPROVE).",
    )
    parser.add_argument(
        "--days-since-purchase",
        type=int,
        metavar="DAYS",
        help=f"Whole days since purchase (refund window: {REFUND_WINDOW_DAYS} days).",
    )
    parser.add_argument(
        "--amount",
        type=float,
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
        help="Original payment method (refund goes back the same way).",
    )
    return parser


def _request_from_args(args: argparse.Namespace) -> RefundRequest:
    if args.json:
        return request_from_json(args.json)

    missing = [
        name
        for name, value in (
            ("--days-since-purchase", args.days_since_purchase),
            ("--amount", args.amount),
            ("--payment-method", args.payment_method),
        )
        if value is None
    ]
    if missing:
        raise SystemExit(
            "Missing required arguments: " + ", ".join(missing) + ". "
            "Run with no arguments for interactive mode, or pass --json."
        )

    return RefundRequest(
        days_since_purchase=args.days_since_purchase,
        amount=args.amount,
        bill_present=args.bill_present,
        item_opened=args.opened,
        payment_method=args.payment_method,
    )


def main() -> None:
    """Ask questions when run bare; otherwise read CLI flags / JSON.

    The decision is always emitted as JSON (DECISION_JSON) so an agent/caller
    can pass it to code. The code then acts on the decision: reject prints the
    message, approve emails the customer, ask-manager emails the manager.
    """
    args = build_parser().parse_args()

    # Agent/code path: act directly on a decision JSON payload.
    if args.act_on_json:
        payload = parse_decision_payload(args.act_on_json)
        print("DECISION_JSON:")
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        print()
        handle_decision(payload, customer_email=args.customer_email)
        return

    has_request = any(
        value is not None and value is not False
        for value in (
            args.json,
            args.days_since_purchase,
            args.amount,
            args.payment_method,
            args.bill_present,
            args.opened,
        )
    )

    if has_request:
        request = _request_from_args(args)
    else:
        try:
            request = collect_request_interactively()
        except KeyboardInterrupt:
            print("\nCancelled.")
            return

    result = evaluate_refund(request)
    payload = decision_payload(request, result)

    print()
    print(format_decision(request, result))

    # Emit the decision as JSON so an agent/caller can consume it directly.
    print()
    print("DECISION_JSON:")
    print(json.dumps(payload, ensure_ascii=False, indent=2))

    # Act on the decision (print reject / email customer / email manager).
    print()
    handle_decision(payload, customer_email=args.customer_email)


if __name__ == "__main__":
    main()
