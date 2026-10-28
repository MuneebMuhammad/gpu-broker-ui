"use client";

import { useRef, useState, useTransition } from "react";
import { ThumbsUp, ThumbsDown } from "lucide-react";
import { reactToRequest } from "@/app/reaction-actions";
import type { RequestRow } from "@/lib/broker";

type Props = {
  row: Pick<
    RequestRow,
    "request_id" | "updated_at" | "researcher_reaction" | "admin_reaction"
  >;
  role: "researcher" | "admin";
  compact?: boolean;
  disabled?: boolean;
};

export function RequestFeedback({
  row,
  role,
  compact = false,
  disabled = false,
}: Props) {
  const initial =
    (role === "admin" ? row.admin_reaction : row.researcher_reaction) ?? null;
  return (
    <ReactionControl
      key={`${row.request_id}-${row.updated_at}-${initial}`}
      id={row.request_id}
      version={row.updated_at}
      initial={initial}
      role={role}
      compact={compact}
      disabled={disabled}
    />
  );
}

function ReactionControl({
  id,
  version,
  initial,
  role,
  compact,
  disabled,
}: {
  id: string;
  version: string | null;
  initial: boolean | null;
  role: "researcher" | "admin";
  compact: boolean;
  disabled: boolean;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const lock = useRef(false);
  function react(next: boolean) {
    if (lock.current || disabled) return;
    lock.current = true;
    setError(null);
    setSaved(false);
    const selected = value === next ? null : next;
    startTransition(async () => {
      try {
        const response = await reactToRequest(id, role, selected, version);
        if (!response.ok) {
          setError(response.error);
          return;
        }
        setValue(response.value);
        setSaved(true);
      } catch {
        setError("Feedback could not be confirmed. Please try again.");
      } finally {
        lock.current = false;
      }
    });
  }
  return (
    <div className={`request-feedback ${compact ? "compact" : ""}`}>
      {!compact && (
        <div>
          <h3>Was the agent’s response helpful?</h3>
          <p>
            {role === "admin" ? "Admin" : "Researcher"} feedback · Separate from
            request approval
          </p>
        </div>
      )}
      <div
        className="reaction-controls"
        role="group"
        aria-label={`${role === "admin" ? "Admin" : "Researcher"} feedback for request ${id}`}
        aria-busy={pending}
      >
        {[
          { choice: true, Icon: ThumbsUp, label: "Thumbs up", text: "Helpful" },
          {
            choice: false,
            Icon: ThumbsDown,
            label: "Thumbs down",
            text: "Not helpful",
          },
        ].map(({ choice, Icon, label, text }) => (
          <button
            type="button"
            key={label}
            className={`reaction-button ${value === choice ? (choice ? "positive selected" : "negative selected") : ""}`}
            aria-label={`${label} for request ${id}`}
            aria-pressed={value === choice}
            title={
              value === choice ? `Clear ${text.toLowerCase()} rating` : text
            }
            disabled={pending || disabled}
            onClick={() => react(choice)}
          >
            <Icon size={16} />
            {!compact && <span>{text}</span>}
          </button>
        ))}
      </div>
      <span className="reaction-save-status" role="status">
        {pending
          ? "Saving…"
          : saved
            ? value === null
              ? "Feedback cleared"
              : "Feedback saved"
            : ""}
      </span>
      {error && (
        <p className="reaction-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
