# AGENTS.md

Guidance for AI coding agents working in this repository.

## Project overview

Chai Corner Café refund eligibility checker: a single-file Python CLI that applies
the SOP rules to decide whether a customer refund should be **approved**,
**rejected**, or escalated to a **manager**. Staff can answer questions in the
terminal or pass flags for scripted use.

## Files

- `refund.py` — the entire application: SOP constants, data models, rule
  evaluation, and the CLI entry point.
- `Cafe refund SOP.pdf` — the source of truth for the business rules. Read it
  before changing any rule or limit.

## Running

Python 3.10+ required. No third-party dependencies (standard library only).

Run with **no arguments** to be asked each question in the terminal:

```bash
python3 refund.py
```

Questions: number of whole days since purchase, amount in INR, bill shown
(`y/n`, default `n`), item opened (`y/n`, default `n`), and original payment
method (`cash`/`upi`). No calendar dates are entered. Invalid answers are
re-asked; Ctrl-C cancels.

Or pass flags for scripted use:

```bash
python3 refund.py --days-since-purchase 8 --amount 600 \
  --bill-present --payment-method upi
```

Flags:

- `--days-since-purchase` — whole days since purchase (more than 7 is rejected)
- `--amount` — refund amount in INR
- `--bill-present` — flag: customer showed the bill
- `--opened` — flag: the food/drink was opened
- `--payment-method` — `cash` or `upi`
- `--customer-email` — customer email (used when the decision is APPROVE)
- `--act-on-json` — act on a decision JSON payload (for agent/scripted handoff)

Both modes print the same decision report, emit a `DECISION_JSON` block, then
act on the decision:

- `REJECT` — prints the rejection message to the screen.
- `APPROVE` — asks for the customer's email (or uses `--customer-email`) and
  sends a confirmation via Resend.
- `ASK_MANAGER` — emails the manager (`MANAGER_MAIL` from `.env`) via Resend.

Email config is read from `.env` / environment: `RESEND_API_KEY`, `SENDER_MAIL`,
`MANAGER_MAIL`.

## Business rules (from the SOP)

1. Refund only within 7 days of purchase (`REFUND_WINDOW_DAYS`); the elapsed
   time is supplied as a whole number of days, and more than 7 is rejected.
2. The customer must show the bill.
3. Opened food or drink gets no refund.
4. Amount above ₹500 needs manager approval
   (`MANAGER_APPROVAL_THRESHOLD`; strictly above, so exactly ₹500 is approved).

Decision order:

- Any of rules 1–3 fails → `REJECT` (collect all failed reasons).
- Rules 1–3 pass and amount > ₹500 → `ASK_MANAGER`.
- Otherwise → `APPROVE`.

Approved refunds are paid back using the original payment method (cash or UPI).

## Conventions

- Keep everything in `refund.py`; do not add modules or dependencies unless
  explicitly asked.
- Keep SOP limits in named constants at the top of the file.
- Model elapsed time as an integer `days_since_purchase`; do not parse or store
  calendar dates.
- Keep rule evaluation in a pure function (`evaluate_refund`) returning a
  `RefundResult` with reasons; no printing or I/O inside the rules.
- Keep all prompting in the CLI (`collect_request_interactively` and its helpers);
  never prompt from library code or rule evaluation.
- Keep output rendering in `format_decision()`; the rules return data only.
- Use type hints, `Enum`s for fixed choices, and frozen `dataclass`es for data.
- Keep the module docstring in sync with the SOP when rules change.

## Before finishing a change

1. Recheck `Cafe refund SOP.pdf` if the change touches rule logic.
2. Run `python3 -m py_compile refund.py`.
3. Exercise all three outcomes with example CLI calls (approve, reject, and
   manager approval), including the ₹500 boundary and the 7-day boundary.
4. Check interactive mode by piping answers to `python3 refund.py`, including
   an invalid answer to confirm it re-asks.
