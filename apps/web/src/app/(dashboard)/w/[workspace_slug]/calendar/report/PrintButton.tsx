'use client';

import { Printer } from 'lucide-react';

export default function PrintButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="inline-flex items-center gap-1.5 rounded-md bg-cta text-cta-foreground px-3 py-1.5 text-[12px] font-semibold"
    >
      <Printer className="w-3.5 h-3.5" /> Print or save as PDF
    </button>
  );
}
