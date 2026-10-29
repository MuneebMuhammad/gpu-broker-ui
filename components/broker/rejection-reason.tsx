export function RejectionReason({ reason }: { reason: string | null }) {
  return (
    <section className="rejection-reason" aria-label="Reason for rejection">
      <h2>Reason for rejection</h2>
      <p>{reason?.trim() || "No rejection reason was recorded."}</p>
    </section>
  );
}
