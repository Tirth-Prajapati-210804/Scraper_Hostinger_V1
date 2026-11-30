import { Badge, Btn, Icon } from "./ds";
import type { RouteGroup } from "../types/route-group";
import { Modal } from "./ui/Modal";

interface DeleteRouteGroupModalProps {
  group: RouteGroup | null;
  deleting: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export function DeleteRouteGroupModal({
  group,
  deleting,
  onClose,
  onConfirm,
}: DeleteRouteGroupModalProps) {
  if (!group) return null;

  const routeLabel = `${group.origins[0] ?? "-"} → ${group.destinations[0] ?? "-"}`;
  const tripType = group.trip_type === "multi_city" ? "Multi City" : "Round Trip";

  return (
    <Modal open={true} onClose={onClose} title="Delete Route Group" eyebrow="Route Groups" size="md">
      <div className="stack-5">
        <div
          className="ds-row ds-start ds-gap-3"
          style={{
            borderRadius: "var(--r-md)",
            border: "1px solid var(--danger-bd)",
            background: "var(--danger-bg)",
            padding: 16,
          }}
        >
          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: "var(--r-sm)",
              background: "var(--surface)",
              border: "1px solid var(--danger-bd)",
              color: "var(--danger)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Icon name="trash" size={16} />
          </div>
          <div className="min-w-0 stack-1">
            <div style={{ fontSize: 14, fontWeight: 600, color: "var(--ink)" }}>{group.name}</div>
            <div className="ds-row ds-wrap ds-gap-1" style={{ marginTop: 4 }}>
              <span className="codetag">{routeLabel}</span>
              <Badge tone="accent">{tripType}</Badge>
              <Badge tone="neutral">{group.currency}</Badge>
            </div>
            <p style={{ marginTop: 8, fontSize: 13, lineHeight: 1.5, color: "var(--text-soft)" }}>
              All collected fares, progress history, and scrape logs for this group will be
              permanently removed.
            </p>
          </div>
        </div>

        <div className="ds-row ds-gap-2" style={{ justifyContent: "flex-end" }}>
          <Btn variant="secondary" onClick={onClose} disabled={deleting}>
            Cancel
          </Btn>
          <Btn variant="danger" icon="trash" onClick={onConfirm} loading={deleting}>
            Delete Group
          </Btn>
        </div>
      </div>
    </Modal>
  );
}
