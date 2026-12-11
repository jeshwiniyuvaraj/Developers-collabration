import { useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PagedItems, SelectField } from "./workspace-controls";
import { workspaceApi } from "./workspaces-api";

const loadWorkspaces = (cursor: string | undefined, signal: AbortSignal) =>
  workspaceApi.list("", cursor, signal);

export function WorkspaceSwitcher({
  selected,
  name,
  destination,
}: {
  selected?: string;
  name?: string;
  destination: (workspaceId: string) => string;
}) {
  const navigate = useNavigate();
  const panel = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(!selected);
  return (
    <div
      className="workspace-switcher"
      onKeyDown={(event) => {
        if (selected && open && event.key === "Escape") {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      {selected && (
        <button
          type="button"
          className="secondary"
          aria-expanded={open}
          aria-controls={open ? panel : undefined}
          ref={trigger}
          onClick={() => setOpen(!open)}
        >
          Switch workspace
        </button>
      )}
      {open && (
        <div className="tile workspace-flow workspace-switch" id={panel}>
          <PagedItems
            load={loadWorkspaces}
            empty="No workspaces are available."
            render={(items) => (
              <SelectField
                label="Choose workspace"
                value={selected ?? ""}
                onChange={(event) => {
                  const id = event.currentTarget.value;
                  if (items.some((item) => item.id === id)) {
                    setOpen(false);
                    void navigate(destination(id));
                  }
                }}
              >
                <option value="" disabled>
                  Select a workspace
                </option>
                {selected && !items.some((item) => item.id === selected) && (
                  <option value={selected}>
                    {name ?? "Current workspace"}
                  </option>
                )}
                {items.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name} ({item.slug})
                  </option>
                ))}
              </SelectField>
            )}
          />
          <Link to="/workspaces">All workspaces</Link>
        </div>
      )}
    </div>
  );
}
