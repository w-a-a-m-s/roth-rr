import { ReferenceArea } from "recharts";
import {
  CARE_SHADE_COLOR,
  CARE_SHADE_OPACITY,
} from "@/components/results/chartUtils";

/**
 * Shaded bands for the long-term care years. A plain function, not a
 * component, so the `ReferenceArea`s are direct children of the chart.
 */
export function careShadeAreas(areas: { x1: number; x2: number }[]) {
  return areas.map((a) => (
    <ReferenceArea
      key={`care-${a.x1}`}
      x1={a.x1}
      x2={a.x2}
      fill={CARE_SHADE_COLOR}
      fillOpacity={CARE_SHADE_OPACITY}
      strokeOpacity={0}
      ifOverflow="extendDomain"
    />
  ));
}

/** Legend entry under a chart that shades the care years. */
export function CareShadeLegend({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11.5px] text-muted ${className}`}>
      <span
        className="h-2.5 w-2.5 shrink-0 rounded-sm"
        style={{ backgroundColor: CARE_SHADE_COLOR, opacity: 0.45 }}
        aria-hidden
      />
      Long-term care years
    </span>
  );
}
