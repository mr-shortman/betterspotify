/** Content of the "Party" panel: who is there, who may come and where the music is heard. */
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Crown, LogOut, Metronome, QrCode as QrIcon, User, UserPlus, Volume2, X } from "lucide-react";
import { useMe } from "../auth/useMe";
import { defineMessages, useT } from "../i18n";
import { api } from "../lib/api";
import { canSpeakInParty, clientId, deviceId, deviceType, useDeviceName } from "../lib/device";
import type { Device, Party, PartySpeaker, Target } from "../lib/types";
import { CrossfadeControl } from "../player/CrossfadeControl";
import { DEVICE_ICONS } from "../player/deviceIcons";
import { fill } from "../player/sliders";
import { usePlayer } from "../player/store";
import { Button, IconButton } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { InviteDialog } from "./InviteDialog";
import { OffsetSlider } from "./OffsetSlider";
import { ShareDialog } from "./ShareDialog";
import { partyOf, partySync, useParty } from "./sync";
import { useAction } from "./useAction";

const messages = defineMessages({
  en: {
    title: "Party of {name}",
    mine: "Your party",
    count: "{count} people",
    one: "Only you so far",
    speakers: "Speakers",
    noSpeaker: "Switch on a speaker to hear the music.",
    thisDevice: "This device",
    playAlong: "Play on {name}",
    volume: "Volume of {name}",
    of: "from {name}",
    switchOff: "Switch off {name}",
    offline: "Not reachable",
    outdated: "Update the app first",
    offsetHint: "For a device that is not in time with the others, for example with Bluetooth.",
    calibrate: "Match by ear",
    endCalibration: "Stop ticking",
    calibrateNeedsTwo: "Switch on a second device to match them.",
    music: "Music",
    crossfadeHint: "For everybody in the party. Speakers such as Chromecast or Sonos cannot fade.",
    people: "People",
    host: "Host",
    guest: "Anonymous guest",
    guestLabel: "Guest",
    invited: "Invited",
    invite: "Invite people",
    remove: "Remove {name}",
    guests: "Guests with a link",
    guestsHint: "Without an account; they can add songs.",
    showLink: "Show link and QR code",
    leave: "Leave the party",
    end: "End the party",
    endText: "The music stops for everybody. Your own queue comes back.",
    closeGuests: "Remove the guests?",
    closeGuestsText: "The link stops working and the {count} guests leave the party. Their songs stay in the queue.",
    closeGuestsConfirm: "Remove guests",
  },
  de: {
    title: "Party von {name}",
    mine: "Deine Party",
    count: "{count} Leute",
    one: "Bisher nur du",
    speakers: "Lautsprecher",
    noSpeaker: "Schalte einen Lautsprecher ein, um die Musik zu hören.",
    thisDevice: "Dieses Gerät",
    playAlong: "Auf {name} abspielen",
    volume: "Lautstärke von {name}",
    of: "von {name}",
    switchOff: "{name} ausschalten",
    offline: "Nicht erreichbar",
    outdated: "Erst die App aktualisieren",
    offsetHint: "Für ein Gerät, das nicht im Takt der anderen ist, zum Beispiel mit Bluetooth.",
    calibrate: "Nach Gehör abgleichen",
    endCalibration: "Ticken beenden",
    calibrateNeedsTwo: "Schalte ein zweites Gerät ein, um sie abzugleichen.",
    music: "Musik",
    crossfadeHint: "Für alle in der Party. Lautsprecher wie Chromecast oder Sonos können nicht überblenden.",
    people: "Leute",
    host: "Gastgeber",
    guest: "Anonymer Gast",
    guestLabel: "Gast",
    invited: "Eingeladen",
    invite: "Leute einladen",
    remove: "{name} entfernen",
    guests: "Gäste mit Link",
    guestsHint: "Ohne Konto; sie können Songs hinzufügen.",
    showLink: "Link und QR-Code zeigen",
    leave: "Party verlassen",
    end: "Party beenden",
    endText: "Die Musik hört für alle auf. Deine eigene Warteschlange kommt zurück.",
    closeGuests: "Gäste entfernen?",
    closeGuestsText:
      "Der Link funktioniert nicht mehr und die {count} Gäste verlassen die Party. Ihre Songs bleiben in der Warteschlange.",
    closeGuestsConfirm: "Gäste entfernen",
  },
});

interface SpeakerRowProps {
  type: Target["type"];
  name: string;
  hint?: string | undefined;
  /** The speaker while it is switched on. */
  speaker: PartySpeaker | undefined;
  disabled?: boolean;
  /** Speakers of others are only shown. */
  canChange: boolean;
  onSwitch: (on: boolean) => void;
}

function SpeakerRow({ type, name, hint, speaker, disabled = false, canChange, onSwitch }: SpeakerRowProps) {
  const t = useT(messages);
  const Icon = DEVICE_ICONS[type];
  const own = usePlayer((state) => state.volume);
  const [moved, setMoved] = useState<number | null>(null);
  const isThisPage = speaker?.kind === "client" && speaker.id === clientId;
  const known = speaker?.volume ?? null;
  const volume = known === null ? null : isThisPage ? own : (moved ?? known);
  return (
    <li className="px-3.5 py-1.5">
      <label className={`flex min-h-11 items-center gap-3.5 ${disabled ? "opacity-45" : "cursor-pointer"}`}>
        <Icon size={20} aria-hidden="true" className={`shrink-0 ${speaker ? "text-accent" : ""}`} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{name}</span>
          {hint !== undefined && <span className="block truncate text-sm text-text-muted">{hint}</span>}
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          aria-label={t("playAlong", { name })}
          checked={speaker !== undefined}
          disabled={disabled || !canChange}
          onChange={(event) => onSwitch(event.target.checked)}
        />
      </label>
      {speaker && canChange && volume !== null && (
        <div className="flex items-center gap-3.5">
          <Volume2 size={20} aria-hidden="true" className="shrink-0 text-text-muted" />
          <input
            type="range"
            aria-label={t("volume", { name })}
            min={0}
            max={1}
            step={0.01}
            value={volume}
            style={fill(volume)}
            className="slider w-full"
            onChange={(event) => {
              const next = Number(event.target.value);
              setMoved(next);
              partySync.setVolume(speaker, next);
            }}
            // From now on the value of the server counts again.
            onPointerUp={() => window.setTimeout(() => setMoved(null), 1000)}
          />
        </div>
      )}
    </li>
  );
}

function Speakers({ party, userId, isHost }: { party: Party; userId: number; isHost: boolean }) {
  const t = useT(messages);
  const { run } = useAction();
  const thisName = useDeviceName((state) => state.name);
  const devices = useQuery({
    queryKey: ["devices"],
    queryFn: () => api.get<Device[]>("/api/devices"),
    staleTime: 0,
  });

  const find = (kind: string, id: string) =>
    party.speakers.find((speaker) => speaker.kind === kind && speaker.id === id);
  const others = (devices.data ?? []).filter(
    (device) =>
      device.kind === "output" || (device.online && device.id !== clientId && device.device_id !== deviceId),
  );
  const listed = new Set(others.map((device) => `${device.kind}-${device.id}`));
  const foreign = party.speakers.filter(
    (speaker) => !listed.has(`${speaker.kind}-${speaker.id}`) && !(speaker.kind === "client" && speaker.id === clientId),
  );
  const here = find("client", clientId);
  const calibrating = party.calibration_at_ms !== null;
  const ticking = party.speakers.filter((speaker) => speaker.kind === "client").length;
  const change = (kind: PartySpeaker["kind"], id: string) => (on: boolean) =>
    void run(() => partySync.setSpeaker(kind, id, on));
  const nameOf = (id: number) => party.members.find((member) => member.id === id)?.username ?? "";

  return (
    <section className="mt-5">
      <h3 className="px-3.5 text-sm text-text-muted">{t("speakers")}</h3>
      {party.speakers.length === 0 && <p className="px-3.5 pt-1 text-sm">{t("noSpeaker")}</p>}
      <ul className="mt-1">
        <SpeakerRow
          type={deviceType()}
          name={t("thisDevice")}
          hint={canSpeakInParty() ? thisName : t("outdated")}
          speaker={here}
          disabled={!canSpeakInParty()}
          canChange
          onSwitch={change("client", clientId)}
        />
        {others.map((device) => {
          const speaker = find(device.kind, device.id);
          return (
            <SpeakerRow
              key={`${device.kind}-${device.id}`}
              type={device.type}
              name={device.name}
              hint={
                !device.online
                  ? t("offline")
                  : !device.party
                    ? t("outdated")
                    : speaker && speaker.user_id !== userId
                      ? t("of", { name: nameOf(speaker.user_id) })
                      : undefined
              }
              speaker={speaker}
              disabled={(!device.online || !device.party) && speaker === undefined}
              canChange={speaker === undefined || speaker.user_id === userId || isHost}
              onSwitch={change(device.kind, device.id)}
            />
          );
        })}
        {foreign.map((speaker) => (
          <SpeakerRow
            key={`${speaker.kind}-${speaker.id}`}
            type={speaker.type}
            name={speaker.name}
            hint={speaker.user_id === userId ? undefined : t("of", { name: nameOf(speaker.user_id) })}
            speaker={speaker}
            canChange={speaker.user_id === userId || isHost}
            onSwitch={change(speaker.kind, speaker.id)}
          />
        ))}
      </ul>
      {here !== undefined && (
        <div className="mt-2 px-3.5">
          <OffsetSlider />
          <p className="text-sm text-text-muted">{t("offsetHint")}</p>
          <Button className="mt-2.5" disabled={ticking < 2} onClick={() => void partySync.calibrate(!calibrating)}>
            <Metronome size={18} aria-hidden="true" />
            {t(calibrating ? "endCalibration" : "calibrate")}
          </Button>
          {ticking < 2 && <p className="mt-1.5 text-sm text-text-muted">{t("calibrateNeedsTwo")}</p>}
        </div>
      )}
    </section>
  );
}

function Music({ party }: { party: Party }) {
  const t = useT(messages);
  return (
    <section className="mt-5 space-y-3 px-3.5">
      <h3 className="text-sm text-text-muted">{t("music")}</h3>
      <CrossfadeControl
        hint={t("crossfadeHint")}
        seconds={party.crossfade_s}
        onChange={(seconds) => void partySync.setCrossfade(seconds)}
      />
    </section>
  );
}

function PersonRow({ name, note, onRemove }: { name: string; note?: ReactNode; onRemove?: (() => void) | undefined }) {
  const t = useT(messages);
  return (
    <li className="flex min-h-11 items-center gap-3.5 px-3.5">
      <User size={20} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
      {note !== undefined && <span className="flex shrink-0 items-center gap-1.5 text-sm text-text-muted">{note}</span>}
      {onRemove && (
        <IconButton label={t("remove", { name })} size="sm" className="-mr-2 text-text-muted" onClick={onRemove}>
          <X size={16} aria-hidden="true" />
        </IconButton>
      )}
    </li>
  );
}

type OpenDialog = "invite" | "share" | "end" | "guests" | null;

export function PartyPanel() {
  const party = useParty(partyOf);
  const me = useMe();
  if (party === null || !me.data) return null;
  return <OpenParty party={party} userId={me.data.id} />;
}

function OpenParty({ party, userId }: { party: Party; userId: number }) {
  const t = useT(messages);
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const { pending, run } = useAction();
  const isHost = party.host.id === userId;
  const people = party.members.length + party.guests.length;
  const close = () => setDialog(null);
  const setPublic = (value: boolean) => run(() => partySync.change("put", "/privacy", { public: value }));

  return (
    <>
      <div className="hero rounded-2xl px-4 py-3.5">
        <div className="text-lg leading-tight font-semibold">
          {isHost ? t("mine") : t("title", { name: party.host.username })}
        </div>
        <div className="text-sm text-text-muted">{people === 1 ? t("one") : t("count", { count: people })}</div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="tonal" onClick={() => setDialog("invite")}>
            <UserPlus size={18} aria-hidden="true" />
            {t("invite")}
          </Button>
          {party.link !== null && (
            <IconButton label={t("showLink")} variant="tonal" onClick={() => setDialog("share")}>
              <QrIcon size={20} aria-hidden="true" />
            </IconButton>
          )}
        </div>
      </div>

      <Speakers party={party} userId={userId} isHost={isHost} />
      <Music party={party} />

      <section className="mt-5">
        <h3 className="px-3.5 text-sm text-text-muted">{t("people")}</h3>
        <ul className="mt-1">
          {party.members.map((member) => (
            <PersonRow
              key={member.id}
              name={member.username}
              note={
                member.id === party.host.id ? (
                  <>
                    <Crown size={16} aria-hidden="true" />
                    {t("host")}
                  </>
                ) : undefined
              }
              onRemove={
                isHost && member.id !== userId
                  ? () => void run(() => partySync.change("delete", `/members/${member.id}`))
                  : undefined
              }
            />
          ))}
          {party.guests.map((guest) => (
            <PersonRow
              key={`guest-${guest.id}`}
              name={guest.name ?? t("guest")}
              note={guest.name === null ? undefined : t("guestLabel")}
              onRemove={isHost ? () => void run(() => partySync.change("delete", `/guests/${guest.id}`)) : undefined}
            />
          ))}
          {party.invited.map((user) => (
            <PersonRow
              key={`invited-${user.id}`}
              name={user.username}
              note={t("invited")}
              onRemove={
                isHost ? () => void run(() => partySync.change("delete", `/members/${user.id}`)) : undefined
              }
            />
          ))}
        </ul>
        {isHost && (
          <label className="mt-2 flex min-h-14 cursor-pointer items-center gap-3.5 px-3.5">
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{t("guests")}</span>
              <span className="block text-sm text-text-muted">{t("guestsHint")}</span>
            </span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              aria-label={t("guests")}
              checked={party.link !== null}
              disabled={pending}
              onChange={(event) => {
                if (event.target.checked) void setPublic(true).then((done) => done && setDialog("share"));
                else if (party.guests.length > 0) setDialog("guests");
                else void setPublic(false);
              }}
            />
          </label>
        )}
      </section>

      <div className="mt-5 flex flex-wrap gap-2 px-1">
        {people > 1 && (
          <Button disabled={pending} onClick={() => void run(() => partySync.leave())}>
            <LogOut size={18} aria-hidden="true" />
            {t("leave")}
          </Button>
        )}
        {isHost && (
          <Button variant="ghost" className="text-danger!" disabled={pending} onClick={() => setDialog("end")}>
            {t("end")}
          </Button>
        )}
      </div>

      {dialog === "invite" && <InviteDialog party={party} onClose={close} />}
      {dialog === "share" && party.link !== null && <ShareDialog link={party.link} isHost={isHost} onClose={close} />}
      <ConfirmDialog
        open={dialog === "end"}
        title={t("end")}
        message={t("endText")}
        confirmLabel={t("end")}
        danger
        onConfirm={() => void run(() => partySync.leave(true))}
        onClose={close}
      />
      <ConfirmDialog
        open={dialog === "guests"}
        title={t("closeGuests")}
        message={t("closeGuestsText", { count: party.guests.length })}
        confirmLabel={t("closeGuestsConfirm")}
        danger
        onConfirm={() => void setPublic(false)}
        onClose={close}
      />
    </>
  );
}
