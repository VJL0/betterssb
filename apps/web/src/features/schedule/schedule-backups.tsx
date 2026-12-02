import { useId } from "react";
import { courseCode, planCourseColor } from "@workspace/shared/lib/plan";
import { seatStatus } from "@workspace/shared/lib/seats";
import { primaryInstructorName } from "@workspace/shared/lib/sections";
import type { TermPlan } from "@workspace/shared/types/store";
import { Button } from "@workspace/ui/components/button";
import { Card } from "@workspace/ui/components/card";
import { CourseBadge } from "@workspace/ui/components/course-badge";
import { SeatMeter } from "@workspace/ui/components/seat-meter";
import type { SeatRisk } from "./schedule-options";

interface ScheduleBackupsProps {
  risks: readonly SeatRisk[];
  plan: TermPlan;
  /** Shows another schedule. */
  onSelect: (id: string) => void;
  /** Takes another section at the same times, by the slot's CRN. */
  onPick: (slot: string, crn: string) => void;
}

/** What to switch to if a full or nearly full section in the chosen schedule doesn't work out. */
export function ScheduleBackups({
  risks,
  plan,
  onSelect,
  onPick,
}: ScheduleBackupsProps) {
  const headingId = useId();
  if (risks.length === 0) return null;

  return (
    <Card
      aria-labelledby={headingId}
      className="gap-2 px-5 pt-4 pb-2"
      render={<section />}
    >
      <div className="flex flex-col gap-0.5">
        <h2 id={headingId} className="text-base font-medium">
          If a section fills
        </h2>
        <p className="text-muted-foreground">
          The closest fallback for each full or nearly full section.
        </p>
      </div>
      <ul className="flex flex-col divide-y">
        {risks.map((risk) => {
          const { section } = risk.slot;
          const code = courseCode(section.subject, section.courseNumber);
          return (
            <li
              key={risk.slot.crn}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
            >
              <span className="flex min-w-0 grow basis-56 flex-col gap-1.5">
                <span className="flex items-center gap-2">
                  <CourseBadge
                    code={code}
                    color={planCourseColor(plan, section.subjectCourse)}
                  />
                  <span className="text-muted-foreground tabular-nums">
                    Section {section.sequenceNumber}
                  </span>
                </span>
                <SeatMeter {...section} size="sm" className="max-w-64" />
              </span>
              <Fallback
                risk={risk}
                code={code}
                onSelect={onSelect}
                onPick={onPick}
              />
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function Fallback({
  risk,
  code,
  onSelect,
  onPick,
}: {
  risk: SeatRisk;
  code: string;
  onSelect: (id: string) => void;
  onPick: (slot: string, crn: string) => void;
}) {
  const { slot, sameTime, backup } = risk;
  const label = `${code} ${slot.section.sequenceNumber}`;
  if (sameTime) {
    return (
      <span className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">
          Same time · {primaryInstructorName(sameTime)} ·{" "}
          {seatStatus(sameTime).label}
        </span>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Take section ${sameTime.sequenceNumber} instead of ${label}, at the same time`}
          onClick={() => onPick(slot.crn, sameTime.courseReferenceNumber)}
        >
          Section {sameTime.sequenceNumber}
        </Button>
      </span>
    );
  }
  if (backup) {
    return (
      <span className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">
          {backup.changes === 1
            ? "Swaps 1 section"
            : `Swaps ${backup.changes} sections`}
        </span>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Switch to schedule ${backup.index + 1}, without ${label}`}
          onClick={() => onSelect(backup.option.id)}
        >
          Schedule {backup.index + 1}
        </Button>
      </span>
    );
  }
  return (
    <span className="text-xs text-muted-foreground">
      No other schedule works without it
    </span>
  );
}
