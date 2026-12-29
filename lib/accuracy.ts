import type { MessageType, Urgency } from "./labels.ts";

export interface ExpectedLabel {
  id: string;
  set: "tune" | "held_back" | "held_back_v2" | "held_back_v3";
  type: MessageType;
  urgency: Urgency;
}

/** What the labeler returned for one message. A missing or invalid result counts as wrong. */
export interface PredictedLabel {
  id: string;
  type: MessageType;
  urgency: Urgency;
}

export interface Score {
  set: ExpectedLabel["set"];
  count: number;
  /** Urgent messages labeled non-urgent (or not labeled at all). Must be zero. */
  missedUrgent: string[];
  /** Non-urgent messages labeled urgent. */
  falseAlarms: string[];
  falseAlarmRate: number;
  typeAccuracy: number;
  wrongType: { id: string; expected: MessageType; got: MessageType | null }[];
  passed: boolean;
  failures: string[];
}

/**
 * Targets from the brief's "Finished means". Change them before testing starts, not after.
 * False alarms: the brief said "at most 1 in 10", but the held-back set has only about
 * 8 non-urgent messages, which made that zero. Ray set it to at most 1 (2026-12-28).
 */
export const TARGETS = { maxFalseAlarms: 1, minTypeAccuracy: 0.9 };

export function score(
  expected: ExpectedLabel[],
  predicted: PredictedLabel[],
  set: ExpectedLabel["set"] = "held_back",
): Score {
  const rows = expected.filter((e) => e.set === set);
  const byId = new Map(predicted.map((p) => [p.id, p]));
  const missedUrgent: string[] = [];
  const falseAlarms: string[] = [];
  const wrongType: Score["wrongType"] = [];
  let nonUrgent = 0;

  for (const e of rows) {
    const p = byId.get(e.id);
    if (e.urgency === "Urgent" && p?.urgency !== "Urgent") missedUrgent.push(e.id);
    if (e.urgency === "Non-urgent") {
      nonUrgent++;
      if (p?.urgency === "Urgent") falseAlarms.push(e.id);
    }
    if (p?.type !== e.type) wrongType.push({ id: e.id, expected: e.type, got: p?.type ?? null });
  }

  const falseAlarmRate = nonUrgent ? falseAlarms.length / nonUrgent : 0;
  const typeAccuracy = rows.length ? (rows.length - wrongType.length) / rows.length : 0;
  const failures: string[] = [];
  if (missedUrgent.length) failures.push(`Missed urgent: ${missedUrgent.join(", ")}`);
  if (falseAlarms.length > TARGETS.maxFalseAlarms) {
    failures.push(`False alarms ${falseAlarms.length} of ${nonUrgent} non-urgent (more than ${TARGETS.maxFalseAlarms})`);
  }
  if (typeAccuracy < TARGETS.minTypeAccuracy) {
    failures.push(`Type accuracy ${(typeAccuracy * 100).toFixed(0)}% (under 90%)`);
  }

  return {
    set, count: rows.length, missedUrgent, falseAlarms, falseAlarmRate,
    typeAccuracy, wrongType, passed: failures.length === 0, failures,
  };
}

/** A change ships only if no urgent message is missed and type accuracy doesn't drop. */
export function canShip(previous: Score | null, current: Score): { ships: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (current.missedUrgent.length) reasons.push("An urgent message was missed");
  if (previous && current.typeAccuracy < previous.typeAccuracy) {
    reasons.push(
      `Type accuracy dropped from ${(previous.typeAccuracy * 100).toFixed(0)}% to ${(current.typeAccuracy * 100).toFixed(0)}%`,
    );
  }
  return { ships: reasons.length === 0, reasons };
}
