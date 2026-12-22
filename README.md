# Chai Corner Café Refund Checker

This app tells café staff if a customer can get a refund.
You answer a few questions, and it gives the answer.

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
