import { Suspense } from "react";
import { BookingConfirmed } from "@/components/booking/booking-confirmed";

export default function BookedPage({ params }: PageProps<"/demo/booked/[id]">) {
  return (
    <div className="bg-aurora min-h-dvh">
      <Suspense fallback={<div className="p-10 text-center text-muted">Loading your booking…</div>}>
        {params.then(({ id }) => (
          <BookingConfirmed id={id} />
        ))}
      </Suspense>
    </div>
  );
}
