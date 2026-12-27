import {
  parseUserMessage,
  ParseResult,
  ParsedFinancialQueryIntent,
  FinancialQueryType,
} from "./ai/ruleBasedParser";
import { modelAdapter } from "./ai/modelAdapter";
import { routeWithModel, chatReplyWithModel } from "./ai/llmIntentRouter";
import {
  createTransaction,
  updateTransaction,
  deleteTransaction,
  TransactionDraft,
  TransactionRecord,
} from "./transactionService";
import {
  getFinancialSummary,
  comparePeriods,
  getCategorySpend,
  getRecurringExpenses,
  normaliseMerchant,
  listTransactions,
  formatRange,
  FinancialDataError,
} from "./financialQueryService";
import { formatFriendlyDate } from "./dateService";
import { checkAffordability, getBudgetStatus, BudgetLine } from "./budgetService";
import { describeSchedule, fetchActiveSchedules, monthlyEquivalent } from "./recurringExpenseService";
import {
  CycleSettings,
  DEFAULT_CYCLE_SETTINGS,
  ResolvedPeriod,
  defaultPeriod,
  previousPeriod,
  resolveAllPeriods,
  resolvePeriod,
} from "./ai/periodResolver";
import { toLocalDateStr } from "../utils/dateUtils";

export interface ConversationTurn {
  id: string;
  sender: "user" | "penny";
  text: string;
  timestamp: string;
  transactions?: TransactionRecord[];
  statusBadge?: "recorded" | "updated" | "deleted" | "query" | "clarification" | "error";
}

export interface ConversationState {
  turns: ConversationTurn[];
  pendingDraft: Partial<TransactionDraft> | null;
  isAwaitingAmount: boolean;
  isAwaitingDescription: boolean;
  /** Other amounts from the same message that still need a description. */
  pendingQueue: TransactionDraft[];
  /** What the user asked about affording, while Penny waits for its price. */
  pendingPurchase: { item?: string } | null;
  lastCreatedTransaction: TransactionRecord | null;
  /** Everything saved from the last message, so "dinner was ₹900" can find the right one. */
  lastBatch: TransactionRecord[];
  /** Last answered question, so "what about last month?" can reuse it. */
  lastQuery: { queryType: FinancialQueryType; categoryFilter?: string } | null;
  /** Short text history for the model router (never contains other users' data). */
  history: { role: "user" | "assistant"; content: string }[];
  modelStatus: "connected" | "offline_fallback";
}

export interface ProcessMessageResult {
  reply: string;
  recordedTransaction?: TransactionRecord;
  /** Set instead of recordedTransaction when one message held several transactions. */
  recordedTransactions?: TransactionRecord[];
  updatedTransaction?: TransactionRecord;
  deletedTransactionId?: string;
  isAwaitingInput?: boolean;
  isError?: boolean;
  modelStatus: "connected" | "offline_fallback";
}

const HELP_TEXT =
  "I'm Penny, your personal finance assistant! You can say things like 'I spent ₹450 on dinner and ₹200 on cab', 'I got my salary today', 'How much did I spend this month?', 'Am I over budget?', 'Can I afford a ₹20,000 phone?' or 'What are my recurring expenses?'.";

const DATA_ERROR_TEXT =
  "I couldn't load your financial records just now, so I won't guess at the numbers. Please check your connection and try again in a moment.";

const freshState = (): ConversationState => ({
  turns: [],
  pendingDraft: null,
  isAwaitingAmount: false,
  isAwaitingDescription: false,
  pendingQueue: [],
  pendingPurchase: null,
  lastCreatedTransaction: null,
  lastBatch: [],
  lastQuery: null,
  history: [],
  modelStatus: "offline_fallback",
});

const money = (sym: string, n: number) =>
  `${sym}${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const joinList = (items: string[], word = "and") =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} ${word} ${items[items.length - 1]}`;
const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/**
 * Conversation state is kept per authenticated user. Switching accounts in the
 * same tab can never expose another user's pending draft or "last transaction".
 */
class ConversationManager {
  private sessions = new Map<string, ConversationState>();

  private session(userId: string): ConversationState {
    let s = this.sessions.get(userId);
    if (!s) {
      s = freshState();
      this.sessions.set(userId, s);
    }
    return s;
  }

  public getState(userId?: string): ConversationState {
    const s = userId ? this.sessions.get(userId) : Array.from(this.sessions.values()).pop();
    return { ...(s ?? freshState()) };
  }

  /** Clears one user's context, or every session when called without a user (e.g. on sign-out). */
  public resetState(userId?: string) {
    if (userId) this.sessions.delete(userId);
    else this.sessions.clear();
  }

  /**
   * Process a message from the authenticated user.
   */
  public async handleMessage(
    userMessage: string,
    userId: string,
    currencySymbol: string = "₹",
    referenceDate: Date = new Date(),
    cycleSettings: CycleSettings = DEFAULT_CYCLE_SETTINGS
  ): Promise<ProcessMessageResult> {
    const state = this.session(userId);
    const trimmed = userMessage.trim();
    if (!trimmed) {
      return { reply: "Please enter a message or question.", modelStatus: state.modelStatus };
    }

    // 1. Check open-weight model health (cached by the adapter)
    const health = await modelAdapter.checkHealth();
    state.modelStatus = health.isAvailable ? "connected" : "offline_fallback";

    // 2. Deterministic parse first; the model only routes what the rules can't classify
    let parsed: ParseResult = parseUserMessage(trimmed, referenceDate, {
      isAwaitingAmount: state.isAwaitingAmount,
      isAwaitingDescription: state.isAwaitingDescription,
      pendingDraft: state.pendingDraft || undefined,
      lastCreatedTransactionId: state.lastCreatedTransaction?.id,
      pendingPurchase: state.pendingPurchase ?? undefined,
    });
    state.pendingPurchase = null;

    if (parsed.intent === "general_chat" && health.isAvailable) {
      const routed = await routeWithModel(trimmed, referenceDate, state.history);
      if (routed) parsed = routed;
    }

    let result: ProcessMessageResult;
    try {
      result = await this.dispatch(parsed, trimmed, state, userId, currencySymbol, referenceDate, cycleSettings);
    } catch (err) {
      console.error("Penny failed to process message:", err);
      result = {
        reply:
          err instanceof FinancialDataError
            ? DATA_ERROR_TEXT
            : "Something went wrong while I was working on that. Nothing was changed — please try again.",
        isError: true,
        modelStatus: state.modelStatus,
      };
    }

    state.history.push({ role: "user", content: trimmed }, { role: "assistant", content: result.reply });
    state.history = state.history.slice(-8);
    return result;
  }

  private async dispatch(
    parsed: ParseResult,
    message: string,
    state: ConversationState,
    userId: string,
    currencySymbol: string,
    referenceDate: Date,
    cycleSettings: CycleSettings
  ): Promise<ProcessMessageResult> {
    const modelStatus = state.modelStatus;
    // Anything but an answer to "What was the ₹200 for?" means the user moved on
    if (parsed.intent !== "clarification_answer") state.pendingQueue = [];

    switch (parsed.intent) {
      // ----------------------------------------------------------------------
      // Clarification Answer (Resolving pending draft)
      // ----------------------------------------------------------------------
      case "clarification_answer": {
        if (!state.pendingDraft) {
          return {
            reply: "I wasn't sure what that was referring to. Could you tell me what you spent or received?",
            modelStatus,
          };
        }

        const mergedDraft: TransactionDraft = {
          type: state.pendingDraft.type || "expense",
          amount: parsed.amount ?? state.pendingDraft.amount ?? null,
          currency: state.pendingDraft.currency || "INR",
          description: parsed.description ?? state.pendingDraft.description ?? null,
          category: parsed.category ?? state.pendingDraft.category ?? null,
          transactionDate: state.pendingDraft.transactionDate || toLocalDateStr(referenceDate),
          confidence: 0.95,
          missingFields: [],
          requiresConfirmation: false,
        };

        if (mergedDraft.amount === null) {
          state.isAwaitingAmount = true;
          state.pendingDraft = mergedDraft;
          return {
            reply: `Got it. How much did you ${mergedDraft.type === "income" ? "receive" : "spend"}?`,
            isAwaitingInput: true,
            modelStatus,
          };
        }

        if (!mergedDraft.description && mergedDraft.type === "expense") {
          state.isAwaitingDescription = true;
          state.isAwaitingAmount = false;
          state.pendingDraft = mergedDraft;
          return {
            reply: `Sure! What was the ${currencySymbol}${mergedDraft.amount} for?`,
            isAwaitingInput: true,
            modelStatus,
          };
        }

        const saved = await this.persistDraft(mergedDraft, state, userId, currencySymbol, referenceDate, `penny_${userId}_${Date.now()}`);
        return saved.isError ? saved : this.askAboutNext(saved, state, currencySymbol, "And what");
      }

      // ----------------------------------------------------------------------
      // Several transactions in one message
      // ----------------------------------------------------------------------
      case "record_transactions":
        return this.persistBatch(parsed.drafts, parsed.skippedAmounts, state, userId, currencySymbol);

      // ----------------------------------------------------------------------
      // Record Transaction
      // ----------------------------------------------------------------------
      case "record_transaction": {
        const draft = parsed.draft;

        if (draft.amount === null) {
          state.pendingDraft = draft;
          state.isAwaitingAmount = true;
          state.isAwaitingDescription = false;
          return {
            reply:
              draft.type === "income"
                ? `That's great! How much ${draft.description?.toLowerCase() || "salary"} did you receive?`
                : "Sure! How much did you spend?",
            isAwaitingInput: true,
            modelStatus,
          };
        }

        if (!draft.description && draft.type === "expense") {
          state.pendingDraft = draft;
          state.isAwaitingAmount = false;
          state.isAwaitingDescription = true;
          return {
            reply: `Sure! What was the ${currencySymbol}${draft.amount} for?`,
            isAwaitingInput: true,
            modelStatus,
          };
        }

        const idempotencyKey = `penny_${userId}_${draft.type}_${draft.amount}_${draft.transactionDate}_${draft.description}`;
        return this.persistDraft(draft, state, userId, currencySymbol, referenceDate, idempotencyKey);
      }

      // ----------------------------------------------------------------------
      // Correction ("Actually, it was ₹900", "That was two days ago, not yesterday")
      // ----------------------------------------------------------------------
      case "correction": {
        const target = this.findTarget(message, state);
        if (target === "unclear") return this.askWhich(state);
        if (!target) {
          return {
            reply: "I don't have a recent transaction to update. Which transaction would you like to edit?",
            modelStatus,
          };
        }

        const updates: any = {};
        updates[parsed.field] = parsed.value;

        const updateRes = await updateTransaction(userId, target.id, target.type, updates);
        if (!updateRes.success || !updateRes.record) {
          return { reply: `Failed to update transaction: ${updateRes.error}`, isError: true, modelStatus };
        }

        const updated = updateRes.record;
        state.lastCreatedTransaction = updated;
        state.lastBatch = state.lastBatch.map((r) => (r.id === updated.id ? updated : r));

        let confirmationText = "";
        if (parsed.field === "amount") {
          confirmationText = `Got it! I've updated the ${target.description} transaction amount to ${currencySymbol}${parsed.value.toLocaleString()}.`;
        } else if (parsed.field === "date") {
          confirmationText = `Done! I've updated the date to ${formatFriendlyDate(parsed.value, referenceDate)}.`;
        } else if (parsed.field === "category") {
          confirmationText = `Updated! The category is now set to ${parsed.value}.`;
        } else {
          confirmationText = `Updated! Description is now ${parsed.value}.`;
        }

        return { reply: confirmationText, updatedTransaction: updateRes.record, modelStatus };
      }

      // ----------------------------------------------------------------------
      // Deletion ("Delete the transaction I just added")
      // ----------------------------------------------------------------------
      case "deletion": {
        const target = this.findTarget(message, state);
        if (target === "unclear") return this.askWhich(state);
        if (!target) {
          return { reply: "There are no recently added transactions in this session to delete.", modelStatus };
        }

        const delRes = await deleteTransaction(userId, target.id, target.type);
        if (!delRes.success) {
          return { reply: `Could not delete transaction: ${delRes.error}`, isError: true, modelStatus };
        }

        state.lastCreatedTransaction = null;
        state.lastBatch = state.lastBatch.filter((r) => r.id !== target.id);
        return {
          reply: `Done! I've deleted the ${currencySymbol}${target.amount.toLocaleString()} ${target.description} transaction.`,
          deletedTransactionId: target.id,
          modelStatus,
        };
      }

      // ----------------------------------------------------------------------
      // Financial Queries (deterministic calculations on the user's own rows)
      // ----------------------------------------------------------------------
      case "financial_query": {
        // A question cancels any half-finished transaction so answers aren't misread as amounts
        state.pendingDraft = null;
        state.isAwaitingAmount = false;
        state.isAwaitingDescription = false;
        return this.answerQuery(parsed, message, state, userId, currencySymbol, referenceDate, cycleSettings);
      }

      // ----------------------------------------------------------------------
      // General Chat / Fallback
      // ----------------------------------------------------------------------
      default: {
        const modelReply = state.modelStatus === "connected" ? await chatReplyWithModel(message) : null;
        return { reply: modelReply || parsed.response || HELP_TEXT, modelStatus };
      }
    }
  }

  private async persistDraft(
    draft: TransactionDraft,
    state: ConversationState,
    userId: string,
    currencySymbol: string,
    referenceDate: Date,
    idempotencyKey: string
  ): Promise<ProcessMessageResult> {
    const saveRes = await createTransaction(draft, userId, idempotencyKey);
    if (!saveRes.success || !saveRes.record) {
      return {
        reply: `I couldn't record that transaction: ${saveRes.error}. Nothing was saved — please try again.`,
        isError: true,
        modelStatus: state.modelStatus,
      };
    }

    state.pendingDraft = null;
    state.isAwaitingAmount = false;
    state.isAwaitingDescription = false;
    state.lastCreatedTransaction = saveRes.record;
    state.lastBatch = [saveRes.record];

    const r = saveRes.record;
    const friendlyDate = formatFriendlyDate(r.date, referenceDate);
    const reply =
      r.type === "income"
        ? `Done! I've recorded your ${currencySymbol}${r.amount.toLocaleString()} ${r.description} for ${friendlyDate} under Income, tagged as ${r.category}.`
        : `Done! I've recorded ${currencySymbol}${r.amount.toLocaleString()} for ${r.description} on ${friendlyDate} under ${r.category}.`;
    return { reply, recordedTransaction: r, modelStatus: state.modelStatus };
  }

  /** Saves each transaction from one message and reports every amount: saved, failed, skipped or unexplained. */
  private async persistBatch(
    drafts: TransactionDraft[],
    skippedAmounts: number[],
    state: ConversationState,
    userId: string,
    sym: string
  ): Promise<ProcessMessageResult> {
    state.pendingDraft = null;
    state.isAwaitingAmount = false;
    state.isAwaitingDescription = false;

    const saved: TransactionRecord[] = [];
    const failed: { draft: TransactionDraft; error?: string }[] = [];
    const repeats = new Map<string, number>();
    // One at a time: each save reads and updates the same category and budget rows
    for (const draft of drafts.filter((d) => d.description)) {
      const key = `penny_${userId}_${draft.type}_${draft.amount}_${draft.transactionDate}_${draft.description}`;
      const nth = (repeats.get(key) ?? 0) + 1;
      repeats.set(key, nth);
      // "200 on cab and 200 on cab" is two trips, not a double submit
      const res = await createTransaction(draft, userId, nth > 1 ? `${key}_${nth}` : key);
      if (res.success && res.record) saved.push(res.record);
      else failed.push({ draft, error: res.error });
    }

    const parts: string[] = [];
    const name = (r: { description: string | null; amount: number | null }) => `${r.description} (${money(sym, r.amount ?? 0)})`;
    if (saved.length > 0) {
      state.lastCreatedTransaction = saved[saved.length - 1];
      state.lastBatch = saved;
      const sameType = saved.every((r) => r.type === saved[0].type);
      const what = sameType
        ? saved[0].type === "expense"
          ? plural(saved.length, "expense")
          : plural(saved.length, "income entry", "income entries")
        : plural(saved.length, "transaction");
      const total = sameType && saved.length > 1 ? ` totalling **${money(sym, saved.reduce((s, r) => s + r.amount, 0))}**` : "";
      parts.push(`Done! I've recorded ${what}${total}: ${joinList(saved.map(name))}.`);
    }
    if (failed.length > 0) {
      parts.push(
        `I couldn't save ${joinList(failed.map((f) => name(f.draft)))}: ${failed[0].error ?? "unknown error"}. Please try ${failed.length === 1 ? "that one" : "those"} again.`
      );
    }
    if (skippedAmounts.length > 0) {
      parts.push(
        `I also saw ${joinList(skippedAmounts.map((a) => money(sym, a)))}, but it didn't look like something you spent or earned, so I didn't record it.`
      );
    }

    state.pendingQueue = drafts.filter((d) => !d.description);
    return this.askAboutNext(
      {
        reply: parts.join("\n\n"),
        recordedTransactions: saved.length > 0 ? saved : undefined,
        isError: saved.length === 0 && failed.length > 0 ? true : undefined,
        modelStatus: state.modelStatus,
      },
      state,
      sym,
      "What"
    );
  }

  /** Adds a question about the next amount that has no description, if any. */
  private askAboutNext(
    result: ProcessMessageResult,
    state: ConversationState,
    sym: string,
    opening: "What" | "And what"
  ): ProcessMessageResult {
    const next = state.pendingQueue.shift();
    if (!next) return result;
    state.pendingDraft = next;
    state.isAwaitingDescription = true;
    const question = `${opening} was the ${money(sym, next.amount ?? 0)} for?`;
    return { ...result, reply: result.reply ? `${result.reply}\n\n${question}` : question, isAwaitingInput: true };
  }

  /** The recent transaction a correction refers to: the one it names, else the only one there is. */
  private findTarget(message: string, state: ConversationState): TransactionRecord | "unclear" | null {
    const lower = message.toLowerCase();
    const named = state.lastBatch.filter((r) => lower.includes(r.description.toLowerCase()));
    if (named.length === 1) return named[0];
    return state.lastBatch.length > 1 ? "unclear" : state.lastCreatedTransaction;
  }

  private askWhich(state: ConversationState): ProcessMessageResult {
    const names = Array.from(new Set(state.lastBatch.map((r) => r.description)));
    return {
      reply:
        names.length > 1
          ? `Which one do you mean: ${joinList(names, "or")}? Say it again with the name, or use Edit or Delete on its card.`
          : "I recorded more than one of those. Please use Edit or Delete on the card you mean.",
      isAwaitingInput: true,
      modelStatus: state.modelStatus,
    };
  }

  private async answerQuery(
    parsed: ParsedFinancialQueryIntent,
    message: string,
    state: ConversationState,
    userId: string,
    sym: string,
    referenceDate: Date,
    settings: CycleSettings
  ): Promise<ProcessMessageResult> {
    const modelStatus = state.modelStatus;
    let queryType = parsed.queryType;
    let categoryFilter = parsed.categoryFilter;

    // Periods are resolved from the user's own words with their pay-cycle settings
    const mentioned = resolveAllPeriods(message, referenceDate, settings);
    const fromPhrase = (phrase?: string) =>
      phrase ? resolvePeriod(phrase, referenceDate, settings) : null;
    const period: ResolvedPeriod =
      mentioned[0] ?? fromPhrase(parsed.datePhrase) ?? defaultPeriod(referenceDate, settings);

    if (queryType === "follow_up") {
      if (!state.lastQuery) {
        return {
          reply: `What would you like to know about ${period.label}? For example your spending, income, or what's left.`,
          isAwaitingInput: true,
          modelStatus,
        };
      }
      queryType = state.lastQuery.queryType;
      categoryFilter = categoryFilter ?? state.lastQuery.categoryFilter;
    }

    if (queryType === "ambiguous") {
      return {
        reply: `Do you want to know how much you **spent**, **earned**, or have **left** for ${period.label}?`,
        isAwaitingInput: true,
        modelStatus,
      };
    }

    if (queryType === "affordability") {
      return this.answerAffordability(parsed, state, userId, sym, referenceDate, settings);
    }

    state.lastQuery = { queryType, categoryFilter };
    const rangeText = `_${formatRange(period)}_`;
    const cycleNote =
      period.kind === "pay_cycle" && !(settings.payCycleType === "salary" && settings.salaryDay > 1)
        ? "\n\n_Your pay cycle is set to calendar months. You can set your payday in Payday & Cycle Settings._"
        : "";

    switch (queryType) {
      case "budget_status": {
        // Budgets belong to a month or pay cycle, so other periods map to the one that contains them
        const status = await getBudgetStatus(userId, mentioned[0] ?? null, referenceDate, settings);
        const line = status.findLine(message, categoryFilter);
        if (line) state.lastQuery = { queryType, categoryFilter: line.category };
        const cannotChange = parsed.wantsBudgetChange
          ? "I can't change budgets from chat yet; you can do that on the Budget page. Here's where things stand:\n\n"
          : "";
        return { reply: cannotChange + budgetReply(status, line, categoryFilter, sym), modelStatus };
      }

      case "compare_month": {
        const current = mentioned[0] ?? fromPhrase(parsed.datePhrase) ?? defaultPeriod(referenceDate, settings);
        const previous = mentioned[1] ?? fromPhrase(parsed.comparePhrase) ?? previousPeriod(current, settings);
        const comp = await comparePeriods(userId, current, previous);
        if (comp.currentCount === 0 && comp.previousCount === 0) {
          return {
            reply: `You haven't recorded any expenses for ${current.label} or ${previous.label}, so there's nothing to compare yet.`,
            modelStatus,
          };
        }
        const direction =
          comp.difference === 0
            ? "exactly the same as"
            : `**${money(sym, Math.abs(comp.difference))} ${comp.increased ? "more" : "less"}** than`;
        const pct = comp.previousExpense > 0 ? ` (${comp.percentageChange}% ${comp.increased ? "higher" : "lower"})` : "";
        return {
          reply: `${comp.increased ? "📈" : "📉"} **Spending comparison**\n- ${current.label}: **${money(sym, comp.currentExpense)}** (${plural(comp.currentCount, "transaction")}, ${formatRange(current)})\n- ${previous.label}: **${money(sym, comp.previousExpense)}** (${plural(comp.previousCount, "transaction")}, ${formatRange(previous)})\n\nYou spent ${direction} ${previous.label}${pct}.${cycleNote}`,
          modelStatus,
        };
      }

      case "biggest_category": {
        const summary = await getFinancialSummary(userId, period);
        if (!summary.biggestCategory) {
          return { reply: `You haven't recorded any expenses for ${period.label} yet (${formatRange(period)}).${cycleNote}`, modelStatus };
        }
        const runnerUp = summary.categoryBreakdown[1];
        return {
          reply: `🏆 Your biggest spending category for ${period.label} is **${summary.biggestCategory.category}** at **${money(sym, summary.biggestCategory.amount)}** (${summary.biggestCategory.percentage}% of your ${money(sym, summary.totalExpenses)} total).${runnerUp ? ` Next is ${runnerUp.category} at ${money(sym, runnerUp.amount)}.` : ""}\n${rangeText}${cycleNote}`,
          modelStatus,
        };
      }

      case "category_breakdown": {
        const summary = await getFinancialSummary(userId, period);
        if (summary.categoryBreakdown.length === 0) {
          return { reply: `You haven't recorded any expenses for ${period.label} yet (${formatRange(period)}).${cycleNote}`, modelStatus };
        }
        const lines = summary.categoryBreakdown
          .slice(0, 8)
          .map((c) => `- ${c.category}: **${money(sym, c.amount)}** (${c.percentage}%)`)
          .join("\n");
        return {
          reply: `📊 Spending by category for ${period.label} — total **${money(sym, summary.totalExpenses)}**:\n${lines}\n${rangeText}${cycleNote}`,
          modelStatus,
        };
      }

      case "category_spend": {
        const cat = categoryFilter || "General";
        const catData = await getCategorySpend(userId, cat, period);
        if (catData.transactions.length === 0) {
          return {
            reply: `I couldn't find any ${cat} expenses for ${period.label} (${formatRange(period)}).${cycleNote}`,
            modelStatus,
          };
        }
        const names = catData.matchedCategoryNames.length ? ` (categories: ${catData.matchedCategoryNames.join(", ")})` : "";
        return {
          reply: `🧾 You've spent **${money(sym, catData.totalSpent)}** on ${cat} ${period.label} across ${plural(catData.transactions.length, "transaction")}${names}.\n${rangeText}${cycleNote}`,
          modelStatus,
        };
      }

      case "income_total": {
        const summary = await getFinancialSummary(userId, period);
        if (summary.incomeCount === 0) {
          return {
            reply: `You haven't recorded any income for ${period.label} (${formatRange(period)}).${cycleNote}`,
            modelStatus,
          };
        }
        return {
          reply: `💰 You earned **${money(sym, summary.totalIncome)}** in income during ${period.label} (${plural(summary.incomeCount, "entry", "entries")}).\n${rangeText}${cycleNote}`,
          modelStatus,
        };
      }

      case "savings":
      case "net_cash_flow": {
        const summary = await getFinancialSummary(userId, period);
        if (summary.incomeCount === 0 && summary.expenseCount === 0) {
          return {
            reply: `You haven't recorded any income or expenses for ${period.label} (${formatRange(period)}) yet.${cycleNote}`,
            modelStatus,
          };
        }
        if (summary.incomeCount === 0) {
          return {
            reply: `You haven't recorded any income for ${period.label}, so I can't work out what's left from it. You've spent **${money(sym, summary.totalExpenses)}** so far.\n${rangeText}${cycleNote}`,
            modelStatus,
          };
        }
        const surplus = summary.netCashFlow >= 0;
        return {
          reply: `📊 For ${period.label}:\n- Income: **${money(sym, summary.totalIncome)}**\n- Expenses: **${money(sym, summary.totalExpenses)}**\n- ${surplus ? "Left over" : "Overspent by"}: **${money(sym, Math.abs(summary.netCashFlow))}**${surplus ? ` (${summary.savingsRate}% of your income)` : ""}\n${rangeText}${cycleNote}`,
          modelStatus,
        };
      }

      case "list_transactions": {
        const rows = await listTransactions(userId, period, 10);
        if (rows.length === 0) {
          return { reply: `There are no transactions recorded for ${period.label} (${formatRange(period)}).${cycleNote}`, modelStatus };
        }
        const lines = rows
          .map((r) => `- ${r.date} · ${r.description} (${r.category}) · ${r.type === "income" ? "+" : "−"}${money(sym, r.amount)}`)
          .join("\n");
        return {
          reply: `🧾 Your most recent transactions for ${period.label}:\n${lines}${cycleNote}`,
          modelStatus,
        };
      }

      case "recurring": {
        const [schedules, detected] = await Promise.all([
          fetchActiveSchedules(userId),
          getRecurringExpenses(userId, referenceDate, 3),
        ]);
        const window = formatRange({ startDateStr: detected.startDate, endDateStr: detected.endDate, label: "" });
        // Expenses registered by a schedule also repeat in history — don't list them twice
        const scheduledNames = new Set(schedules.map((r) => normaliseMerchant(r.description)));
        const items = detected.items.filter((i) => !scheduledNames.has(normaliseMerchant(i.name)));

        if (schedules.length === 0 && items.length === 0) {
          return {
            reply: `You haven't set up any recurring expenses, and I didn't find any expenses that repeat across months between ${window}. You can add schedules like rent or subscriptions on the Recurring page.`,
            modelStatus,
          };
        }

        const parts: string[] = [];
        if (schedules.length > 0) {
          const lines = schedules
            .map(
              (r) =>
                `- **${r.description}**${r.category_name ? ` (${r.category_name})` : ""} · ${money(sym, r.amount)} · ${describeSchedule(r.frequency, r.interval_count).toLowerCase()} · next on ${r.next_due_date}`
            )
            .join("\n");
          const perMonth = schedules.reduce((s, r) => s + monthlyEquivalent(r.amount, r.frequency, r.interval_count), 0);
          parts.push(
            `🔁 Your scheduled recurring expenses:\n${lines}\n\nThat's about **${money(sym, Math.round(perMonth * 100) / 100)}** a month.`
          );
        }
        if (items.length > 0) {
          const lines = items
            .slice(0, 10)
            .map(
              (i) =>
                `- **${i.name}** (${i.category}) · ~${money(sym, i.averageAmount)} · ${i.frequency}, ${plural(i.occurrences, "payment")} · last on ${i.lastDate}`
            )
            .join("\n");
          parts.push(
            `${schedules.length > 0 ? "Other expenses that repeat" : "🔁 Recurring expenses I found"} in your records (${window}):\n${lines}`
          );
        }
        return { reply: parts.join("\n\n"), modelStatus };
      }

      case "spend_total":
      default: {
        const summary = await getFinancialSummary(userId, period);
        if (summary.expenseCount === 0) {
          return {
            reply: `You haven't recorded any expenses for ${period.label} (${formatRange(period)}).${cycleNote}`,
            modelStatus,
          };
        }
        return {
          reply: `💸 You have spent **${money(sym, summary.totalExpenses)}** ${period.label} (${plural(summary.expenseCount, "transaction")}).\n${rangeText}${cycleNote}`,
          modelStatus,
        };
      }
    }
  }

  /** Compares a price with what's left of the current period's income after bills still due. */
  private async answerAffordability(
    parsed: ParsedFinancialQueryIntent,
    state: ConversationState,
    userId: string,
    sym: string,
    referenceDate: Date,
    settings: CycleSettings
  ): Promise<ProcessMessageResult> {
    const modelStatus = state.modelStatus;
    const { amount: price, item } = parsed;
    if (price === undefined) {
      state.pendingPurchase = { item };
      return { reply: `How much does ${item ? `the ${item}` : "it"} cost?`, isAwaitingInput: true, modelStatus };
    }

    const a = await checkAffordability(userId, price, item, referenceDate, settings);
    const when = a.period.phrase; // "this month" / "this pay cycle"
    const basis = `_${formatRange(a.period)}. Based only on income and spending you've recorded for ${when}, not earlier savings._`;
    if (!a.hasIncome) {
      return {
        reply: `You haven't recorded any income for ${when}, so I can't tell whether ${money(sym, price)} fits. You've spent **${money(sym, a.spent)}** so far.\n\n_${formatRange(a.period)}_`,
        modelStatus,
      };
    }

    const budgetOver = a.budget ? a.budget.spent + price - a.budget.amount : 0;
    const headline =
      a.leftAfter < 0
        ? `⚠️ Not from ${when}'s money. You'd be short by **${money(sym, -a.leftAfter)}**.`
        : budgetOver > 0
        ? `⚠️ You have the money, but it would put your ${a.budget!.category} budget **${money(sym, budgetOver)} over**.`
        : `✅ Yes, ${money(sym, price)}${item ? ` for the ${item}` : ""} fits ${when}.`;
    const lines = [`- Left from your income so far: **${signedMoney(sym, a.left)}**`];
    if (a.bills.length > 0) {
      lines.push(`- Bills still due: **${money(sym, a.billsTotal)}** (${joinList(a.bills.map((b) => b.description))})`);
    }
    lines.push(`- Left after buying it: **${signedMoney(sym, a.leftAfter)}**`);
    if (a.budget && (a.leftAfter < 0 || budgetOver <= 0)) {
      lines.push(
        budgetOver > 0
          ? `- ${a.budget.category} budget: it would go **${money(sym, budgetOver)} over**`
          : `- ${a.budget.category} budget: **${money(sym, -budgetOver)}** would be left`
      );
    }
    return { reply: `${headline}\n${lines.join("\n")}\n\n${basis}`, modelStatus };
  }
}

const signedMoney = (sym: string, n: number) => (n < 0 ? `−${money(sym, -n)}` : money(sym, n));

function describeBudget(line: BudgetLine, sym: string): string {
  const gap = line.amount - line.spent;
  const icon = line.status === "over" ? "🚨" : line.status === "near" ? "⚠️" : "✅";
  return `${icon} ${line.category}: **${money(sym, Math.abs(gap))} ${gap < 0 ? "over" : "left"}** (${money(sym, line.spent)} of ${money(sym, line.amount)})`;
}

function budgetReply(
  status: Awaited<ReturnType<typeof getBudgetStatus>>,
  line: BudgetLine | null,
  categoryFilter: string | undefined,
  sym: string
): string {
  const { lines, cap, label } = status;
  if (line) return `${describeBudget(line, sym)}\n\n_${label}_`;
  if (lines.length === 0 && !cap) {
    return `You haven't set any budgets for ${label} yet. You can add them on the Budget page.`;
  }

  const missing = categoryFilter ? `You don't have a budget for ${categoryFilter} in ${label}. ` : "";
  const over = lines.filter((l) => l.status === "over").length;
  const summary =
    lines.length === 0
      ? `You have a monthly cap but no category budgets for ${label}.`
      : over > 0
      ? `You're over budget in ${over} of ${lines.length} ${lines.length === 1 ? "category" : "categories"} for ${label}.`
      : `You're within ${lines.length === 1 ? "your 1 category budget" : `all ${lines.length} of your category budgets`} for ${label}.`;
  const rank = { over: 0, near: 1, ok: 2 };
  const rows = [...lines].sort((a, b) => rank[a.status] - rank[b.status] || b.spent / b.amount - a.spent / a.amount);
  return [missing + summary, [...rows, ...(cap ? [cap] : [])].map((l) => `- ${describeBudget(l, sym)}`).join("\n")].join("\n");
}

export const conversationManager = new ConversationManager();
