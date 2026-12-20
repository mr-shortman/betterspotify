/** Admin user management: role changes and deletion (SPEC §2, appendix B "Invites and users"). */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useMe } from "../auth/useMe";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import type { AdminUser, Role, User } from "../lib/types";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";

const messages = defineMessages({
  en: {
    heading: "Users",
    username: "Username",
    role: "Role",
    roleUser: "User",
    roleAdmin: "Admin",
    tracks: "Tracks",
    created: "Created",
    delete: "Delete",
    deleteTitle: "Delete user",
    deleteMessage:
      "Delete {username}? Their playlists, likes and history are deleted; imported tracks stay and can then only be deleted by admins.",
    error: "Something went wrong.",
  },
  de: {
    heading: "Nutzer",
    username: "Benutzername",
    role: "Rolle",
    roleUser: "Nutzer",
    roleAdmin: "Admin",
    tracks: "Titel",
    created: "Angelegt",
    delete: "Löschen",
    deleteTitle: "Nutzer löschen",
    deleteMessage:
      "{username} löschen? Die Playlists, Likes und der Verlauf werden gelöscht; importierte Titel bleiben und können dann nur von Admins gelöscht werden.",
    error: "Etwas ist schiefgelaufen.",
  },
});

export function UsersSection() {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const me = useMe();
  const queryClient = useQueryClient();
  const [deleteTarget, setDeleteTarget] = useState<AdminUser | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const users = useQuery({
    queryKey: ["admin", "users"],
    queryFn: () => api.get<AdminUser[]>("/api/users"),
  });

  const patchRole = useMutation({
    mutationFn: ({ id, role }: { id: number; role: Role }) =>
      api.patch<User>(`/api/users/${id}`, { role }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      void queryClient.invalidateQueries({ queryKey: ["me"] });
    },
    onError: (error) => setActionError(errorMessage(error, locale)),
  });

  const deleteUser = useMutation({
    mutationFn: (id: number) => api.delete<void>(`/api/users/${id}`),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "stats"] });
    },
    onError: (error) => setActionError(errorMessage(error, locale)),
  });

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{t("heading")}</h2>
      {users.isPending && <Spinner />}
      {users.isError && (
        <p className="text-sm text-red-400">{errorMessage(users.error, locale)}</p>
      )}
      {users.data && (
        <div className="overflow-x-auto rounded-lg border border-surface-hover">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-surface-hover text-left text-text-muted">
                <th className="px-4 py-2 font-medium">{t("username")}</th>
                <th className="px-4 py-2 font-medium">{t("role")}</th>
                <th className="px-4 py-2 font-medium">{t("tracks")}</th>
                <th className="px-4 py-2 font-medium">{t("created")}</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {users.data.map((user) => (
                <tr key={user.id} className="border-b border-surface-hover last:border-b-0">
                  <td className="px-4 py-2 font-medium">{user.username}</td>
                  <td className="px-4 py-2">
                    <select
                      aria-label={`${t("role")}: ${user.username}`}
                      className="rounded border border-surface-hover bg-surface px-2 py-1"
                      value={user.role}
                      disabled={patchRole.isPending}
                      onChange={(event) =>
                        patchRole.mutate({ id: user.id, role: event.target.value as Role })
                      }
                    >
                      <option value="user">{t("roleUser")}</option>
                      <option value="admin">{t("roleAdmin")}</option>
                    </select>
                  </td>
                  <td className="px-4 py-2">{user.track_count}</td>
                  <td className="px-4 py-2 text-text-muted">{formatDateTime(user.created_at, locale)}</td>
                  <td className="px-4 py-2 text-right">
                    {me.data?.id !== user.id && (
                      <Button
                        size="sm"
                        variant="danger"
                        aria-label={`${t("delete")}: ${user.username}`}
                        onClick={() => setDeleteTarget(user)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        {t("delete")}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {actionError !== null && (
        <p className="text-sm text-red-400" role="alert">
          {actionError}
        </p>
      )}
      <ConfirmDialog
        open={deleteTarget !== null}
        title={t("deleteTitle")}
        message={deleteTarget ? t("deleteMessage", { username: deleteTarget.username }) : ""}
        confirmLabel={t("delete")}
        danger
        onConfirm={() => deleteUser.mutate(deleteTarget?.id ?? -1)}
        onClose={() => setDeleteTarget(null)}
      />
    </section>
  );
}