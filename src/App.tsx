import React, { useEffect, useRef, useState } from "react";
import { Box, Static, Text, useApp, useInput, useStdout } from "ink";
import TextInput from "ink-text-input";
import Spinner from "ink-spinner";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  evaluateRefund,
  formatDecision,
  SOP,
  type RefundResult,
  type RefundRequest,
} from "./sop.js";
import {
  sendToGemini,
  parseDecision,
  stripDecisionBlock,
  getModelName,
  LANGUAGES,
  LANGUAGE_KEYS,
  type ChatMessage,
  type Language,
} from "./ai.js";
import { decisionJson, isEmail, sendDecisionMail } from "./mail.js";

const execFileAsync = promisify(execFile);

type ActionStatus =
  | { kind: "idle" }
  | { kind: "awaiting_email" }
  | { kind: "sending" }
  | { kind: "sent"; message: string }
  | { kind: "error"; message: string };

type Msg = {
  role: "user" | "assistant" | "system";
  text: string;
  // Set on the reply that carried a <DECISION> block; drawn as the coloured decision box.
  decision?: { request: RefundRequest; result: RefundResult };
  // Result of acting on the decision (reject message / email send).
  action?: ActionStatus;
};

const WELCOME: Msg = {
  role: "assistant",
  text:
    "Namaste! I'm Jelly, your Chai Corner refund buddy. I'll help you check if a refund can be approved.\n" +
    "To start, how many whole days ago was the purchase? (I’ll also need the amount, whether the bill was shown, whether the item was opened, and the original payment method: cash or UPI.)",
};

// Chai Corner's mascot. Plain ASCII so every terminal draws it the same width.
const JELLY = [
  "   .-''''''-.  ",
  "  /  ^    ^  \\ ",
  " | *  \\__/  * |",
  "  \\_/\\_/\\_/\\_/ ",
];
const JELLY_BLINK = "  /  -    -  \\ ";
const JELLY_WOBBLE = "  /\\_/\\_/\\_/\\_ ";
const JELLY_GAP = " ".repeat(15);

const TIPS = [
  "Tip: /language switches Jelly to Chapri or Baby mode 😎",
  "Tip: /reset starts a fresh refund check",
];

// Welcome intro timing, counted in animation ticks.
const TICK_MS = 80;
const TYPE_SPEED = 3; // greeting characters typed per tick
const GREETING_TICKS = 20; // the longest greeting (55 chars) is fully typed by now
const LINE_TICKS = 2; // then each remaining line appears 2 ticks after the last
const INTRO_TICKS = GREETING_TICKS + LINE_TICKS * 5;

// `tick` undefined = the finished still frame (the copy frozen into chat history).
function Welcome({ tick }: { tick?: number }) {
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const t = tick ?? Infinity;
  const animating = tick !== undefined;

  // Jelly bounces a row up and down, wobbles as it lands, and blinks every ~3s.
  const up = animating && t % 12 < 6;
  const jelly = [
    JELLY[0],
    animating && t % 40 >= 38 ? JELLY_BLINK : JELLY[1],
    JELLY[2],
    up ? JELLY_WOBBLE : JELLY[3],
  ];
  const jellyRows = !animating ? jelly : up ? [...jelly, JELLY_GAP] : [JELLY_GAP, ...jelly];

  // Typewriter greeting; "Jelly" keeps its colour while it types.
  let left = t * TYPE_SPEED;
  const segments: [string, boolean][] = [
    [`${greeting}! I'm `, false],
    ["Jelly", true],
    [", your chai-time refund buddy.", false],
  ];
  const greetingLine = segments.map(([text, isName], i) => {
    const shown = text.slice(0, Math.max(0, left));
    left -= text.length;
    return isName ? (
      <Text key={i} bold color="magenta">
        {shown}
      </Text>
    ) : (
      shown
    );
  });

  // The rest flows in one line at a time; blank rows hold the space so the box doesn't jump.
  const lines = [
    <Text>To start: how many whole days ago was the purchase?</Text>,
    <Text> </Text>,
    <Text>🧾 bill required  •  📦 not opened  •  ⏳ within {SOP.refundWindowDays} days</Text>,
    <Text>👔 &gt;₹{SOP.managerApprovalThreshold} needs manager  •  💸 refund via original method</Text>,
    <Text dimColor>Model: {getModelName()} • /language • /reset • /exit</Text>,
  ];

  return (
    <Box borderStyle="round" borderColor="green" paddingX={1} alignItems="center">
      <Box flexDirection="column" marginRight={2} flexShrink={0}>
        {jellyRows.map((line, i) => (
          <Text key={i} color="magenta">
            {line}
          </Text>
        ))}
      </Box>
      <Box flexDirection="column">
        <Text bold color="green">
          ☕ Chai Corner Café — Refund Desk
        </Text>
        <Text>
          {greetingLine}
          {left < 0 ? <Text color="magenta">▌</Text> : null}
        </Text>
        {lines.map((line, i) => (
          <React.Fragment key={i}>{t >= GREETING_TICKS + LINE_TICKS * (i + 1) ? line : <Text> </Text>}</React.Fragment>
        ))}
        {animating ? (
          <Text color="yellow">{t >= INTRO_TICKS ? TIPS[Math.floor(t / 50) % TIPS.length] : " "}</Text>
        ) : null}
      </Box>
    </Box>
  );
}

function DecisionView({
  request,
  result,
}: {
  request: RefundRequest;
  result: RefundResult;
}) {
  const color =
    result.decision === "APPROVE"
      ? "green"
      : result.decision === "REJECT"
        ? "red"
        : "yellow";

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={color} paddingX={1} marginTop={1}>
      <Text bold color={color}>
        SOP DECISION: {result.decision}
      </Text>
      {result.reasons.map((r, i) => (
        <Text key={i}>- {r}</Text>
      ))}
      {result.decision === "APPROVE" ? (
        <Text color="green">Pay back via: {request.paymentMethod.toUpperCase()} (original method)</Text>
      ) : null}
      {result.decision === "ASK_MANAGER" ? (
        <Text color="yellow">Next step: get manager approval (amount is above ₹{SOP.managerApprovalThreshold}).</Text>
      ) : null}
      {result.decision === "REJECT" ? (
        <Text color="red" bold>
          Your refund cannot be processed.
        </Text>
      ) : null}
    </Box>
  );
}

function MessageBubble({ msg }: { msg: Msg }) {
  if (msg.role === "system") {
    return (
      <Box marginTop={1}>
        <Text dimColor>{msg.text}</Text>
      </Box>
    );
  }
  const isUser = msg.role === "user";
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold color={isUser ? "cyan" : "magenta"}>
        {isUser ? "You" : "Jelly"}
      </Text>
      {msg.text ? <Text>{msg.text}</Text> : null}
      {msg.decision ? <DecisionView request={msg.decision.request} result={msg.decision.result} /> : null}
      {msg.action?.kind === "sending" ? (
        <Text color="green">
          <Spinner type="dots" /> <Text dimColor>Sending email...</Text>
        </Text>
      ) : null}
      {msg.action?.kind === "sent" ? <Text color="green">{msg.action.message}</Text> : null}
      {msg.action?.kind === "error" ? <Text color="red">Email error: {msg.action.message}</Text> : null}
    </Box>
  );
}

// Last rows of `text` that fit in `maxRows` terminal rows `cols` wide (roughly: Ink wraps on words).
function tailRows(text: string, cols: number, maxRows: number): string {
  const lines = text.split("\n");
  let used = 0;
  let start = lines.length;
  while (start > 0) {
    const rows = Math.max(1, Math.ceil(lines[start - 1].length / cols));
    if (used + rows > maxRows) break;
    used += rows;
    start--;
  }
  if (start === lines.length) return lines[lines.length - 1].slice(-cols * maxRows); // one huge line
  return (start > 0 ? "…\n" : "") + lines.slice(start).join("\n");
}

function buildDecisionPayload(request: RefundRequest, result: RefundResult) {
  return {
    decision: result.decision,
    reasons: result.reasons,
    request: {
      days_since_purchase: request.daysSincePurchase,
      amount_inr: request.amount,
      bill_present: request.billPresent,
      item_opened: request.itemOpened,
      payment_method: request.paymentMethod,
    },
  };
}

async function actOnDecision(
  request: RefundRequest,
  result: RefundResult,
  customerEmail?: string
): Promise<string> {
  const payload = JSON.stringify(buildDecisionPayload(request, result));
  const args = ["refund.py", "--act-on-json", payload];
  if (customerEmail) args.push("--customer-email", customerEmail);
  const { stdout } = await execFileAsync("python3", args, {
    cwd: process.cwd(),
    timeout: 60000,
    maxBuffer: 2 * 1024 * 1024,
  });
  // Pull the human-facing action line (last non-empty line) for the UI.
  const lines = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const meaningful = lines.filter((line) => !line.startsWith("{") && !line.startsWith("}") && line !== "DECISION_JSON:" && !line.startsWith('"'));
  return meaningful[meaningful.length - 1] || "Done.";
}

export default function App() {
  const { exit } = useApp();
  const [messages, setMessages] = useState<Msg[]>([WELCOME]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumped on /reset to remount <Static>, which only ever appends.
  const [session, setSession] = useState(0);
  const [language, setLanguage] = useState<Language>("english");
  // Highlighted row while the /language picker is open; null when closed.
  const [picker, setPicker] = useState<number | null>(null);
  // Reply text arriving over SSE; moved into `messages` once complete.
  const [streaming, setStreaming] = useState("");
  // When an APPROVE decision needs the customer's email.
  const [pendingEmail, setPendingEmail] = useState<{ request: RefundRequest; result: RefundResult } | null>(null);
  // Approved decision (JSON) waiting for the customer's email address; null when none.
  const [awaitingEmail, setAwaitingEmail] = useState<string | null>(null);
  // Decisions already emailed, so a repeated <DECISION> block can't send twice. Cleared on /reset.
  const mailed = useRef(new Set<string>());
  const { stdout } = useStdout();

  useInput((inputKey, key) => {
    if (key.ctrl && inputKey === "c") {
      exit();
    }
  });

  // Welcome animation clock; runs only while nothing but the welcome is on screen.
  const live = messages.length === 1;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!live) return;
    setTick(0);
    const timer = setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => clearInterval(timer);
  }, [live, session]);

  const pickLanguage = (lang: Language) => {
    setLanguage(lang);
    setPicker(null);
    setMessages((prev) => [...prev, { role: "assistant", text: LANGUAGES[lang].hello }]);
  };

  useInput(
    (inputKey, key) => {
      if (picker === null) return;
      const n = LANGUAGE_KEYS.length;
      if (key.escape) setPicker(null);
      else if (key.upArrow) setPicker((picker + n - 1) % n);
      else if (key.downArrow) setPicker((picker + 1) % n);
      else if (key.return) pickLanguage(LANGUAGE_KEYS[picker]);
      else if (/^[1-9]$/.test(inputKey) && Number(inputKey) <= n) pickLanguage(LANGUAGE_KEYS[Number(inputKey) - 1]);
    },
    { isActive: picker !== null }
  );

  // Status lines use the "system" role, which is never sent to Gemini (keeps customer emails private).
  const note = (text: string) => setMessages((prev) => [...prev, { role: "system", text }]);

  const sendMail = async (json: string, customerEmail?: string) => {
    try {
      const status = await sendDecisionMail(json, customerEmail);
      mailed.current.add(json);
      setAwaitingEmail(null);
      note(`✉ ${status}`);
    } catch (e) {
      note(
        `✉ Email NOT sent: ${e instanceof Error ? e.message : String(e)}\n` +
          (customerEmail
            ? "Enter the customer's email to try again, or /skip."
            : "Please contact the manager directly.")
      );
    }
  };

  const submitCustomerEmail = async (email: string) => {
    if (!pendingEmail) return;
    const { request, result } = pendingEmail;
    const trimmed = email.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmed)) {
      setError("Please enter a valid email address (e.g. name@example.com).");
      return;
    }
    setError(null);
    setMessages((prev) => [...prev, { role: "user", text: trimmed }]);
    setMessages((prev) => [
      ...prev,
      { role: "assistant", text: "Sending your refund confirmation...", action: { kind: "sending" } },
    ]);
    setBusy(true);
    try {
      const message = await actOnDecision(request, result, trimmed);
      setMessages((prev) => {
        const next = [...prev];
        // attach status to the last assistant action message
        for (let i = next.length - 1; i >= 0; i--) {
          if (next[i].role === "assistant" && next[i].action?.kind === "sending") {
            next[i] = { ...next[i], text: "", action: { kind: "sent", message } };
            break;
          }
        }
        return next;
      });
      setPendingEmail(null);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setMessages((prev) => {
        const next = [...prev];
        for (let i = next.length - 1; i >= 0; i--) {
          if (next[i].role === "assistant" && next[i].action?.kind === "sending") {
            next[i] = { ...next[i], text: "", action: { kind: "error", message: msg } };
            break;
          }
        }
        return next;
      });
      setPendingEmail(null);
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (value: string) => {
    const trimmed = value.trim();
    if (!trimmed || busy) return;

    if (pendingEmail) {
      setInput("");
      await submitCustomerEmail(trimmed);
      return;
    }

    if (trimmed.toLowerCase() === "/exit" || trimmed.toLowerCase() === "exit" || trimmed.toLowerCase() === "quit") {
      exit();
      return;
    }

    if (trimmed.toLowerCase() === "/language") {
      setPicker(LANGUAGE_KEYS.indexOf(language));
      setInput("");
      return;
    }

    if (trimmed.toLowerCase() === "/reset") {
      setMessages([WELCOME]);
      setSession((n) => n + 1);
      setError(null);
      setInput("");
      setAwaitingEmail(null);
      mailed.current.clear();
      return;
    }

    if (awaitingEmail) {
      setInput("");
      if (trimmed.toLowerCase() === "/skip") {
        setAwaitingEmail(null);
        note("Skipped: no confirmation email sent.");
      } else if (!isEmail(trimmed)) {
        note("Please enter a valid email address (e.g. name@example.com), or /skip.");
      } else {
        setBusy(true);
        await sendMail(awaitingEmail, trimmed);
        setBusy(false);
      }
      return;
    }

    const userMsg: Msg = { role: "user", text: trimmed };
    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    setInput("");
    setBusy(true);
    setError(null);

    try {
      // Build history including the new user message.
      const history: ChatMessage[] = [];
      let welcomed = false;
      for (const m of nextMessages) {
        if (m.role === "assistant") {
          // include welcome only once
          if (m.text === WELCOME.text) {
            if (welcomed) continue;
            welcomed = true;
          }
          // The model sees the official decision it triggered, not just its own words.
          const text = m.decision
            ? `${m.text}\n\nOfficial SOP decision (computed by the rules):\n${formatDecision(m.decision.request, m.decision.result)}`
            : m.text;
          history.push({ role: "model", text });
        } else if (m.role === "user") {
          history.push({ role: "user", text: m.text });
        }
      }

      const reply = await sendToGemini(history, language, setStreaming);
      const parsed = parseDecision(reply);
      const visible = stripDecisionBlock(reply);

      if (parsed) {
        const decision = { request: parsed.request, result: evaluateRefund(parsed.request) };
        setMessages((prev) => [...prev, { role: "assistant", text: visible, decision }]);
        const json = decisionJson(decision.request, decision.result);
        if (decision.result.decision !== "REJECT" && mailed.current.has(json)) {
          note("Email already sent for these details. Use /reset for a new refund.");
        } else if (decision.result.decision === "ASK_MANAGER") {
          await sendMail(json);
        } else if (decision.result.decision === "APPROVE") {
          setAwaitingEmail(json);
          note("Enter the customer's email to send the confirmation, or /skip.");
        }
      } else {
        setMessages((prev) => [...prev, { role: "assistant", text: visible || reply }]);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const status = (e as { status?: number }).status;
      const overloaded = status === 429 || status === 503;
      setError(overloaded ? `Gemini ${status}: the model is overloaded (already retried 3 times).` : msg);
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: overloaded
            ? "Gemini is too busy right now, even after a few retries. Please send your message again in a minute, or set GEMINI_MODEL in .env to another model."
            : "I couldn't reach the AI right now. " +
              (msg.includes("GEMINI_API_KEY")
                ? "Please make sure GEMINI_API_KEY is set in your .env file."
                : "Check your internet connection / API key and try again."),
        },
      ]);
    } finally {
      setBusy(false);
      setStreaming("");
    }
  };

  // Hide the <DECISION> block while it streams in: whole, unclosed, or a half-sent tag.
  const streamingVisible = stripDecisionBlock(streaming)
    .replace(/<DECISION>[\s\S]*$/i, "")
    .replace(/<\/?[A-Za-z]*$/, "")
    .trim();

  // Header + history go in <Static>: printed once, never redrawn. The live area
  // below MUST stay shorter than the window: once it reaches the window height,
  // Ink wipes and reprints the whole screen every frame (the blinking) and loses
  // its line count (the chat jumping to the top). So the decision box lives in
  // history, a streaming reply shows only the tail that fits, and the welcome
  // (box only, ~14 rows) animates here until the chat starts, then freezes into
  // <Static>. The WELCOME message itself is never drawn: the box asks its question,
  // and the text stays in the model's history.
  // ponytail: a window under ~16 rows still blinks during the intro.
  const staticItems: (Msg | "header")[] = live ? [] : ["header", ...messages.slice(1)];
  // Rows left for a streaming reply after its label, the spinner, margins and slack.
  const streamRows = Math.max(3, (stdout.rows ?? 24) - 8);
  const streamCols = Math.max(20, (stdout.columns ?? 80) - 4);

  return (
    <>
      <Static key={session} items={staticItems}>
        {(item, i) => (
          <Box key={i} flexDirection="column" paddingX={1} marginTop={item === "header" ? 1 : 0}>
            {item === "header" ? (
              <Welcome />
            ) : (
              <MessageBubble msg={item} />
            )}
          </Box>
        )}
      </Static>

    <Box flexDirection="column" paddingX={1} paddingBottom={1}>
      {live ? (
        <Box marginTop={1}>
          <Welcome tick={tick} />
        </Box>
      ) : null}

      {streamingVisible ? (
        <MessageBubble msg={{ role: "assistant", text: tailRows(streamingVisible, streamCols, streamRows) }} />
      ) : null}

      {error ? (
        <Box marginTop={1}>
          <Text color="red">Error: {error}</Text>
        </Box>
      ) : null}

      <Box marginTop={1}>
        {picker !== null ? (
          <Box flexDirection="column">
            <Text bold>Pick Jelly's language (↑/↓ or 1-{LANGUAGE_KEYS.length}, Enter to choose, Esc to cancel):</Text>
            {LANGUAGE_KEYS.map((lang, i) => (
              <Text key={lang} color={i === picker ? "magenta" : undefined}>
                {i === picker ? "> " : "  "}
                {i + 1}. {LANGUAGES[lang].label}
                {lang === language ? " (current)" : ""}
              </Text>
            ))}
          </Box>
        ) : busy ? (
          <Text color="green">
            <Spinner type="dots" /> <Text dimColor>{streamingVisible ? "Jelly is typing..." : "Jelly is brewing an answer..."}</Text>
          </Text>
        ) : (
          <Box>
            <Text color="cyan" bold>
              &gt;{" "}
            </Text>
            <TextInput
              value={input}
              onChange={setInput}
              onSubmit={handleSubmit}
              placeholder={
                awaitingEmail ? "Customer email... (or /skip)" : "Type your answer... (or /language, /reset, /exit)"
              }
            />
          </Box>
        )}
      </Box>
    </Box>
    </>
  );
}
