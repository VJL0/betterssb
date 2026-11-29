import { courseCode, planCourseColor } from "@workspace/shared/lib/plan";
import { seatStatus } from "@workspace/shared/lib/seats";
import { primaryInstructorName } from "@workspace/shared/lib/sections";
import type { TermPlan } from "@workspace/shared/types/store";
import { Card } from "@workspace/ui/components/card";
import { CourseBadge } from "@workspace/ui/components/course-badge";
import { SeatMeter } from "@workspace/ui/components/seat-meter";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import type { Ratings } from "@/hooks/use-ratings";
import {
  SectionInstructor,
  SectionMeetings,
} from "@/features/search/course-card";
import type { Slot } from "./schedule-options";

interface ScheduleSectionsTableProps {
  heading: string;
  slots: readonly Slot[];
  plan: TermPlan;
  ratings: Ratings;
  /** Takes another section at the same times, by the slot's CRN. */
  onPick: (slot: string, crn: string) => void;
}

export function ScheduleSectionsTable({
  heading,
  slots,
  plan,
  ratings,
  onPick,
}: ScheduleSectionsTableProps) {
  return (
    <Card
      aria-labelledby="schedule-sections-heading"
      className="gap-2 pt-4 pb-1"
      render={<section />}
    >
      <h2 id="schedule-sections-heading" className="px-5 text-base font-medium">
        {heading}
      </h2>
      {/* Under 640px tables become stacked items. */}
      <ul className="flex flex-col divide-y px-5 pb-3 sm:hidden">
        {slots.map((slot) => {
          const { section } = slot;
          return (
            <li key={slot.crn} className="flex flex-col gap-2 py-3">
              <span className="flex items-center gap-2">
                <CourseBadge
                  code={courseCode(section.subject, section.courseNumber)}
                  color={planCourseColor(plan, section.subjectCourse)}
                />
                <span className="min-w-0 truncate">{section.courseTitle}</span>
              </span>
              <SectionChoice slot={slot} onPick={onPick} />
              <SectionMeetings section={section} />
              <SectionInstructor section={section} ratings={ratings} />
              <SeatMeter {...section} size="sm" />
            </li>
          );
        })}
      </ul>
      <div className="hidden overflow-x-auto px-3 sm:block">
        <Table className="min-w-180">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Course</TableHead>
              <TableHead scope="col">Section</TableHead>
              <TableHead scope="col">Meets</TableHead>
              <TableHead scope="col">Instructor</TableHead>
              <TableHead scope="col">Seats</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {slots.map((slot) => {
              const { section } = slot;
              return (
                <TableRow key={slot.crn}>
                  <TableCell className="align-top">
                    <span className="flex items-center gap-2">
                      <CourseBadge
                        code={courseCode(section.subject, section.courseNumber)}
                        color={planCourseColor(plan, section.subjectCourse)}
                      />
                      <span className="whitespace-normal">
                        {section.courseTitle}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className="align-top tabular-nums">
                    <SectionChoice slot={slot} onPick={onPick} />
                  </TableCell>
                  <TableCell className="align-top">
                    <SectionMeetings section={section} />
                  </TableCell>
                  <TableCell className="align-top">
                    <SectionInstructor section={section} ratings={ratings} />
                  </TableCell>
                  <TableCell className="align-top">
                    <SeatMeter {...section} size="sm" />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </Card>
  );
}

/** The section and CRN, or a choice among the sections meeting at the same times. */
function SectionChoice({
  slot,
  onPick,
}: {
  slot: Slot;
  onPick: (slot: string, crn: string) => void;
}) {
  const { section, choices } = slot;
  if (choices.length < 2) {
    return (
      <span className="tabular-nums">
        {section.sequenceNumber}{" "}
        <span className="text-muted-foreground">
          · CRN {section.courseReferenceNumber}
        </span>
      </span>
    );
  }
  const code = courseCode(section.subject, section.courseNumber);
  const items = choices.map((c) => ({
    value: c.courseReferenceNumber,
    label: `${c.sequenceNumber} · CRN ${c.courseReferenceNumber}`,
  }));
  return (
    <span className="flex flex-col items-start gap-1">
      <Select
        items={items}
        value={section.courseReferenceNumber}
        onValueChange={(crn) => {
          if (crn) onPick(slot.crn, crn as string);
        }}
      >
        <SelectTrigger
          size="sm"
          aria-label={`Section of ${code}, among ${choices.length} at the same time`}
          className="text-xs tabular-nums"
        >
          <SelectValue />
        </SelectTrigger>
        {/* Wide enough for the instructor and seats, which the trigger leaves out. */}
        <SelectContent alignItemWithTrigger={false} className="w-auto min-w-72">
          {choices.map((c) => (
            <SelectItem
              key={c.courseReferenceNumber}
              value={c.courseReferenceNumber}
            >
              {c.sequenceNumber} · {primaryInstructorName(c)} ·{" "}
              {seatStatus(c).label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span className="text-xs text-muted-foreground">
        {choices.length - 1} more at this time
      </span>
    </span>
  );
}
