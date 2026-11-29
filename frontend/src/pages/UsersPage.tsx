import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";

import { getErrorMessage } from "../api/client";
import {
  createUser,
  deleteUser,
  listUsers,
  updateUser,
  type UserCreatePayload,
  type UserRecord,
  type UserUpdatePayload,
} from "../api/users";
import {
  Badge,
  Banner,
  Btn,
  Card,
  Empty,
  Field,
  Icon,
  Input,
  PageHeader,
  StatCard,
} from "../components/ds";
import { Modal } from "../components/ui/Modal";
import { Select } from "../components/ui/Select";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { usePageTitle } from "../utils/usePageTitle";

interface UserFormModalProps {
  open: boolean;
  onClose: () => void;
  initial: UserRecord | null;
  onSaved: () => void;
}

function UserFormModal({ open, onClose, initial, onSaved }: UserFormModalProps) {
  const { showToast } = useToast();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("user");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initial) {
      setFullName(initial.full_name);
      setEmail(initial.email);
      setRole(initial.role === "admin" ? "admin" : "user");
      setPassword("");
    } else {
      setFullName("");
      setEmail("");
      setPassword("");
      setRole("user");
    }
    setError(null);
  }, [initial, open]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);

    try {
      if (initial) {
        const payload: UserUpdatePayload = { full_name: fullName, email, role };
        if (password) payload.password = password;
        await updateUser(initial.id, payload);
        showToast("User updated", "success");
      } else {
        const payload: UserCreatePayload = { full_name: fullName, email, password, role };
        await createUser(payload);
        showToast("User created", "success");
      }

      onSaved();
      onClose();
    } catch (err: unknown) {
      setError(getErrorMessage(err, "Failed to save user."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={initial ? "Edit Team Member" : "Add Team Member"}
      eyebrow="Workspace"
    >
      <form onSubmit={handleSubmit} className="stack-5">
        <div
          style={{
            borderRadius: "var(--r-md)",
            border: "1px solid var(--border)",
            background: "var(--surface-soft)",
            padding: 16,
          }}
        >
          <p className="eyebrow">Access profile</p>
          <p style={{ marginTop: 4, fontSize: 14, fontWeight: 600, color: "var(--ink)" }}>
            {initial ? "Update user permissions and credentials" : "Create a new workspace user"}
          </p>
          <p style={{ marginTop: 4, fontSize: 12.5, color: "var(--muted)" }}>
            Admins can manage users and workspace settings. Users can run scrapes and export fares.
          </p>
        </div>

        <div className="ds-grid ds-g-2">
          <Field label="Full Name">
            <Input
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
              autoFocus
            />
          </Field>

          <Field label="Role">
            <Select value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="user">User</option>
              <option value="admin">Admin</option>
            </Select>
          </Field>

          <div style={{ gridColumn: "1 / -1" }}>
            <Field label="Email">
              <Input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                placeholder="name@company.com"
              />
            </Field>
          </div>

          <div style={{ gridColumn: "1 / -1" }}>
            <Field
              label="Password"
              hint={
                initial
                  ? "Leave blank to keep the current password."
                  : "Use at least 12 characters."
              }
            >
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required={!initial}
                minLength={12}
                placeholder={initial ? "Enter a new password only if needed" : "At least 12 characters"}
              />
            </Field>
          </div>
        </div>

        {error ? (
          <Banner tone="danger" title="Could not save user">
            {error}
          </Banner>
        ) : null}

        <div
          className="ds-row ds-between ds-wrap ds-gap-3"
          style={{ borderTop: "1px solid var(--border)", paddingTop: 16 }}
        >
          <span style={{ fontSize: 12, color: "var(--muted)" }}>
            Changes apply immediately after saving.
          </span>
          <div className="ds-row ds-gap-2">
            <Btn type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Btn>
            <Btn type="submit" loading={saving}>
              {initial ? "Save Changes" : "Create User"}
            </Btn>
          </div>
        </div>
      </form>
    </Modal>
  );
}

function initials(name: string) {
  return name
    .split(" ")
    .map((part) => part[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

export function UsersPage() {
  usePageTitle("User Management");
  const { user: currentUser } = useAuth();
  const navigate = useNavigate();
  const { showToast } = useToast();

  const [users, setUsers] = useState<UserRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<UserRecord | null>(null);
  const [confirmUser, setConfirmUser] = useState<UserRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (currentUser && currentUser.role !== "admin") {
      navigate("/");
    }
  }, [currentUser, navigate]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      setUsers(await listUsers());
    } catch (err) {
      const msg = getErrorMessage(err, "Failed to load users.");
      setLoadError(msg);
      showToast(msg, "error");
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  function openAdd() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(user: UserRecord) {
    setEditing(user);
    setModalOpen(true);
  }

  async function handleDeleteConfirm() {
    if (!confirmUser) return;
    setDeleting(true);

    try {
      await deleteUser(confirmUser.id);
      setUsers((prev) => prev.filter((item) => item.id !== confirmUser.id));
      showToast("User deleted", "success");
    } catch (err) {
      showToast(getErrorMessage(err, "Failed to delete user"), "error");
    } finally {
      setDeleting(false);
      setConfirmUser(null);
    }
  }

  const counts = useMemo(() => {
    const adminCount = users.filter((user) => user.role === "admin").length;
    return {
      total: users.length,
      adminCount,
      userCount: Math.max(users.length - adminCount, 0),
    };
  }, [users]);

  return (
    <div className="stack-6">
      <PageHeader
        eyebrow="Workspace"
        title="User Management"
        subtitle="Manage who can access the tracker and which users can administer the workspace."
      >
        <Btn variant="primary" size="sm" icon="userplus" onClick={openAdd}>
          Add User
        </Btn>
      </PageHeader>

      <div className="ds-grid ds-g-3">
        <StatCard label="Total users" value={counts.total} icon="users" />
        <StatCard label="Admins" value={counts.adminCount} icon="shield" />
        <StatCard label="Users" value={counts.userCount} icon="mail" />
      </div>

      {loadError ? (
        <Banner tone="danger" title="Could not load users">
          {loadError}
        </Banner>
      ) : null}

      <Card pad0 className="overflow-hidden">
        <div style={{ borderBottom: "1px solid var(--border)", padding: "18px 20px" }}>
          <h2 style={{ fontSize: 15, fontWeight: 600, color: "var(--ink)" }}>
            Workspace Members
          </h2>
          <p style={{ marginTop: 2, fontSize: 12.5, color: "var(--muted)" }}>
            Current access and role assignments.
          </p>
        </div>

        {loading ? (
          <div style={{ padding: "48px 20px", textAlign: "center", fontSize: 13.5, color: "var(--muted)" }}>
            Loading users…
          </div>
        ) : users.length === 0 ? (
          <Empty
            icon="users"
            title="No users added yet"
            text="Create a user to start assigning workspace access."
          />
        ) : (
          <div className="tbl-wrap" style={{ border: "none", borderRadius: 0 }}>
            <table className="tbl">
              <thead>
                <tr>
                  <th>Full Name</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Created</th>
                  <th style={{ textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => {
                  const isCurrent = user.id === currentUser?.id;
                  const isAdmin = user.role === "admin";

                  return (
                    <tr key={user.id}>
                      <td>
                        <div className="ds-row ds-gap-3">
                          <div
                            style={{
                              width: 32,
                              height: 32,
                              borderRadius: "50%",
                              background: "var(--accent-50)",
                              color: "var(--accent-700)",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              fontSize: 12,
                              fontWeight: 700,
                              flexShrink: 0,
                            }}
                          >
                            {initials(user.full_name)}
                          </div>
                          <div className="ds-row ds-gap-2" style={{ fontWeight: 600, color: "var(--ink)" }}>
                            <span>{user.full_name}</span>
                            {isCurrent ? <Badge tone="accent">You</Badge> : null}
                          </div>
                        </div>
                      </td>
                      <td style={{ color: "var(--text-soft)" }}>{user.email}</td>
                      <td>
                        <Badge tone={isAdmin ? "accent" : "neutral"}>
                          <Icon name={isAdmin ? "shield" : "mail"} size={12} />
                          {isAdmin ? "Admin" : "User"}
                        </Badge>
                      </td>
                      <td style={{ color: "var(--muted)" }}>
                        {new Date(user.created_at).toLocaleDateString()}
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <div className="ds-row ds-gap-2" style={{ justifyContent: "flex-end" }}>
                          <Btn variant="secondary" size="sm" icon="pencil" onClick={() => openEdit(user)}>
                            Edit
                          </Btn>
                          {!isCurrent ? (
                            <Btn variant="danger" size="sm" icon="trash" onClick={() => setConfirmUser(user)}>
                              Delete
                            </Btn>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <UserFormModal open={modalOpen} onClose={() => setModalOpen(false)} initial={editing} onSaved={load} />

      {confirmUser ? (
        <Modal open={true} onClose={() => setConfirmUser(null)} title="Delete User" eyebrow="Workspace">
          <div className="stack-5">
            <Banner tone="danger" title={`Remove ${confirmUser.full_name}?`}>
              This will permanently revoke access for <strong>{confirmUser.email}</strong>.
            </Banner>

            <div className="ds-row ds-gap-2" style={{ justifyContent: "flex-end" }}>
              <Btn variant="secondary" onClick={() => setConfirmUser(null)}>
                Cancel
              </Btn>
              <Btn variant="danger" onClick={handleDeleteConfirm} loading={deleting}>
                Delete User
              </Btn>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
