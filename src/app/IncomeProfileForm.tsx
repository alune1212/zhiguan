import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MAX_INCOME_EXCEPTIONS, MAX_INCOME_PERIODS, type IncomeProfile, type IncomeProfileIssue } from "../domain/income";
import { WEEKDAYS, weekdaySummary } from "./income-format";
import { dailyPlannedMinutes, type IncomeException, type IncomePeriod } from "../domain/work-schedule";

function validationMessage(issue: IncomeProfileIssue): string {
  if (issue.field === "income") return "请填写大于 0 的到手月收入，最多保留两位小数。";
  if (issue.field === "timeZone") return "时区无效，请填写有效的 IANA 时区，例如 Asia/Shanghai。";
  if (issue.field === "workDays") return "请检查每周工作日设置。";
  if (issue.field === "periods") {
    if (issue.code === "out-of-range") return `每天最多支持 ${MAX_INCOME_PERIODS} 个工作时段。`;
    if (issue.code === "overlapping-periods") return "工作时段不能重叠，请调整开始或结束时间。";
    if (issue.code === "zero-length-period") return "每个工作时段都需要有实际时长。";
    return "请检查工作时段；跨日时需明确选择“次日”。";
  }
  if (issue.field === "exceptions") {
    if (issue.code === "out-of-range") return `最多支持 ${MAX_INCOME_EXCEPTIONS} 个特殊日期。`;
    return issue.date ? `${issue.date} 的特殊日期设置无效。` : "请检查特殊日期设置。";
  }
  return "资料格式有误，请检查后再保存。";
}

function plannedHours(periods: readonly IncomePeriod[]): string {
  const minutes = dailyPlannedMinutes(periods);
  return minutes === null ? "待完善" : `${Number((minutes / 60).toFixed(2))} 小时`;
}

function profileScheduleChanged(profile: IncomeProfile, patch: Partial<IncomeProfile>): IncomeProfile {
  return { ...profile, ...patch, scheduleSource: "user-confirmed" };
}

function ProfileSettings({ profile, onChange }: { readonly profile: IncomeProfile; readonly onChange: (profile: IncomeProfile) => void }) {
  const [exceptionDate, setExceptionDate] = useState("");
  const [exceptionKind, setExceptionKind] = useState<IncomeException>("rest");

  const updatePeriod = (index: number, patch: Partial<IncomePeriod>) => {
    const periods = profile.periods.map((period, current) => (current === index ? { ...period, ...patch } : period));
    onChange(profileScheduleChanged(profile, { periods }));
  };

  return (
    <div className="income-profile-settings">
      <fieldset className="income-weekdays">
        <legend>每周工作日</legend>
        <div className="income-weekday-options">
          {WEEKDAYS.map((day) => (
            <label key={day.value}>
              <Checkbox
                id={`income-weekday-${day.value}`}
                checked={profile.workDays.includes(day.value)}
                onCheckedChange={(checked) => {
                  const workDays =
                    checked === true
                      ? [...profile.workDays, day.value].sort((left, right) => left - right)
                      : profile.workDays.filter((current) => current !== day.value);
                  onChange(profileScheduleChanged(profile, { workDays }));
                }}
              />
              {day.label}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="income-periods">
        <legend>每天工作时段 · 合计 {plannedHours(profile.periods)}</legend>
        <p className="field-hint">按时段自动计算工作时长。若在午夜后结束，请明确选“次日”；不会自动猜测跨日安排。</p>
        {profile.periods.map((period, index) => (
          <div className="income-period-row" key={index}>
            <label>
              <span>开始</span>
              <input
                aria-label={`第 ${index + 1} 个时段开始时间`}
                type="time"
                value={period.start}
                onChange={(event) => updatePeriod(index, { start: event.target.value })}
              />
            </label>
            <label>
              <span>结束</span>
              <input
                aria-label={`第 ${index + 1} 个时段结束时间`}
                type="time"
                value={period.end}
                onChange={(event) => updatePeriod(index, { end: event.target.value })}
              />
            </label>
            <label>
              <span>结束日期</span>
              <Select
                value={String(period.endDayOffset)}
                onValueChange={(value) => updatePeriod(index, { endDayOffset: Number(value) as 0 | 1 })}
              >
                <SelectTrigger aria-label={`第 ${index + 1} 个时段结束日期`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">当天</SelectItem>
                  <SelectItem value="1">次日</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <Button
              variant="ghost"
              className="income-remove-period"
              type="button"
              disabled={profile.periods.length <= 1}
              onClick={() =>
                onChange(
                  profileScheduleChanged(profile, {
                    periods: profile.periods.filter((_, current) => current !== index),
                  }),
                )
              }
            >
              删除时段
            </Button>
          </div>
        ))}
        <Button
          variant="secondary"
          className="income-add-period"
          type="button"
          onClick={() =>
            onChange(
              profileScheduleChanged(profile, {
                periods: [...profile.periods, { start: "", end: "", endDayOffset: 0 }],
              }),
            )
          }
        >
          添加工作时段
        </Button>
      </fieldset>

      <fieldset className="income-exceptions">
        <legend>特殊日期</legend>
        <p className="field-hint">只调整某一天是否按平时时段工作；不自动匹配节假日，也不计算加班或扣薪。</p>
        <div className="income-exception-form">
          <label>
            <span>日期</span>
            <Input aria-label="特殊日期" type="date" value={exceptionDate} onChange={(event) => setExceptionDate(event.target.value)} />
          </label>
          <label>
            <span>安排</span>
            <Select value={exceptionKind} onValueChange={(value) => setExceptionKind(value as IncomeException)}>
              <SelectTrigger aria-label="特殊日期安排">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="rest">休息</SelectItem>
                <SelectItem value="work">按平时时段工作</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <Button
            variant="secondary"
            type="button"
            disabled={!exceptionDate}
            onClick={() => {
              if (!exceptionDate) return;
              onChange(
                profileScheduleChanged(profile, {
                  exceptions: { ...profile.exceptions, [exceptionDate]: exceptionKind },
                }),
              );
              setExceptionDate("");
            }}
          >
            添加日期
          </Button>
        </div>
        {Object.entries(profile.exceptions).length > 0 ? (
          <ul className="income-exception-list">
            {Object.entries(profile.exceptions)
              .sort(([left], [right]) => left.localeCompare(right))
              .map(([date, kind]) => (
                <li key={date}>
                  <time dateTime={date}>{date}</time>
                  <Select
                    value={kind}
                    onValueChange={(value) =>
                      onChange(
                        profileScheduleChanged(profile, {
                          exceptions: { ...profile.exceptions, [date]: value as IncomeException },
                        }),
                      )
                    }
                  >
                    <SelectTrigger aria-label={`${date} 的安排`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="rest">休息</SelectItem>
                      <SelectItem value="work">按平时时段工作</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button
                    variant="ghost"
                    type="button"
                    onClick={() => {
                      const exceptions = { ...profile.exceptions };
                      delete exceptions[date];
                      onChange(profileScheduleChanged(profile, { exceptions }));
                    }}
                  >
                    删除
                  </Button>
                </li>
              ))}
          </ul>
        ) : (
          <p className="field-hint">暂未设置特殊日期。</p>
        )}
      </fieldset>

      <label className="field income-time-zone">
        <span>时区</span>
        <Input
          type="text"
          autoComplete="off"
          value={profile.timeZone}
          onChange={(event) => onChange(profileScheduleChanged(profile, { timeZone: event.target.value }))}
        />
        <span className="field-hint">首次采用设备时区并保存；之后不会随设备时区变化自动修改。</span>
      </label>
    </div>
  );
}

export function IncomeProfileForm({
  profile,
  onChange,
  onSubmit,
  submitLabel,
  disabled = false,
  busy = false,
  advancedDisclosure = true,
  issues = [],
  onCancel,
}: {
  readonly profile: IncomeProfile;
  readonly onChange: (profile: IncomeProfile) => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  readonly submitLabel: string;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly advancedDisclosure?: boolean;
  readonly issues?: readonly IncomeProfileIssue[];
  readonly onCancel?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const incomeIssue = issues.find((issue) => issue.field === "income");
  const otherIssues = issues.filter((issue) => issue.field !== "income");
  const settings = <ProfileSettings profile={profile} onChange={onChange} />;
  return (
    <form className="income-form" onSubmit={onSubmit} noValidate aria-busy={busy} inert={busy}>
      <div className="section-heading">
        <div>
          <p className="eyebrow">基础信息</p>
          <h2>{advancedDisclosure ? "先从每月到手收入开始" : "调整收入与作息"}</h2>
        </div>
        <p>只填这一项也能开始</p>
      </div>

      <Field className="income-salary-field">
        <FieldLabel htmlFor="income-monthly">每月到手收入</FieldLabel>
        <span className="income-money-input">
          <span aria-hidden="true">¥</span>
          <Input
            id="income-monthly"
            name="income"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={profile.income}
            onChange={(event) => onChange({ ...profile, income: event.target.value })}
            aria-invalid={Boolean(incomeIssue)}
            aria-describedby={incomeIssue ? "income-monthly-help income-monthly-error" : "income-monthly-help"}
          />
        </span>
        <FieldDescription id="income-monthly-help">填写税后实际到手金额，最多保留两位小数。</FieldDescription>
        {incomeIssue ? <FieldError id="income-monthly-error">{validationMessage(incomeIssue)}</FieldError> : null}
      </Field>

      <p className="income-default-summary">
        {profile.scheduleSource === "default" ? "默认按" : "当前按"}
        {weekdaySummary(profile.workDays)}，每天{" "}
        {profile.periods.map((period) => `${period.start}–${period.end}${period.endDayOffset ? "（次日）" : ""}`).join("、") ||
          "未设置时段"}
        （合计 {plannedHours(profile.periods)}），时区 {profile.timeZone} 估算。
      </p>
      <p className="income-local-notice">资料仅保存在此浏览器中；清除浏览器数据可能会丢失。保存失败时仍可临时使用。</p>

      {advancedDisclosure ? (
        <Collapsible open={expanded} onOpenChange={setExpanded} className="income-advanced">
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" aria-expanded={expanded}>
              想按自己的情况调整？{expanded ? "收起详细设置" : "展开详细设置"}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p className="field-hint">不修改也可以直接开始；工作小时数会由所选时段自动计算。</p>
            {settings}
          </CollapsibleContent>
        </Collapsible>
      ) : (
        settings
      )}

      {otherIssues.length > 0 ? (
        <ul className="income-validation" role="alert">
          {otherIssues.map((issue, index) => (
            <li key={`${issue.field}-${issue.code}-${index}`}>{validationMessage(issue)}</li>
          ))}
        </ul>
      ) : null}

      <div className="income-form-actions">
        <Button type="submit" disabled={disabled}>
          {submitLabel}
        </Button>
        {onCancel ? (
          <Button variant="ghost" type="button" onClick={onCancel} disabled={busy}>
            取消修改
          </Button>
        ) : null}
      </div>
    </form>
  );
}
