'use client';

import { REPORT_REGIONS, type ReportRegion } from '../../lib/report-regions';

export function RegionTabs({ value, onChange }: { value: ReportRegion; onChange: (value: ReportRegion) => void }) {
  return <div role="tablist" aria-label="Reporting region" className="report-region-tabs">
    {REPORT_REGIONS.map((region, index) => <button type="button" role="tab" id={`region-tab-${index}`} key={region}
      aria-controls="region-panel" aria-selected={value === region} tabIndex={value === region ? 0 : -1}
      onClick={() => onChange(region)} onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index;
        onChange(REPORT_REGIONS[next]);
        document.getElementById(`region-tab-${next}`)?.focus();
      }}>{region}</button>)}
  </div>;
}
