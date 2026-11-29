import React from "react";
import Icon from "./AppIcon";

/**
 * Under a by-customer target's customer list: why it cannot be saved as it
 * stands (export and local customers together), or that the export lookup is
 * still running. Nothing otherwise. See utils/targetExportDivision.js.
 */
export default function TargetExportNotice({ lock }) {
  if (!lock || !lock.blockMessage) return null;
  if (lock.checking) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="target-export-checking">
        {lock.blockMessage}
      </p>
    );
  }
  return (
    <div
      className="flex items-start gap-2 p-3 rounded-lg border border-destructive/30 bg-destructive/10 text-sm text-destructive"
      role="alert"
      data-testid="target-export-mixed"
    >
      <Icon name="AlertCircle" size={16} className="mt-0.5 flex-shrink-0" />
      <span>{lock.blockMessage}</span>
    </div>
  );
}
