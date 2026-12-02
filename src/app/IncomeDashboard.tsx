import { useEffect, useLayoutEffect, useRef, useState } from "react";
import NumberFlow, { useCanAnimate } from "@number-flow/react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { IncomeCalculation, IncomeProfile } from "../domain/income";
import { currencyDisplay, dateTimeDisplay, weekdaySummary } from "./income-format";
import { isPausedIncomeCurrent, parseAnimatedAmount, shouldAnimateIncome, type IncomeMotionFrame } from "./income-motion";
import type { useIncomeClock } from "./use-income-clock";

export function rateDisplay(calculation: IncomeCalculation): string {
  const value = calculation.perSecondIncome;
  if (!value) return "暂无可用结果";
  return value.decimal === "0.00000000" ? "小于 0.00000001 元/秒" : `${value.decimal} 元/秒`;
}

function calendarHours(value: string | null): string {
  if (!value) return "暂无有效工作时间";
  const hours = Number(value) / 3600;
  return Number.isFinite(hours) ? `${hours.toFixed(2)} 小时` : "暂无有效工作时间";
}

function calculationReasonText(calculation: IncomeCalculation): string | null {
  const reason = calculation.reason;
  if (!reason) return null;
  switch (reason.code) {
    case "invalid-profile":
      return "请检查收入和作息设置。";
    case "invalid-now":
      return "无法读取当前时间，请重新打开页面。";
    case "invalid-calendar-boundary":
      return `${reason.date} 的日历边界无法可靠计算，请检查时区。`;
    case "nonexistent-local-time":
      return `${reason.date} 的 ${reason.time} 在此时区不存在，请调整时段。`;
    case "ambiguous-local-time":
      return `${reason.date} 的 ${reason.time} 在此时区出现两次，暂无法可靠估算。`;
    case "invalid-period":
      return `${reason.date} 的工作时段无效，请检查设置。`;
    case "overlapping-periods":
      return `${reason.date} 的工作时段发生重叠，请检查设置。`;
    case "no-working-time":
      return "本月没有可用的计划工作时间，请检查工作日和时段。";
  }
}

export function IncomeDashboard({
  profile,
  calculation,
  clock,
  basisOpen,
  onBasisOpenChange,
  onSettings,
  onPurchase,
}: {
  readonly profile: IncomeProfile;
  readonly calculation: IncomeCalculation;
  readonly clock: ReturnType<typeof useIncomeClock>;
  readonly basisOpen: boolean;
  readonly onBasisOpenChange: (open: boolean) => void;
  readonly onSettings: () => void;
  readonly onPurchase: () => void;
}) {
  const [pausedIncome, setPausedIncome] = useState<{ calculation: IncomeCalculation; profile: IncomeProfile; at: Date } | null>(null);
  const [displayFeedback, setDisplayFeedback] = useState("");
  const previousIncomeFrameRef = useRef<IncomeMotionFrame | null>(null);
  const canAnimate = useCanAnimate();

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setPausedIncome(null);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  const activePause = isPausedIncomeCurrent(pausedIncome, profile, calculation.status) ? pausedIncome : null;
  const displayedCalculation = activePause?.calculation ?? calculation;
  const displayedAt = activePause?.at ?? clock.now;
  const animatedAmount =
    displayedCalculation.status === "available" ? parseAnimatedAmount(displayedCalculation.todayIncome?.decimal) : null;
  const incomeFrame: IncomeMotionFrame | null =
    displayedCalculation.status === "available" && displayedCalculation.localDate && animatedAmount
      ? {
          cents: animatedAmount.cents,
          localDate: displayedCalculation.localDate,
          profile,
          second: Math.floor(displayedAt.getTime() / 1000),
          generation: clock.generation,
          workState: displayedCalculation.workState,
        }
      : null;
  const animateIncome = canAnimate && activePause === null && shouldAnimateIncome(previousIncomeFrameRef.current, incomeFrame);

  useLayoutEffect(() => {
    previousIncomeFrameRef.current = incomeFrame;
  });

  useEffect(() => {
    if (!pausedIncome || isPausedIncomeCurrent(pausedIncome, profile, calculation.status)) return;
    setPausedIncome(null);
    setDisplayFeedback("收入依据已变化，暂停展示已结束。");
  }, [pausedIncome, profile, calculation.status]);

  return (
    <section className="income-dashboard-card" aria-labelledby="income-today-heading">
      <p className="eyebrow income-dashboard-date">{displayedCalculation.localDate ?? "当前日期"}</p>
      <h1 id="income-today-heading" tabIndex={-1}>
        今日收入估算
      </h1>
      <p
        className={`income-today-value${displayedCalculation.status === "available" && currencyDisplay(displayedCalculation.todayIncome?.decimal).length > 14 ? " income-today-value-long" : ""}`}
        aria-live="off"
      >
        {displayedCalculation.status === "available" ? (
          animatedAmount && canAnimate ? (
            <>
              <span aria-hidden="true">
                <NumberFlow
                  value={animatedAmount.value}
                  locales="en-US"
                  prefix="¥"
                  format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }}
                  trend={1}
                  animated={animateIncome}
                  transformTiming={{ duration: 800, easing: "ease-out" }}
                  spinTiming={{ duration: 800, easing: "ease-out" }}
                />
              </span>
              <span className="sr-only">{currencyDisplay(displayedCalculation.todayIncome?.decimal)}</span>
            </>
          ) : (
            currencyDisplay(displayedCalculation.todayIncome?.decimal)
          )
        ) : (
          "—"
        )}
      </p>
      {displayedCalculation.status === "available" ? (
        <p className="income-live-rate">
          <span>每秒收入估算</span>
          <strong>{rateDisplay(displayedCalculation)}</strong>
        </p>
      ) : null}
      <p className="income-estimate-note">按设定作息估算，非实际到账</p>
      <div className="income-display-controls">
        <Badge
          variant="secondary"
          className={`income-work-state income-work-state-${displayedCalculation.workState ?? "insufficient-data"}`}
        >
          {displayedCalculation.status !== "available"
            ? "依据不足"
            : displayedCalculation.workState === "working"
              ? "当前工作时段"
              : "休息时间 · 暂停增长"}
        </Badge>
        <Button
          variant="ghost"
          type="button"
          disabled={displayedCalculation.status !== "available"}
          onClick={() => {
            if (activePause) {
              setPausedIncome(null);
              clock.resume();
              setDisplayFeedback("已恢复实时展示，金额已按当前时刻更新。");
            } else if (displayedCalculation.status === "available") {
              setPausedIncome({ calculation: displayedCalculation, profile, at: clock.now });
              setDisplayFeedback("展示已暂停。");
            }
          }}
        >
          {activePause ? "恢复实时展示" : "暂停实时展示"}
        </Button>
      </div>
      {activePause ? (
        <p className="income-pause-note">
          展示已暂停 · 暂停于{" "}
          <time dateTime={activePause.at.toISOString()}>{dateTimeDisplay(activePause.at.toISOString(), profile.timeZone)}</time>
          。所示金额不是当前时刻估算。
        </p>
      ) : null}
      <span className="sr-only" role="status">
        {displayFeedback}
      </span>
      {displayedCalculation.status === "available" ? (
        <div className="income-supporting-metrics">
          <div>
            <span>本月收入估算</span>
            <strong aria-live="off">{currencyDisplay(displayedCalculation.monthIncome?.decimal)}</strong>
          </div>
        </div>
      ) : (
        <div className="income-insufficient" role="status">
          <p>{calculationReasonText(displayedCalculation) ?? "当前资料无法可靠计算，请检查收入、时区、工作日或时段。"}</p>
          <Button variant="secondary" type="button" onClick={onSettings}>
            检查收入与作息
          </Button>
        </div>
      )}
      <Collapsible open={basisOpen} onOpenChange={onBasisOpenChange}>
        <div className="income-primary-actions">
          <CollapsibleTrigger asChild>
            <Button variant="ghost" type="button" aria-expanded={basisOpen}>
              计算依据
            </Button>
          </CollapsibleTrigger>
          <Button variant="outline" type="button" onClick={onPurchase}>
            算一笔购买
          </Button>
        </div>
        <CollapsibleContent className="income-calculation-details">
          <p>
            {displayedCalculation.comparisonMonth ?? "当前月份"}：月收入按当月计划工作时间分摊，工作时段以 {profile.timeZone} 为准。
          </p>
          <p>
            每周安排：{weekdaySummary(profile.workDays)}；每天时段：
            {profile.periods.map((period) => `${period.start}–${period.end}${period.endDayOffset ? "（次日）" : ""}`).join("、") ||
              "未设置"}
            。
          </p>
          <p>
            本月计划工作时间：{calendarHours(displayedCalculation.totalWorkSeconds ?? null)}。每秒估算 = 到手月收入 ÷
            本月计划工作总秒数；今日与本月累计按已过去的计划工作秒数计算。
          </p>
          <p>当前提示：{calculationReasonText(displayedCalculation) ?? "计算正常。"}</p>
        </CollapsibleContent>
      </Collapsible>
      <p className="income-updated-at">
        资料更新时间：<time dateTime={profile.updatedAt}>{dateTimeDisplay(profile.updatedAt, profile.timeZone)}</time>
      </p>
    </section>
  );
}
