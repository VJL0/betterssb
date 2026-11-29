import { creditsLabel } from "@workspace/shared/lib/dars";
import { useId } from "react";
import type { CourseColor } from "@workspace/shared/lib/course-colors";
import {
  DAY_NAMES,
  WEEKDAYS,
  WEEK_DAYS,
  type WeekDay,
} from "@workspace/shared/lib/meeting-times";
import { Card } from "@workspace/ui/components/card";
import { Button } from "@workspace/ui/components/button";
import { CourseDot } from "@workspace/ui/components/course-badge";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@workspace/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Switch } from "@workspace/ui/components/switch";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@workspace/ui/components/toggle-group";
import { HourSelect } from "@/components/hour-select";
import { PRESSED_FILTER_CLASS } from "@/lib/filter-styles";
import {
  DEFAULT_RULES,
  type CourseMode,
  type Offered,
  type PlanCourse,
  type RankBy,
  type ScheduleRules,
  type SeatRule,
} from "./schedule-options";

const RANK_LABEL: Record<RankBy, string> = {
  best: "Best",
  rating: "Rating",
  fewerDays: "Fewer days",
};

const SEAT_LABEL: Record<SeatRule, string> = {
  waitlist: "With waitlists",
  open: "Open now",
};

interface ScheduleRulesProps {
  rules: ScheduleRules;
  onChange: (rules: ScheduleRules) => void;
  courses: readonly PlanCourse[];
  colorFor: (courseId: string) => CourseColor | null;
  /** Why a course is missing from the schedules, by course id. */
  notes: ReadonlyMap<string, string>;
  /** False while instructor ratings are still loading, when ranking by them can't work. */
  ratingsReady: boolean;
  /** What the courses' sections offer: their campuses, days and whether any is Honors. */
  offered: Offered;
}

export function ScheduleRulesCard({
  rules,
  onChange,
  courses,
  colorFor,
  notes,
  ratingsReady,
  offered,
}: ScheduleRulesProps) {
  const ids = useId();
  const set = (patch: Partial<ScheduleRules>) =>
    onChange({ ...rules, ...patch });
  // Weekend days show only when a section meets then; hidden ones keep their setting.
  const shownDays = WEEK_DAYS.filter(
    (d) => WEEKDAYS.includes(d) || offered.days.includes(d),
  );
  const isDefault =
    rules.days.length === DEFAULT_RULES.days.length &&
    rules.startAfter === null &&
    rules.endBefore === null &&
    rules.seats === DEFAULT_RULES.seats &&
    rules.campus === DEFAULT_RULES.campus &&
    rules.online === DEFAULT_RULES.online &&
    rules.honors === DEFAULT_RULES.honors &&
    Object.values(rules.modes).every((m) => m === "any");

  return (
    <Card
      aria-labelledby={`${ids}-heading`}
      className="gap-4 p-4"
      render={<section />}
    >
      <div className="flex items-center justify-between">
        <h2 id={`${ids}-heading`} className="text-base font-medium">
          Rules
        </h2>
        <Button
          variant="ghost"
          size="xs"
          disabled={isDefault}
          onClick={() => onChange({ ...DEFAULT_RULES, rankBy: rules.rankBy })}
        >
          Reset
        </Button>
      </div>

      <FieldSet>
        <FieldLegend variant="label">Days on campus</FieldLegend>
        <ToggleGroup
          multiple
          variant="outline"
          spacing={1}
          value={rules.days.filter((d) => shownDays.includes(d))}
          onValueChange={(days) =>
            set({
              days: WEEK_DAYS.filter((d) =>
                shownDays.includes(d)
                  ? (days as WeekDay[]).includes(d)
                  : rules.days.includes(d),
              ),
            })
          }
          className="w-full"
        >
          {shownDays.map((day) => (
            <ToggleGroupItem
              key={day}
              value={day}
              aria-label={DAY_NAMES[day]}
              className={`flex-1 ${PRESSED_FILTER_CLASS}`}
            >
              {day}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </FieldSet>

      <div className="grid grid-cols-2 gap-2">
        <Field className="gap-1.5">
          <span className="text-xs text-muted-foreground">Start after</span>
          <HourSelect
            label="Start after"
            className="w-full tabular-nums"
            value={rules.startAfter}
            onChange={(startAfter) => set({ startAfter })}
          />
        </Field>
        <Field className="gap-1.5">
          <span className="text-xs text-muted-foreground">End before</span>
          <HourSelect
            label="End before"
            className="w-full tabular-nums"
            value={rules.endBefore}
            onChange={(endBefore) => set({ endBefore })}
          />
        </Field>
      </div>

      <FieldSet>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <FieldLegend variant="label" className="mb-0">
            Seats
          </FieldLegend>
          <ToggleGroup
            variant="outline"
            spacing={0}
            value={[rules.seats]}
            onValueChange={(value) => {
              const picked = value[0] as SeatRule | undefined;
              if (picked) set({ seats: picked });
            }}
          >
            {(Object.keys(SEAT_LABEL) as SeatRule[]).map((seats) => (
              <ToggleGroupItem
                key={seats}
                value={seats}
                size="sm"
                className={PRESSED_FILTER_CLASS}
              >
                {SEAT_LABEL[seats]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </FieldSet>

      <Field orientation="horizontal" className="justify-between">
        <FieldLabel htmlFor={`${ids}-campus`}>Campus</FieldLabel>
        <CampusSelect
          id={`${ids}-campus`}
          value={rules.campus}
          campuses={offered.campuses}
          onChange={(campus) => set({ campus })}
        />
      </Field>

      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor={`${ids}-online`}>Online sections</FieldLabel>
          <FieldDescription className="text-xs">
            Also try sections with no set meeting time.
          </FieldDescription>
        </FieldContent>
        <Switch
          id={`${ids}-online`}
          checked={rules.online}
          onCheckedChange={(online) => set({ online })}
        />
      </Field>

      {offered.honors && (
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor={`${ids}-honors`}>Honors sections</FieldLabel>
            <FieldDescription className="text-xs">
              Only for students in the Honors Program.
            </FieldDescription>
          </FieldContent>
          <Switch
            id={`${ids}-honors`}
            checked={rules.honors}
            onCheckedChange={(honors) => set({ honors })}
          />
        </Field>
      )}

      <FieldSet>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <FieldLegend variant="label" className="mb-0">
            Rank by
          </FieldLegend>
          <ToggleGroup
            variant="outline"
            spacing={0}
            value={[rules.rankBy]}
            onValueChange={(value) => {
              const picked = value[0] as RankBy | undefined;
              if (picked) set({ rankBy: picked });
            }}
          >
            {(Object.keys(RANK_LABEL) as RankBy[]).map((rank) => (
              <ToggleGroupItem
                key={rank}
                value={rank}
                disabled={rank === "rating" && !ratingsReady}
                size="sm"
                className={PRESSED_FILTER_CLASS}
              >
                {RANK_LABEL[rank]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </FieldSet>

      <FieldSet>
        <FieldLegend variant="label">Courses</FieldLegend>
        <ul className="flex flex-col gap-1.5">
          {courses.map((course) => (
            <CourseRow
              key={course.courseId}
              course={course}
              color={colorFor(course.courseId)}
              mode={rules.modes[course.courseId] ?? "any"}
              note={notes.get(course.courseId)}
              onMode={(mode) =>
                set({ modes: { ...rules.modes, [course.courseId]: mode } })
              }
            />
          ))}
        </ul>
      </FieldSet>
    </Card>
  );
}

const ANY_CAMPUS = "any";

function CampusSelect({
  id,
  value,
  campuses,
  onChange,
}: {
  id: string;
  value: string | null;
  campuses: readonly string[];
  onChange: (campus: string | null) => void;
}) {
  // The chosen campus stays listed even when no course has a section there.
  const names = [...new Set([...(value ? [value] : []), ...campuses])].sort();
  const items = [
    { value: ANY_CAMPUS, label: "Any campus" },
    ...names.map((name) => ({ value: name, label: name })),
  ];
  return (
    <Select
      items={items}
      value={value ?? ANY_CAMPUS}
      onValueChange={(picked) =>
        onChange(!picked || picked === ANY_CAMPUS ? null : (picked as string))
      }
    >
      <SelectTrigger id={id} size="sm" className="max-w-36 text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function CourseRow({
  course,
  color,
  mode,
  note,
  onMode,
}: {
  course: PlanCourse;
  color: CourseColor | null;
  mode: CourseMode;
  note: string | undefined;
  onMode: (mode: CourseMode) => void;
}) {
  const planned = course.plannedSections.length > 0;
  const plannedLabel = `Only ${course.plannedSections.join(", ")}`;
  return (
    <li className="flex min-h-8 items-center gap-2">
      {color && <CourseDot color={color} />}
      <span className="min-w-0 flex-1">
        {course.code}
        {course.credits !== null && (
          <span className="text-muted-foreground">
            {" "}
            · {creditsLabel(course.credits)}
          </span>
        )}
        {note && (
          <span className="block text-xs text-muted-foreground">{note}</span>
        )}
      </span>
      {planned ? (
        <Select
          items={[
            { value: "any", label: "Any section" },
            { value: "planned", label: plannedLabel },
          ]}
          value={mode}
          onValueChange={(value) => onMode((value as CourseMode) ?? "any")}
        >
          <SelectTrigger
            size="sm"
            aria-label={`Sections of ${course.code}`}
            className="max-w-36 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Any section</SelectItem>
            <SelectItem value="planned">{plannedLabel}</SelectItem>
          </SelectContent>
        </Select>
      ) : (
        <span className="text-xs text-muted-foreground">Any section</span>
      )}
    </li>
  );
}
