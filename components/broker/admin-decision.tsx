"use client";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, CircleAlert, LoaderCircle, RefreshCw, X } from "lucide-react";
import { decideRequest } from "@/app/admin/actions";
import { MAX_REJECTION_REASON_LENGTH, REVIEWABLE_STATES } from "@/lib/broker";

export function AdminDecision({
  id,
  status,
  updatedAt,
}: {
  id: string;
  status: number | null;
  updatedAt: string | null;
}) {
  const router = useRouter();
  const locked = useRef(false);
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<5 | 6 | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const reasonId = useId();
  const reasonInput = useRef<HTMLTextAreaElement>(null);
  const rejectButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (rejecting) reasonInput.current?.focus();
  }, [rejecting]);
  if (saved || !REVIEWABLE_STATES.some((s) => s === status))
    return (
      <div className="admin-decision-locked" role="status">
        {saved === 5 || status === 5
          ? "Approved. This decision is read-only."
          : saved === 6 || status === 6
            ? "Rejected. This decision is read-only."
            : "This request is read-only; provisioning has already started."}
      </div>
    );
  function decide(decision: "approve" | "reject") {
    if (locked.current) return;
    if (
      decision === "reject" &&
      (!reason.trim() || reason.trim().length > MAX_REJECTION_REASON_LENGTH)
    ) {
      setReasonError(
        `Enter a rejection reason between 1 and ${MAX_REJECTION_REASON_LENGTH} characters.`,
      );
      reasonInput.current?.focus();
      return;
    }
    locked.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const response = await decideRequest(
          id,
          updatedAt,
          decision,
          decision === "reject" ? reason : undefined,
        );
        if (!response.ok) {
          setError(response.error);
          return;
        }
        setSaved(response.status);
        router.refresh();
      } catch {
        setError(
          "The decision could not be confirmed. Refresh to check its status before retrying.",
        );
      } finally {
        locked.current = false;
      }
    });
  }
  return (
    <section className="admin-decision">
      <div>
        <h2>Review decision</h2>
        <p>
          Record your decision for this submitted configuration. Decisions are
          final.
        </p>
      </div>
      {error && (
        <div className="chat-error" role="alert">
          <CircleAlert size={16} />
          <span>{error}</span>
          <button
            disabled={busy}
            onClick={() => {
              setError(null);
              router.refresh();
            }}
          >
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      )}
      <div className="review-actions">
        <button
          ref={rejectButton}
          className="reject-button"
          disabled={busy || !!error}
          aria-expanded={rejecting}
          aria-controls={rejecting ? `${reasonId}-form` : undefined}
          onClick={() => {
            setRejecting(true);
            reasonInput.current?.focus();
          }}
        >
          <X size={16} /> Reject request
        </button>
        <button
          className="primary-button"
          disabled={busy || !!error || rejecting}
          onClick={() => decide("approve")}
        >
          {busy ? (
            <LoaderCircle size={16} className="spin" />
          ) : (
            <Check size={16} />
          )}{" "}
          {busy ? "Saving decision…" : "Approve request"}
        </button>
      </div>
      {rejecting && (
        <form
          id={`${reasonId}-form`}
          className="rejection-form"
          onSubmit={(event) => {
            event.preventDefault();
            decide("reject");
          }}
        >
          <label htmlFor={reasonId}>
            Reason for rejection <span>(required)</span>
          </label>
          <p id={`${reasonId}-hint`}>
            Explain why this request is being rejected. The researcher will see
            this message.
          </p>
          <textarea
            ref={reasonInput}
            id={reasonId}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              setReasonError(null);
            }}
            required
            maxLength={MAX_REJECTION_REASON_LENGTH}
            rows={4}
            disabled={busy}
            aria-invalid={!!reasonError}
            aria-describedby={`${reasonId}-hint ${reasonId}-count${reasonError ? ` ${reasonId}-error` : ""}`}
          />
          <span id={`${reasonId}-count`} className="rejection-count">
            {reason.length} / {MAX_REJECTION_REASON_LENGTH} characters
          </span>
          {reasonError && (
            <p
              id={`${reasonId}-error`}
              className="rejection-input-error"
              role="alert"
            >
              {reasonError}
            </p>
          )}
          <div className="review-actions">
            <button
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={() => {
                setRejecting(false);
                setReason("");
                setReasonError(null);
                rejectButton.current?.focus();
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="reject-button"
              disabled={busy || !!error || !reason.trim()}
            >
              {busy ? (
                <LoaderCircle size={16} className="spin" />
              ) : (
                <X size={16} />
              )}{" "}
              {busy ? "Saving rejection…" : "Confirm rejection"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
