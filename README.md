# Chai Corner Café Refund Checker

This app tells café staff if a customer can get a refund.
You answer a few questions, and it gives the answer.

This is a sample solution for an assignment. Read it to understand the idea,
then try to build your own.

## Refund rules

1. The purchase must be 7 days old or less.
2. The customer must show the bill.
3. The food or drink must not be opened.
4. If the amount is more than ₹500, the manager must approve it.

## Possible answers

| Answer | Meaning | What happens |
| --- | --- | --- |
| `APPROVE` | Refund is allowed | The customer gets an email |
| `REJECT` | Refund is not allowed | A message shows on the screen |
| `ASK_MANAGER` | Manager must decide | The manager gets an email |

## How it works

1. You chat with the bot. The AI (Gemini) asks for 5 facts: days since purchase,
   amount, bill shown or not, item opened or not, and payment method.
2. When the AI has all 5 facts, it writes them in a fixed format called a
   `<DECISION>` block.
3. Normal code reads that block and checks the refund rules.
4. The code shows the answer and sends an email if needed.

**Main idea:** the AI only collects the facts. The code makes the decision.
AI can make mistakes, but code follows the rules the same way every time.

## Files

Read them in this order:

| File | What it does |
| --- | --- |
| `src/sop.ts` | The refund rules for the chatbot |
| `src/ai.ts` | Talks to Gemini and tells it how to behave |
| `src/App.tsx` | The chat screen in the terminal |
| `src/mail.ts` | Asks `refund.py` to send the email |
| `refund.py` | Sends emails. Also works alone, with its own copy of the rules |

## What you need

- Node.js 20 or newer
- Python 3.10 or newer
- A [Gemini API key](https://aistudio.google.com/apikey) (for the chatbot)
- A [Resend API key](https://resend.com/api-keys) (for sending emails)

## Setup

**1. Download the code**

```bash
git clone https://github.com/kharetanishk/refund-checker.git
cd refund-checker
npm install
```

**2. Make a file named `.env` in the project folder**

Copy this and put in your own values:

```env
GEMINI_API_KEY=your_gemini_key_here
RESEND_API_KEY=re_your_resend_key_here
SENDER_MAIL=refunds@yourdomain.com
MANAGER_MAIL=manager@example.com
```

| Name | What it is |
| --- | --- |
| `GEMINI_API_KEY` | Key for the chatbot |
| `RESEND_API_KEY` | Key for sending emails |
| `SENDER_MAIL` | Emails are sent from this address. Its domain must be verified in Resend |
| `MANAGER_MAIL` | The manager's email address |

Keep your `.env` file private. Never upload it to GitHub.

## Run the chatbot

```bash
npm start
```

Chat commands:

- `/language` - change how the bot talks
- `/reset` - start a new refund check
- `/skip` - do not send the customer email
- `/exit` - close the app

## Run without the chatbot

This way does not need a Gemini key:

```bash
python3 refund.py
```

Or give all the answers in one line:

```bash
python3 refund.py --days-since-purchase 2 --amount 300 --bill-present \
  --payment-method upi --customer-email customer@example.com
```

Note: this sends a real email if the refund is approved or needs the manager.
