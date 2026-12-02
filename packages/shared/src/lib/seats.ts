/** Seats at or above this count read as "open"; fewer read as "few left". */
export const FEW_SEATS_THRESHOLD = 5;

export type SeatTone = "success" | "warning" | "destructive" | "muted";

/** The Banner section fields a seat reading needs. */
export interface SeatCounts {
  seatsAvailable: number;
  maximumEnrollment: number;
  waitCount: number;
  waitCapacity: number;
  waitAvailable: number;
  /** Of the open seats, those held for certain students (a major, a class year). */
  reservedSeatsAvailable?: number;
  /** False when the department closed the section, whatever its seats. */
  openSection?: boolean;
}

/**
 * Seats any student can take: none in a section the department closed, and
 * none of those held for certain students.
 */
export function seatsForAnyone(
  counts: Pick<
    SeatCounts,
    "seatsAvailable" | "reservedSeatsAvailable" | "openSection"
  >,
): number {
  if (counts.openSection === false) return 0;
  return counts.seatsAvailable - (counts.reservedSeatsAvailable ?? 0);
}

export interface SeatStatus {
  tone: SeatTone;
  /** The word shown with the meter, e.g. "12 open" or "Full · 4 of 10 waitlisted". */
  label: string;
  enrolled: number;
  capacity: number;
}

/**
 * Applies the design's seat rules. Banner reports over-enrolled
 * sections with negative seats; those count as full, never as open.
 */
export function seatStatus(counts: SeatCounts): SeatStatus {
  const capacity = Math.max(0, counts.maximumEnrollment);
  const enrolled = Math.min(
    capacity,
    Math.max(0, capacity - Math.max(0, counts.seatsAvailable)),
  );
  if (counts.openSection === false) {
    return { tone: "muted", label: "Closed", enrolled, capacity };
  }
  const open = Math.max(0, seatsForAnyone(counts));
  const reserved = Math.max(0, counts.seatsAvailable) - open;

  if (open >= FEW_SEATS_THRESHOLD) {
    return { tone: "success", label: `${open} open`, enrolled, capacity };
  }
  if (open > 0) {
    return { tone: "warning", label: `${open} left`, enrolled, capacity };
  }
  if (reserved > 0) {
    return {
      tone: "warning",
      label: `${reserved} reserved`,
      enrolled,
      capacity,
    };
  }
  if (counts.waitAvailable > 0) {
    return {
      tone: "destructive",
      label: `Full · ${counts.waitCount} of ${counts.waitCapacity} waitlisted`,
      enrolled,
      capacity,
    };
  }
  return {
    tone: "muted",
    label: counts.waitCapacity > 0 ? "Closed · waitlist full" : "Closed",
    enrolled,
    capacity,
  };
}
