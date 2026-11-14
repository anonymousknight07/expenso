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
  transaction?: TransactionRecord;
  statusBadge?: "recorded" | "updated" | "deleted" | "query" | "clarification" | "error";
}

export interface ConversationState {
  turns: ConversationTurn[];
  pendingDraft: Partial<TransactionDraft> | null;
  isAwaitingAmount: boolean;
  isAwaitingDescription: boolean;
  lastCreatedTransaction: TransactionRecord | null;
  /** Last answered question, so "what about last month?" can reuse it. */
  lastQuery: { queryType: FinancialQueryType; categoryFilter?: string } | null;
  /** Short text history for the model router (never contains other users' data). */
  history: { role: "user" | "assistant"; content: string }[];
  modelStatus: "connected" | "offline_fallback";
}

export interface ProcessMessageResult {
  reply: string;
  recordedTransaction?: TransactionRecord;
  updatedTransaction?: TransactionRecord;
  deletedTransactionId?: string;
  isAwaitingInput?: boolean;
  isError?: boolean;
  modelStatus: "connected" | "offline_fallback";
}

const HELP_TEXT =
  "I'm Penny, your personal finance assistant! You can say things like 'I spent ₹450 on dinner yesterday', 'I got my salary today', 'How much did I spend this month?', 'How much did I earn during my last pay cycle?' or 'What are my recurring expenses?'.";

const DATA_ERROR_TEXT =
  "I couldn't load your financial records just now, so I won't guess at the numbers. Please check your connection and try again in a moment.";

const freshState = (): ConversationState => ({
  turns: [],
  pendingDraft: null,
  isAwaitingAmount: false,
  isAwaitingDescription: false,
  lastCreatedTransaction: null,
  lastQuery: null,
  history: [],
  modelStatus: "offline_fallback",
});

const money = (sym: string, n: number) =>
  `${sym}${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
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
    });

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

        return this.persistDraft(mergedDraft, state, userId, currencySymbol, referenceDate, `penny_${userId}_${Date.now()}`);
      }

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
        if (!state.lastCreatedTransaction) {
          return {
            reply: "I don't have a recent transaction to update. Which transaction would you like to edit?",
            modelStatus,
          };
        }

        const target = state.lastCreatedTransaction;
        const updates: any = {};
        updates[parsed.field] = parsed.value;

        const updateRes = await updateTransaction(userId, target.id, target.type, updates);
        if (!updateRes.success || !updateRes.record) {
          return { reply: `Failed to update transaction: ${updateRes.error}`, isError: true, modelStatus };
        }

        state.lastCreatedTransaction = updateRes.record;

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
        if (!state.lastCreatedTransaction) {
          return { reply: "There are no recently added transactions in this session to delete.", modelStatus };
        }

        const target = state.lastCreatedTransaction;
        const delRes = await deleteTransaction(userId, target.id, target.type);
        if (!delRes.success) {
          return { reply: `Could not delete transaction: ${delRes.error}`, isError: true, modelStatus };
        }

        state.lastCreatedTransaction = null;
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

    const r = saveRes.record;
    const friendlyDate = formatFriendlyDate(r.date, referenceDate);
    const reply =
      r.type === "income"
        ? `Done! I've recorded your ${currencySymbol}${r.amount.toLocaleString()} ${r.description} for ${friendlyDate} under Income, tagged as ${r.category}.`
        : `Done! I've recorded ${currencySymbol}${r.amount.toLocaleString()} for ${r.description} on ${friendlyDate} under ${r.category}.`;
    return { reply, recordedTransaction: r, modelStatus: state.modelStatus };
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

    state.lastQuery = { queryType, categoryFilter };
    const rangeText = `_${formatRange(period)}_`;
    const cycleNote =
      period.kind === "pay_cycle" && !(settings.payCycleType === "salary" && settings.salaryDay > 1)
        ? "\n\n_Your pay cycle is set to calendar months. You can set your payday in Payday & Cycle Settings._"
        : "";

    switch (queryType) {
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
}

export const conversationManager = new ConversationManager();
