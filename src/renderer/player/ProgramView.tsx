// TODO lot C: program monitor (active angle video, driven by the project clock).
import { useStore } from '../store';

export function ProgramView() {
  const active = useStore((s) => s.activeAngle);
  return (
    <div className="placeholder" data-angle={active ?? undefined}>
      Programme{active ? ` · angle ${active}` : ''}
    </div>
  );
}
