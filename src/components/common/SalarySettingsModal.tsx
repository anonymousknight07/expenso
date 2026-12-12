import React from "react";
import { X, Calendar, DollarSign, Info } from "lucide-react";
import { useCurrency } from "../../contexts/CurrencyContext";
import { PayCycleType } from "../../utils/dateUtils";

interface SalarySettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const SalarySettingsModal: React.FC<SalarySettingsModalProps> = ({
  isOpen,
  onClose,
}) => {
  const {
    payCycleType,
    salaryDay,
    setPayCycleType,
    setSalaryDay,
    getPayCycleRange,
  } = useCurrency();

  if (!isOpen) return null;

  const currentRange = getPayCycleRange();

  const handleTypeChange = (type: PayCycleType) => {
    setPayCycleType(type);
  };

  const handleDayChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseInt(e.target.value, 10);
    if (!isNaN(val)) {
      setSalaryDay(val);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-md animate-fade-in">
      <div className="relative w-full max-w-lg overflow-hidden glass-modal rounded-3xl border border-black/[0.06] shadow-2xl p-6 md:p-8 space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-black/[0.06] pb-4">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-2xl bg-gradient-to-tr from-[#d63d04] to-[#ee7a1a] text-white shadow-lg shadow-[#ea5a0c]/30">
              <Calendar className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-xl font-bold text-ink">Payday & Cycle Settings</h3>
              <p className="text-xs text-neutral-500">Configure how monthly tracking cycles are calculated</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl text-neutral-500 hover:text-ink hover:bg-black/[0.04] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Selector */}
        <div className="space-y-3">
          <label className="text-sm font-semibold text-neutral-700">Cycle Preference</label>
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => handleTypeChange("calendar")}
              className={`p-4 rounded-2xl border text-left transition-all flex flex-col justify-between ${
                payCycleType === "calendar"
                  ? "border-[#ea5a0c] bg-[#ea5a0c]/10 text-ink shadow-md shadow-[#ea5a0c]/20"
                  : "border-black/[0.06] bg-black/[0.04] text-neutral-600 hover:bg-black/[0.04]"
              }`}
            >
              <div className="flex items-center justify-between mb-2">
                <Calendar className="w-5 h-5 text-yellow" />
                {payCycleType === "calendar" && (
                  <span className="w-2 h-2 rounded-full bg-[#ea5a0c]"></span>
                )}
              </div>
              <span className="font-bold text-sm">Calendar Month</span>
              <span className="text-xs text-neutral-500 mt-1">1st to last day of each month</span>
            </button>

            <button
              type="button"
              onClick={() => handleTypeChange("salary")}
              className={`p-4 rounded-2xl border text-left transition-all flex flex-col justify-between ${
                payCycleType === "salary"
                  ? "border-[#ea5a0c] bg-[#ea5a0c]/10 text-ink shadow-md shadow-[#ea5a0c]/20"
                  : "border-black/[0.06] bg-black/[0.04] text-neutral-600 hover:bg-black/[0.04]"
              }`}
            >
              <div className="flex items-center justify-between mb-2">
                <DollarSign className="w-5 h-5 text-yellow" />
                {payCycleType === "salary" && (
                  <span className="w-2 h-2 rounded-full bg-[#ea5a0c]"></span>
                )}
              </div>
              <span className="font-bold text-sm">Salary Date Cycle</span>
              <span className="text-xs text-neutral-500 mt-1">Persists from payday date</span>
            </button>
          </div>
        </div>

        {/* Salary Day Selection (Only when Salary Date Cycle is active) */}
        {payCycleType === "salary" && (
          <div className="space-y-4 p-4 rounded-2xl bg-black/[0.04] border border-black/[0.06]">
            <div className="flex items-center justify-between">
              <div>
                <label className="text-sm font-semibold text-neutral-700">Salary Payday Date</label>
                <p className="text-xs text-neutral-500">Day of the month your salary arrives</p>
              </div>
              <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#ea5a0c]/20 border border-[#ea5a0c]/40 text-yellow font-bold text-sm">
                <span>Day</span>
                <span className="text-ink text-base">{salaryDay}</span>
              </div>
            </div>

            <div className="flex items-center gap-4">
              <input
                type="range"
                min="1"
                max="31"
                value={salaryDay}
                onChange={handleDayChange}
                className="w-full h-2 bg-neutral-300 rounded-lg appearance-none cursor-pointer accent-[#ea5a0c]"
              />
              <input
                type="number"
                min="1"
                max="31"
                value={salaryDay}
                onChange={handleDayChange}
                className="w-16 px-2 py-1 text-center bg-black/[0.05] border border-black/[0.06] rounded-xl text-ink font-bold text-sm focus:outline-none focus:border-[#ea5a0c]"
              />
            </div>
          </div>
        )}

        {/* Live Active Cycle Preview */}
        <div className="p-4 rounded-2xl bg-neutral-100 space-y-2">
          <div className="flex items-center justify-between text-xs text-neutral-500 font-medium">
            <span>CURRENT ACTIVE CYCLE RANGE</span>
            <span className="text-yellow uppercase tracking-wider font-semibold">
              {payCycleType === "salary" ? `Payday: ${salaryDay}th` : "Calendar"}
            </span>
          </div>
          <div className="text-lg font-extrabold text-ink flex items-center justify-between">
            <span>{currentRange.label}</span>
          </div>
        </div>

        {/* Explanation Note */}
        <div className="p-3.5 rounded-2xl bg-blue-500/10 border border-blue-500/20 text-xs text-sky-600 flex items-start gap-2.5">
          <Info className="w-4 h-4 text-sky-600 flex-shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            {payCycleType === "salary"
              ? `When month changes on the 1st, all your incomes and expenses from the ${salaryDay}th of the previous month persist until your next payday.`
              : "Standard calendar cycle resets income, expenses, and budgets on the 1st of every month."}
          </p>
        </div>

        {/* Action button */}
        <div className="pt-2">
          <button
            onClick={onClose}
            className="w-full py-3 rounded-2xl bg-gradient-to-r from-[#d63d04] to-[#ee7a1a] text-white font-bold text-sm shadow-lg shadow-[#ea5a0c]/30 hover:brightness-110 transition-all"
          >
            Apply & Close
          </button>
        </div>
      </div>
    </div>
  );
};
