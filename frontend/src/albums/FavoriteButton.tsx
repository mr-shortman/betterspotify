/** Star of an album: favorites come first in the library. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Star } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Album, AlbumDetail } from "../lib/types";
import { IconButton } from "../ui/Button";
import { useToast } from "../ui/Toast";

const messages = defineMessages({
  en: { add: "Add to favorites", remove: "Remove from favorites" },
  de: { add: "Zu Favoriten hinzufügen", remove: "Aus Favoriten entfernen" },
});

export function FavoriteButton({ album }: { album: Album }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const show = useToast((state) => state.show);
  const queryClient = useQueryClient();

  function setFavorite(favorite: boolean) {
    queryClient.setQueryData<AlbumDetail>(["album", album.id], (current) => current && { ...current, favorite });
    queryClient.setQueryData<Album[]>(["albums"], (current) =>
      current?.map((item) => (item.id === album.id ? { ...item, favorite } : item)),
    );
  }

  const change = useMutation({
    mutationFn: (favorite: boolean) =>
      favorite ? api.put<void>(`/api/albums/${album.id}/favorite`) : api.delete<void>(`/api/albums/${album.id}/favorite`),
    onMutate: setFavorite,
    onError: (error, favorite) => {
      setFavorite(!favorite);
      show(errorMessage(error, locale));
    },
    onSettled: () => {
      for (const queryKey of [["albums"], ["album"], ["artist"], ["search"]]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
  });

  return (
    <IconButton
      variant="tonal"
      label={t(album.favorite ? "remove" : "add")}
      aria-pressed={album.favorite}
      className={album.favorite ? "text-accent" : ""}
      disabled={change.isPending}
      onClick={() => change.mutate(!album.favorite)}
    >
      <Star size={20} fill={album.favorite ? "currentColor" : "none"} aria-hidden="true" />
    </IconButton>
  );
}
