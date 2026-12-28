import React from "react";
import { isTestDatabase } from "../utils/testDatabase";

/** "TEST" on every page when the app is connected to a database other than the live one. */
export default function TestDatabaseLabel() {
  if (!isTestDatabase(import.meta.env?.VITE_SUPABASE_URL)) return null;
  return (
    <div data-testid="test-database-label" role="note"
      className="fixed bottom-2 left-2 lg:left-[calc(var(--side-left,0px)+0.5rem)] z-[1300] pointer-events-none rounded-md bg-red-600 text-white text-xs font-semibold px-3 py-1.5 shadow-lg">
      TEST – not the live CRM · نسخة تجريبية
    </div>
  );
}
