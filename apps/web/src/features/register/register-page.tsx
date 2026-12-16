"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CircleXIcon, ExternalLinkIcon, PuzzleIcon } from "lucide-react";
import { toast } from "sonner";
import { queryError, type ClassSection } from "@workspace/api-client";
import { armProblem } from "@workspace/shared/lib/auto-reg-queue";
import { splitCourseCode } from "@workspace/shared/lib/plan";
import { formatTermName } from "@workspace/shared/lib/terms";
import type { AutoRegState } from "@workspace/shared/types/auto-reg";
import type { SSBRegPlanHeader } from "@workspace/shared/types/ssb";
import type { BannerConnection } from "@workspace/shared/lib/banner-connection";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@workspace/ui/components/alert";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@workspace/ui/components/field";
import { Card } from "@workspace/ui/components/card";
import { Input } from "@workspace/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { ButtonLink } from "@/components/button-link";
import { useBannerConnection } from "@/hooks/use-banner-connection";
import { openBannerSignIn } from "@/lib/extension";
import { useCurrentTerm } from "@/hooks/use-current-term";
import { usePlans } from "@/hooks/use-plans";
import { useTerms } from "@/hooks/use-terms";
import { BANNER_REGISTRATION_URL, EXTENSION_INSTALL_URL } from "@/lib/config";
import type { PlanCourse } from "@/features/schedule/schedule-options";
import { useCourseSections } from "@/features/schedule/use-course-sections";
import { ArmPanel, type ArmCheck } from "./arm-panel";
import { LastRun } from "./last-run";
import { QueueCard } from "./queue-card";
import { queueRows, type QueueRow } from "./queue-rows";
import {
  useAutoRegister,
  useBannerRegistration,
  useLookedUpSections,
  type LookedUpSections,
} from "./use-auto-register";

/** Arm-time checks only need to notice the submit time passing. */
const NOW_TICK_MS = 15_000;
const NO_BANNER_PLANS: SSBRegPlanHeader[] = [];

interface TermOption {
  code: string;
  name: string;
}

function PageHeading() {
  return (
    <h1 className="text-2xl font-semibold tracking-tight">Auto-register</h1>
  );
}

export function RegisterPage() {
  const banner = useBannerConnection();
  const auto = useAutoRegister(banner.extensionInstalled);

  return (
    <div className="mx-auto flex max-w-360 flex-col gap-5 px-4 pt-6 pb-16 text-sm sm:px-8">
      {!banner.extensionInstalled ? (
        <>
          <PageHeading />
          <NoExtension />
        </>
      ) : auto.snapshot.isError ? (
        <>
          <PageHeading />
          <Alert variant="destructive">
            <CircleXIcon />
            <AlertTitle>Couldn't reach the extension</AlertTitle>
            <AlertDescription>
              {queryError(auto.snapshot.error)?.message} Reload the page to try
              again.
            </AlertDescription>
          </Alert>
        </>
      ) : auto.snapshot.data ? (
        <AutoRegister
          snapshot={auto.snapshot.data}
          connection={banner.connection}
          auto={auto}
        />
      ) : (
        <>
          <PageHeading />
          <Skeleton className="h-96 rounded-3xl" />
        </>
      )}
    </div>
  );
}

function NoExtension() {
  return (
    <Empty className="border border-dashed">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <PuzzleIcon />
        </EmptyMedia>
        <EmptyTitle>Auto-register runs from the extension</EmptyTitle>
        <EmptyDescription>
          It registers you with your own Banner sign-in, so it needs the
          BetterSSB extension in Chrome.
        </EmptyDescription>
      </EmptyHeader>
      {EXTENSION_INSTALL_URL && (
        <EmptyContent>
          <ButtonLink href={EXTENSION_INSTALL_URL}>
            Get the extension
            <ExternalLinkIcon data-icon="inline-end" />
          </ButtonLink>
        </EmptyContent>
      )}
    </Empty>
  );
}

/** Courses with a code, for looking up their live sections and seats. */
function coursesOf(rows: readonly QueueRow[]): PlanCourse[] {
  const courses = new Map<string, PlanCourse>();
  for (const row of rows) {
    const parts = row.code ? splitCourseCode(row.code) : null;
    if (!row.courseId || !row.code || !parts || courses.has(row.courseId)) {
      continue;
    }
    courses.set(row.courseId, {
      courseId: row.courseId,
      code: row.code,
      ...parts,
      title: row.title ?? "",
      credits: row.credits,
      plannedCrns: [],
      plannedSections: [],
    });
  }
  return [...courses.values()];
}

/**
 * The extension opens sign-in in a tab it closes once the student is signed
 * in; a plain tab when the extension can't.
 */
function signInToBanner(): void {
  openBannerSignIn().catch(() => {
    window.open(BANNER_REGISTRATION_URL, "_blank", "noreferrer");
  });
}

function bannerCheck(
  connection: BannerConnection | null,
  armed: boolean,
): ArmCheck {
  switch (connection) {
    case "connected":
      return {
        // While armed, the extension keeps Banner signed in until the run.
        label: armed
          ? "Signed in to Banner, kept signed in until then"
          : "Signed in to Banner",
        state: "ok",
      };
    case "signed-out":
      return {
        label: "Sign in to Banner",
        state: "bad",
        href: BANNER_REGISTRATION_URL,
        onOpen: signInToBanner,
      };
    case "not-connected":
      return { label: "Couldn't reach Banner", state: "bad" };
    default:
      return { label: "Checking Banner…", state: "pending" };
  }
}

/** `lookedUp` holds every queued CRN, so its counts are the queue's. */
function crnCheck(
  count: number,
  term: string,
  lookedUp: LookedUpSections,
): ArmCheck {
  if (count === 0) return { label: "No CRNs added", state: "bad" };
  if (!term) return { label: "CRNs not checked yet", state: "pending" };
  if (lookedUp.pending.size > 0) {
    return { label: "Checking CRNs with Banner…", state: "pending" };
  }
  const found = lookedUp.byCrn.size;
  if (lookedUp.missing.size === 0 && found < count) {
    return { label: "Couldn't check every CRN with Banner", state: "warn" };
  }
  return {
    label: `${found} of ${count} CRNs found in Banner`,
    state: found === count ? "ok" : "bad",
  };
}

function AutoRegister({
  snapshot,
  connection,
  auto,
}: {
  snapshot: AutoRegState;
  connection: BannerConnection | null;
  auto: ReturnType<typeof useAutoRegister>;
}) {
  const { term: currentTerm } = useCurrentTerm();
  const proxyTerms = useTerms();
  const { plans } = usePlans();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), NOW_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const crnInput = useRef<HTMLInputElement>(null);
  const connected = connection === "connected";
  const term = snapshot.queue.term || currentTerm?.code || "";
  const registration = useBannerRegistration(connected, term);
  const bannerPlans = registration.plans.data?.plans ?? NO_BANNER_PLANS;
  // Every CRN, not just the ones no plan names: this is also the arm check.
  const lookedUp = useLookedUpSections(term, snapshot.queue.crns);
  const rows = queueRows(
    snapshot.queue.crns,
    term,
    plans,
    bannerPlans,
    lookedUp.byCrn,
  );
  const sections = useCourseSections(term, coursesOf(rows));
  const sectionsByCrn = new Map<string, ClassSection>(
    [...sections.sectionsByCourse.values()]
      .flat()
      .map((s) => [s.courseReferenceNumber, s]),
  );
  const queue = {
    term,
    crns: snapshot.queue.crns,
    scheduledRunAt: snapshot.queue.scheduledRunAt,
  };

  function save(patch: Partial<typeof queue>) {
    auto.save.mutate(
      { ...queue, ...patch },
      {
        onError: (error) =>
          toast.error(
            queryError(error)?.message ?? "Couldn't save your classes.",
          ),
      },
    );
  }

  const termOptions: TermOption[] = registration.terms.data
    ? registration.terms.data.map((t) => ({
        code: t.code,
        name: formatTermName(t.description),
      }))
    : proxyTerms.terms;
  const termName =
    termOptions.find((t) => t.code === term)?.name ?? currentTerm?.name ?? term;
  const planCrns = plans
    .filter((p) => p.term === term)
    .flatMap((p) => p.sections.map((s) => s.crn));

  const armed = snapshot.run.status !== "idle";
  const canArm = connected && armProblem(queue, now) === null;

  const termOpen = registration.terms.data?.some((t) => t.code === term);
  const checks: ArmCheck[] = [
    bannerCheck(connection, armed),
    !term
      ? { label: "No term chosen", state: "bad" }
      : !connected || !registration.terms.data
        ? { label: "Term not checked yet", state: "pending" }
        : termOpen
          ? { label: `${termName} is open for registration`, state: "ok" }
          : {
              label: `${termName} isn't open for registration in Banner`,
              state: "bad",
            },
    crnCheck(snapshot.queue.crns.length, term, lookedUp),
    !snapshot.queue.scheduledRunAt
      ? { label: "No registration time set", state: "bad" }
      : new Date(snapshot.queue.scheduledRunAt).getTime() <= now
        ? { label: "That time has passed", state: "bad" }
        : { label: "Registration time set", state: "ok" },
    {
      label: "Leave Chrome running and a laptop open and plugged in",
      state: "warn",
    },
  ];

  const pending = auto.arm.isPending || auto.disarm.isPending;
  const armError = queryError(auto.arm.error);

  return (
    <>
      <PageHeading />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-5">
          <ArmPanel
            status={snapshot.run.status}
            scheduledRunAt={snapshot.queue.scheduledRunAt}
            crnCount={snapshot.queue.crns.length}
            checks={checks}
            canArm={canArm}
            pending={pending}
            onArm={(onSettled) => auto.arm.mutate(undefined, { onSettled })}
            onDisarm={(onSettled) =>
              auto.disarm.mutate(undefined, { onSettled })
            }
          />
          {armError && (
            <Alert variant="destructive">
              <CircleXIcon />
              <AlertTitle>Auto-register didn't turn on</AlertTitle>
              <AlertDescription>{armError.message}</AlertDescription>
            </Alert>
          )}
          <QueueCard
            rows={rows}
            armed={armed}
            sectionsByCrn={sectionsByCrn}
            lookingUp={lookedUp.pending}
            notFound={lookedUp.missing}
            planCrns={planCrns}
            term={term}
            termName={termName}
            bannerPlans={bannerPlans}
            crnInput={crnInput}
            onChange={(crns) => save({ crns })}
          />
          {snapshot.run.lastResult && (
            <LastRun result={snapshot.run.lastResult} />
          )}
        </div>

        <RunSettings
          term={term}
          termOptions={termOptions}
          scheduledRunAt={snapshot.queue.scheduledRunAt}
          armed={armed}
          onTerm={(code) => save({ term: code })}
          onRunAt={(scheduledRunAt) => save({ scheduledRunAt })}
        />
      </div>
    </>
  );
}

function RunSettings({
  term,
  termOptions,
  scheduledRunAt,
  armed,
  onTerm,
  onRunAt,
}: {
  term: string;
  termOptions: readonly TermOption[];
  scheduledRunAt: string;
  armed: boolean;
  onTerm: (code: string) => void;
  onRunAt: (value: string) => void;
}) {
  const ids = useId();
  const items = termOptions.map((t) => ({ value: t.code, label: t.name }));
  return (
    <Card
      aria-labelledby={`${ids}-heading`}
      className="gap-4 p-5"
      render={<aside />}
    >
      <h2 id={`${ids}-heading`} className="text-base font-medium">
        When to register
      </h2>
      <Field>
        <FieldLabel htmlFor={`${ids}-term`}>Term</FieldLabel>
        <Select
          items={items}
          value={term || null}
          disabled={armed}
          onValueChange={(code) => code && onTerm(code)}
        >
          <SelectTrigger id={`${ids}-term`} className="w-full">
            <SelectValue placeholder="Choose a term" />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${ids}-at`}>Register at</FieldLabel>
        <Input
          id={`${ids}-at`}
          type="datetime-local"
          step={1}
          value={scheduledRunAt}
          disabled={armed}
          onChange={(e) => onRunAt(e.target.value)}
        />
        <FieldDescription>Find it in TUportal.</FieldDescription>
      </Field>
      <p className="rounded-2xl bg-muted/50 p-3 text-xs text-foreground/70">
        It registers once and doesn't retry or swap in backups.
      </p>
    </Card>
  );
}
