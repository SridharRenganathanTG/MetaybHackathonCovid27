import { ScheduleForm } from "@/components/booking/schedule-form";

export default function SchedulePage() {
  return (
    <div className="bg-aurora relative min-h-dvh">
      <div className="bg-grid pointer-events-none absolute inset-0 [mask-image:radial-gradient(80%_70%_at_50%_20%,black,transparent)]" />
      <div className="relative">
        <ScheduleForm />
      </div>
    </div>
  );
}
