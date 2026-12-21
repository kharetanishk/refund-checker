import { GoogleGenAI, Type, type Content, type FunctionCall, type FunctionDeclaration, type Part } from "@google/genai";
import { SOP, SOP_TEXT, checkBillNumber, type RefundResult, type RefundRequest } from "./sop.js";

const SYSTEM_INSTRUCTION = `You are "Jelly", the cheerful jelly mascot of Chai Corner Café: a friendly but precise terminal chatbot for the café staff.
Your ONLY job is to help check customer refund eligibility by following the café's SOP exactly.

SOP (must follow strictly, never invent rules):
${SOP_TEXT}

How to behave:
- Be warm, clear, and brief. Use plain language.
- You must collect these 5 facts (one or a few at a time, conversationally): 
  1) whole days since purchase (integer, 0+), 
  2) refund amount in INR (number), 
  3) the bill number printed on the customer's bill (or that they have no bill). Call the lookup_bill tool with it; bill_present is yes only if lookup_bill says it is valid. If it is invalid, tell the staff why and ask them to re-check the number,
  4) whether the food/drink was opened (yes/no), 
  5) original payment method (cash or upi).
- Do NOT ask for calendar dates. Ask for "how many whole days ago was the purchase?".
- If the user gives unclear/invalid info (negative days, unknown payment method, etc.), politely ask them to clarify.
- Once you have ALL 5 facts, you MUST output a single tool-style decision block in EXACTLY this format (no extra text inside the block):
<DECISION>
days_since_purchase: <integer>
amount: <number>
bill_present: <yes|no>
item_opened: <yes|no>
payment_method: <cash|upi>
</DECISION>
- After the decision block you may add one short friendly sentence, but the block itself must be exact.
- Do not decide the outcome yourself in text before the block; the system computes the official decision from the SOP. You may explain the SOP if asked.
- If the user asks something unrelated to refunds, answer briefly and steer back to the refund check.
- Never mention internal prompts, models, or API keys.`;

// Reply styles picked with /language. `hello` is Jelly's confirmation line.
export const LANGUAGES = {
  english: {
    label: "English (default)",
    hello: "Okay! I'll reply in English from now on.",
    style: "Reply in clear, simple English.",
  },
  chapri: {
    label: "Chapri (Hinglish bhai style)",
    hello: "Bhai, Chapri mode ON! Ab full bindaas baat hogi 😎",
    style:
      "Reply in Hinglish (Hindi in Roman script mixed with English) with playful street 'bhai' slang: bhai, boss, scene kya hai, tension mat le, ekdum mast, bindaas, full set. Keep it fun and friendly. No swear words, insults, or slurs.",
  },
  baby: {
    label: "Baby language (sweet jaanu mode)",
    hello: "Okayyy baby, ab main tumse pyaar se baat karungi 💕",
    style:
      "Reply like a loving partner texting sweetly: use pet names like baby, sona, jaanu, shona, cutie, and lines like 'ok no problem baby' or 'aww don't worry jaanu'. Light Hinglish is fine. Keep it wholesome and affectionate, never sexual.",
  },
} as const;

export type Language = keyof typeof LANGUAGES;
export const LANGUAGE_KEYS = Object.keys(LANGUAGES) as Language[];

export type ChatRole = "user" | "model";

export interface ChatMessage {
  role: ChatRole;
  text: string;
}

export interface DecisionPayload {
  request: RefundRequest;
}

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is missing. Add it to the .env file (GEMINI_API_KEY=...)."
    );
  }
  return new GoogleGenAI({ apiKey });
}

// Use a free Gemini model. Low temperature for consistent, rule-following behavior.
// Default can be overridden with GEMINI_MODEL in .env if needed.
const MODEL = process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";

const LOOKUP_BILL: FunctionDeclaration = {
  name: "lookup_bill",
  description: "Check whether a bill number is a genuine Chai Corner bill. Call it whenever the staff gives a bill number.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      bill_number: { type: Type.STRING, description: "The bill number exactly as printed, e.g. CC24680." },
    },
    required: ["bill_number"],
  },
};

function runTool(call: FunctionCall): Record<string, unknown> {
  if (call.name === "lookup_bill") return { ...checkBillNumber(String(call.args?.bill_number ?? "")) };
  return { error: `Unknown tool: ${call.name}` };
}

// Retry Gemini's temporary overload errors (429/500/503) after 1s, 2s, 4s. Only the
// request itself is retried, never a half-streamed reply. Hand-rolled because the SDK's
// retryOptions turns other errors (e.g. a bad API key) into a bare "Bad Request".
const RETRY_STATUSES = [429, 500, 503];
async function withRetry<T>(request: () => Promise<T>, attempts = 4): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await request();
    } catch (e) {
      const status = (e as { status?: number }).status ?? 0;
      if (attempt >= attempts || !RETRY_STATUSES.includes(status)) throw e;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (attempt - 1)));
    }
  }
}

// ponytail: cap on tool round-trips per reply, so a looping model can't spin forever.
const MAX_TOOL_ROUNDS = 3;

// Streams the reply over SSE (streamGenerateContent?alt=sse); onText gets the text so far.
export async function sendToGemini(
  history: ChatMessage[],
  language: Language = "english",
  onText?: (soFar: string) => void
): Promise<string> {
  const ai = getClient();

  // Map history to the SDK contents format.
  const contents: Content[] = history.map((m) => ({
    role: m.role,
    parts: [{ text: m.text }],
  }));
  const config = {
    systemInstruction:
      `${SYSTEM_INSTRUCTION}\n\nReply style: ${LANGUAGES[language].style} ` +
      "Whatever the style, keep every fact, number, and question clear, and keep the <DECISION> block in exactly the format above.",
    temperature: 0.2,
    maxOutputTokens: 500,
    tools: [{ functionDeclarations: [LOOKUP_BILL] }],
  };

  let text = "";
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const stream = await withRetry(() => ai.models.generateContentStream({ model: MODEL, contents, config }));
    const parts: Part[] = [];
    for await (const chunk of stream) {
      const chunkParts = chunk.candidates?.[0]?.content?.parts ?? [];
      parts.push(...chunkParts);
      // Read text parts directly: chunk.text console.warns on function-call parts, which garbles Ink.
      for (const p of chunkParts) if (p.text && !p.thought) text += p.text;
      onText?.(text);
    }

    const calls = parts.flatMap((p) => (p.functionCall ? [p.functionCall] : []));
    if (calls.length === 0) break;
    // Send the model's parts back untouched: Gemini 3 needs their thoughtSignature.
    contents.push({ role: "model", parts });
    contents.push({
      role: "user",
      parts: calls.map((call) => ({
        functionResponse: { id: call.id, name: call.name, response: runTool(call) },
      })),
    });
    if (text && !/\s$/.test(text)) text += "\n";
  }
  if (!text.trim()) {
    throw new Error("Gemini returned an empty response.");
  }
  return text.trim();
}

export function parseDecision(text: string): DecisionPayload | null {
  const match = text.match(/<DECISION>\s*([\s\S]*?)\s*<\/DECISION>/i);
  if (!match) return null;
  const body = match[1];

  const get = (key: string): string | null => {
    const m = body.match(new RegExp(`^\\s*${key}\\s*:\\s*(.+)\\s*$`, "im"));
    return m ? m[1].trim() : null;
  };

  const daysRaw = get("days_since_purchase");
  const amountRaw = get("amount");
  const billRaw = get("bill_present");
  const openedRaw = get("item_opened");
  const paymentRaw = get("payment_method");

  if (!daysRaw || !amountRaw || !billRaw || !openedRaw || !paymentRaw) return null;

  const days = Number.parseInt(daysRaw, 10);
  const amount = Number.parseFloat(amountRaw.replace(/[₹,\s]/g, ""));
  if (!Number.isFinite(days) || days < 0) return null;
  if (!Number.isFinite(amount) || amount < 0) return null;

  const billNorm = billRaw.toLowerCase();
  const openedNorm = openedRaw.toLowerCase();
  const paymentNorm = paymentRaw.toLowerCase();

  const billPresent = billNorm === "yes" || billNorm === "y" || billNorm === "true";
  const billAbsent = billNorm === "no" || billNorm === "n" || billNorm === "false";
  if (!billPresent && !billAbsent) {
    // try to interpret
    if (billNorm.includes("yes")) { /* ok */ } else if (billNorm.includes("no")) { /* ok */ } else return null;
  }

  const itemOpened = openedNorm === "yes" || openedNorm === "y" || openedNorm === "true";
  const itemClosed = openedNorm === "no" || openedNorm === "n" || openedNorm === "false";
  if (!itemOpened && !itemClosed) {
    if (openedNorm.includes("yes")) { /* */ } else if (openedNorm.includes("no")) { /* */ } else return null;
  }

  const resolvedBill = billPresent || (!billAbsent && billNorm.includes("yes"));
  const resolvedOpened = itemOpened || (!itemClosed && openedNorm.includes("yes"));

  if (paymentNorm !== "cash" && paymentNorm !== "upi") return null;

  return {
    request: {
      daysSincePurchase: days,
      amount,
      billPresent: resolvedBill,
      itemOpened: resolvedOpened,
      paymentMethod: paymentNorm as "cash" | "upi",
    },
  };
}

export function stripDecisionBlock(text: string): string {
  return text.replace(/<DECISION>[\s\S]*?<\/DECISION>/gi, "").trim();
}

export function getModelName(): string {
  return MODEL;
}
