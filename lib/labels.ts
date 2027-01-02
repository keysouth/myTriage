/** The only labels the agent may give (decided in the brief; "Emergency" is not a type). */
export const TYPES = ["Repair", "Quote", "Billing", "Complaint", "Other"] as const;
export const URGENCIES = ["Urgent", "Non-urgent"] as const;

export type MessageType = (typeof TYPES)[number];
export type Urgency = (typeof URGENCIES)[number];
