/** API types. Mirror of the output models of the backend; change both together. Timestamps are ISO 8601 UTC strings. */

export type Role = "admin" | "user";
export type Locale = "en" | "de";
export type Theme = "system" | "dark" | "light";
/** `cover`: the color of the current track; the others are fixed. */
export type AppColor = "cover" | "ocean" | "honey" | "coral" | "fir" | "lilac" | "graphite";
export type TrackStatus = "pending" | "downloading" | "processing" | "ready" | "failed";
export type Visibility = "private" | "shared" | "collaborative";
export type JobStatus = "queued" | "running" | "done" | "failed";
export type JobItemStatus = "queued" | "downloading" | "processing" | "done" | "reused" | "failed" | "skipped";
export type RepeatMode = "off" | "all" | "one";
export type ContextType = "playlist" | "album" | "artist" | "liked" | "tracks" | "search" | "radio";

export interface UserRef {
  id: number;
  username: string;
}

export interface User extends UserRef {
  role: Role;
  created_at: string;
}

export interface Me extends User {
  locale: Locale | null;
  theme: Theme;
  color: AppColor;
  normalize_volume: boolean;
  /** Seconds, 0 is off. */
  crossfade_s: number;
  /** Whether the switch "private" of an import is on from the start. */
  import_private: boolean;
  /** Whether analyzers of admins get the private songs as well. */
  analyze_private: boolean;
  /** Whether the radios stand among the playlists. */
  show_radios: boolean;
  /** The smart shuffle adds one song after this many of the list, 1 to 10. */
  smart_shuffle_every: number;
}

export interface ArtistRef {
  id: number;
  name: string;
}

export interface AlbumRef {
  id: number;
  title: string;
}

/** OKLCH hue in degrees and how colorful the cover is, from 0 (gray) to 1. */
export interface CoverColor {
  hue: number;
  saturation: number;
}

/** Times in the whole audio, which has the id `source_id`; without an end the rest is played. */
export interface TrackCut {
  source_id: string;
  start_ms: number;
  end_ms: number | null;
}

/** What a cut is asked for with; from 0 without an end is everything. */
export type CutTimes = Pick<TrackCut, "start_ms" | "end_ms">;

/** Measured before conversion. Older tracks only have information on the compatibility stream. */
export interface SourceAudio {
  codec: string;
  bitrate_kbps: number | null;
  sample_rate: number | null;
  bit_depth: number | null;
  channels: number | null;
  size_bytes: number;
  lossless: boolean;
  flac: boolean;
}

export interface AudioDetails {
  source_audio?: SourceAudio | null;
  stream_codec?: string | null;
  stream_bitrate_kbps?: number | null;
  recording_id?: string | null;
}

export interface Recording {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  duration_ms: number | null;
  disambiguation: string | null;
}

export interface ScanStatus {
  private: boolean;
  scanning: boolean;
  last_scan: string | null;
  skipped: number;
}

export interface QualityPageData {
  counts: Record<string, number>;
  tracks: Track[];
  scanner: ScanStatus | null;
}

export interface Track extends AudioDetails {
  isrc?: string | null;
  id: number;
  youtube_id: string;
  soundcloud_url: string | null;
  /** Made from a file of a user; `youtube_id` is then the id of the file. */
  uploaded: boolean;
  /** Missing in tracks that a device stored before there were cuts. */
  cut?: TrackCut | null;
  /** Nobody but the user sees it. */
  private: boolean;
  /** Loaded by the radio; it disappears unless the user keeps it. Missing in tracks that a device stored earlier. */
  temporary?: boolean;
  title: string;
  artist: ArtistRef;
  album: AlbumRef | null;
  year: number | null;
  duration_s: number | null;
  status: TrackStatus;
  error_code: string | null;
  error: string | null;
  /** The picture is `/api/covers/{cover_id}`; read it with `coverId`, stored tracks may lack it. */
  cover_id?: string | null;
  has_cover: boolean;
  cover_color: CoverColor | null;
  gain_db: number | null;
  added_by: UserRef | null;
  added_at: string;
  liked: boolean;
  can_delete: boolean;
  can_make_private: boolean;
}

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

export interface Artist {
  id: number;
  name: string;
  track_count: number;
}

/** Two artists that are probably the same, the one with more tracks first. */
export interface ArtistPair {
  artists: [Artist, Artist];
}

export interface ArtistDetail extends Artist {
  albums: Album[];
  /** Albums of other artists with at least one track of this artist. */
  appears_on: Album[];
  tracks: Track[];
  duration_s: number;
}

export interface Album {
  id: number;
  title: string;
  year: number | null;
  artist: ArtistRef;
  track_count: number;
  /** A cover id (`Track.cover_id`); the name is older than those. */
  cover_youtube_id: string | null;
  /** Of this user. */
  favorite: boolean;
}

/** A cover on the server that suits a track: `/api/covers/{cover_id}?original=true`. */
export interface CoverChoice {
  cover_id: string;
  /** From its audio, from another song of the album, or chosen for this track. */
  kind: "original" | "album" | "current";
  title: string;
}

/** A cover on YouTube Music. */
export interface FoundCover {
  url: string;
  kind: "album" | "ep" | "single" | "song";
  title: string;
  artist: string;
  year: number | null;
}

export interface AlbumDetail extends Album {
  tracks: Track[];
  duration_s: number;
}

export interface Playlist {
  id: number;
  name: string;
  description: string;
  visibility: Visibility;
  owner: UserRef;
  track_count: number;
  duration_s: number;
  /** Cover ids, as in `Album`. */
  cover_youtube_ids: string[];
  has_custom_cover: boolean;
  followed: boolean;
  is_owner: boolean;
  can_add: boolean;
  can_reorder: boolean;
  created_at: string;
  updated_at: string;
  /** When this user last heard a song out of it, null: never. Missing in downloads from before 2026-12-25. */
  last_played_at?: string | null;
}

export interface PlaylistEntry {
  track: Track;
  position: number;
  added_by: UserRef | null;
  added_at: string;
  can_remove: boolean;
}

/** A playlist of the library that has a certain track. */
export interface TrackPlaylist {
  playlist_id: number;
  can_remove: boolean;
}

export interface PlaylistDetail extends Playlist {
  entries: PlaylistEntry[];
}

export interface PlaylistMerge {
  playlist: Playlist;
  added: number;
  /** Tracks that were already there or in several of the merged playlists. */
  skipped: number;
}

export interface JobItem {
  id: number;
  position: number;
  youtube_id: string;
  title: string;
  status: JobItemStatus;
  progress: number;
  attempts: number;
  error_code: string | null;
  error: string | null;
  track_id: number | null;
  /** Failed, and the song is still missing. */
  unresolved: boolean;
}

export interface Job {
  id: number;
  url: string;
  type: "video" | "playlist";
  title: string;
  status: JobStatus;
  total: number;
  done: number;
  failed: number;
  skipped: number;
  /** Part of `skipped`: the user stopped them. */
  cancelled: number;
  /** Part of `failed`: the songs that are still missing. */
  unresolved: number;
  playlist_id: number | null;
  created_at: string;
  finished_at: string | null;
  archived_at: string | null;
  private: boolean;
  user: UserRef;
}

export interface JobDetail extends Job {
  items: JobItem[];
}

/** An own music file that waits for its import. */
export interface Upload {
  source_id?: string;
  auto_private?: boolean | null;
  source_audio?: SourceAudio | null;
  recording_id?: string | null;
  id: number;
  file_name: string;
  file_size: number;
  title: string;
  artist: string;
  album: string | null;
  year: number | null;
  duration_s: number;
  created_at: string;
  existing_track: ExistingSong | null;
}

/** A new song as the library already has it. */
export interface ExistingSong extends AudioDetails {
  youtube_id?: string;
  id: number;
  title: string;
  artist: string;
  album: string | null;
  duration_s: number | null;
  uploaded: boolean;
  private: boolean;
}

/** An edition of an album that MusicBrainz knows for a CD, with the songs of this disc. */
export interface DiscRelease {
  id: string;
  title: string;
  artist: string;
  date: string | null;
  country: string | null;
  disambiguation: string | null;
  disc: number;
  has_cover: boolean;
  tracks: { title: string; artist: string; recording_id: string }[];
}

export interface UploadImportResult {
  job: JobDetail | null;
  waiting: number;
}

export interface VideoPreview {
  youtube_id: string;
  title: string;
  artist: string;
  album: string | null;
  year: number | null;
  duration_s: number | null;
  thumbnail_url: string | null;
  source_title: string;
  source_channel: string;
  existing_track_id: number | null;
}

export interface PlaylistPreviewEntry {
  youtube_id: string;
  title: string;
  duration_s: number | null;
  available: boolean;
  existing_track_id: number | null;
}

export interface PlaylistPreview {
  youtube_playlist_id: string;
  title: string;
  channel: string;
  count: number;
  truncated: boolean;
  entries: PlaylistPreviewEntry[];
}

export type Preview =
  | { kind: "needs_choice"; video_id: string; playlist_id: string }
  | { kind: "video"; video: VideoPreview }
  | { kind: "playlist"; playlist: PlaylistPreview };

export interface ImportRequest {
  url: string;
  mode: "video" | "playlist";
  playlist_id?: number;
  title?: string;
  artist?: string;
  /** Without it the default of the user counts. */
  private?: boolean;
  cut?: CutTimes;
}

/** A regular YouTube video in the search. */
export interface YoutubeVideo {
  youtube_id: string;
  title: string;
  channel: string;
  duration_s: number | null;
  thumbnail_url: string | null;
  existing_track_id: number | null;
}

/** A song on SoundCloud in the search. */
export interface SoundcloudTrack {
  url: string;
  title: string;
  channel: string;
  duration_s: number | null;
  thumbnail_url: string | null;
  existing_track_id: number | null;
}

export interface YoutubeMatch {
  kind: "video" | "playlist" | "needs_choice";
  video_id: string | null;
  playlist_id: string | null;
}

export interface SearchResult {
  youtube: YoutubeMatch | null;
  tracks: Track[];
  artists: Artist[];
  albums: Album[];
  playlists: Playlist[];
}

export type YtMusicKind = "album" | "ep" | "single";

export interface YtMusicTrack {
  youtube_id: string | null;
  title: string;
  artists: string[];
  /** Channel ids of `artists`, in the same order; null without a page on YouTube Music. */
  artist_ids: (string | null)[];
  album: string | null;
  duration_s: number | null;
  thumbnail_url: string | null;
  existing_track_id: number | null;
}

export interface YtMusicRelease {
  browse_id: string;
  title: string;
  artists: string[];
  /** Channel ids of `artists`, in the same order; null without a page on YouTube Music. */
  artist_ids: (string | null)[];
  kind: YtMusicKind;
  year: number | null;
  thumbnail_url: string | null;
}

export interface YtMusicAlbum extends YtMusicRelease {
  tracks: YtMusicTrack[];
}

export interface YtMusicArtistRef {
  channel_id: string;
  name: string;
  thumbnail_url: string | null;
}

export interface YtMusicArtistRelease extends YtMusicRelease {
  /** What the library has of it; null: nothing, or nothing that the server knows yet. */
  imported: "all" | "some" | null;
}

export interface YtMusicArtist {
  channel_id: string;
  name: string;
  releases: YtMusicArtistRelease[];
  truncated: boolean;
  max_import_releases: number;
}

export interface YtMusicSearchResult {
  songs: YtMusicTrack[];
  albums: YtMusicRelease[];
  artists: YtMusicArtistRef[];
}

export interface HistoryEntry {
  track: Track;
  played_at: string;
}

export interface RadioEntry {
  youtube_id: string;
  title: string;
  artists: string[];
  duration_s: number | null;
  thumbnail_url: string | null;
  state: "waiting" | "loading" | "ready";
  /** Not in the library when it was suggested. */
  new: boolean;
  result: "heard" | "skipped" | null;
  /** As soon as the song can be played. */
  track: Track | null;
}

/** What a radio sounds like compared with the song it began with. */
export type RadioMood = "same" | "sadder" | "happier" | "calmer" | "harder";

/** `GET /api/radios/{seed_track_id}`; `GET /api/radio` is the one that plays, else the last one started, or null. */
export interface Radio {
  /** The track it began with; also the id of the player context. */
  seed_track_id: number;
  title: string;
  artist: string;
  /** The suggestions are still being looked for. */
  starting: boolean;
  /** So are the ones the user asked for with "More songs". */
  extending: boolean;
  /** So are other songs, after the user chose a mood or skipped several. */
  renewing: boolean;
  mood: RadioMood;
  /** The song was analyzed, so that a mood can be chosen. */
  has_moods: boolean;
  /** So many songs, the first one included, are not in the library of the user. */
  unkept: number;
  notice: "youtube_blocked" | "youtube_unavailable" | "no_match" | "no_songs" | null;
  /** The user does not want to see it among the playlists. */
  hidden: boolean;
  /** Always the first song, not one of the entries; null when it was deleted. */
  seed: Track | null;
  /** In the order they play, then those that wait. */
  entries: RadioEntry[];
}

/** `GET /api/radios`: the radios among the playlists, the last one started first. */
export interface RadioRef {
  seed_track_id: number;
  seed: Track;
}

export interface PlayerContext {
  type: ContextType | null;
  id: number | null;
}

/** The copy of the session in localStorage; `volume` is the one of this device. */
export interface PlayerState {
  queue: number[];
  original_queue: number[] | null;
  /** Missing in copies of older versions. */
  queued?: number[];
  index: number;
  position_ms: number;
  context: PlayerContext;
  shuffle: boolean;
  /** Missing in copies of older versions. */
  smart_shuffle?: boolean;
  repeat: RepeatMode;
  volume: number;
}

export type DeviceType = "desktop" | "phone" | "tablet";
export type OutputKind = "local" | "cast" | "sonos" | "dlna" | "snapcast";

export interface Target {
  kind: "client" | "output";
  id: string;
  device_id: string | null;
  name: string;
  type: DeviceType | "player" | "cast" | "sonos" | "dlna" | "snapcast";
  volume: number | null;
}

export interface Device extends Target {
  online: boolean;
  active: boolean;
  is_group: boolean;
  /** Only for a browser or app that is not reachable; its `id` is the `device_id`. */
  last_seen_at: string | null;
  /** Whether it can be a speaker of a party. */
  party: boolean;
}

export type PlayerNoticeCode =
  | "target_lost"
  | "taken_over"
  | "play_blocked"
  | "tracks_failed"
  | "transfer_failed";

export interface PlayerSession {
  /** New at every start of the server. */
  epoch: string;
  /** Which of two states of one epoch is newer. */
  seq: number;
  revision: number;
  queue_revision: number;
  index: number;
  track_id: number | null;
  context: PlayerContext;
  shuffle: boolean;
  /** Only together with `shuffle`: the server adds songs that go with the playlist or the liked songs. */
  smart_shuffle: boolean;
  repeat: RepeatMode;
  is_playing: boolean;
  position_ms: number;
  position_revision: number;
  duration_ms: number | null;
  active: Target | null;
  /** The device that was asked to take over the music and has not answered yet. */
  pending: Target | null;
  notice: PlayerNoticeCode | null;
  notice_name: string | null;
}

export interface PlayerQueue {
  queue_revision: number;
  queue: number[];
  original_queue: number[] | null;
  /** Positions in `queue` of what the user queued; the other tracks come from the context. */
  queued: number[];
}

export interface PlayerChanges {
  queue?: number[];
  original_queue?: number[] | null;
  /** Only together with `queue`. */
  queued?: number[];
  index?: number;
  context?: PlayerContext;
  shuffle?: boolean;
  smart_shuffle?: boolean;
  repeat?: RepeatMode;
  is_playing?: boolean;
  position_ms?: number;
}

export interface Output {
  id: number;
  bridge: { id: number; name: string };
  kind: OutputKind;
  name: string;
  model: string | null;
  is_group: boolean;
  online: boolean;
  added: boolean;
}

export interface Bridge {
  id: number;
  name: string;
  shared: boolean;
  online: boolean;
  last_seen_at: string | null;
  created_at: string;
}

export interface BridgeCreated extends Bridge {
  token: string;
}

/** A program on a stronger computer that listens to the songs. */
export interface Analyzer {
  id: number;
  name: string;
  online: boolean;
  last_seen_at: string | null;
  created_at: string;
}

export interface AnalyzerCreated extends Analyzer {
  token: string;
}

export interface Analyzers {
  analyzers: Analyzer[];
  /** `sound` is what a song sounds like, `words` a description of it. */
  progress: Array<{ kind: "sound" | "words"; done: number; failed: number; total: number }>;
}

export interface SoundSearchResult {
  /** not_analyzed: no song was analyzed yet; not_ready: the part for search texts is missing; off: switched off. */
  status: "ready" | "not_analyzed" | "not_ready" | "off";
  tracks: Track[];
}

/** What an analyzer found out about a song, and the text a user wrote instead. */
export interface TrackAnalysis {
  analyzed: boolean;
  description: string | null;
  /** `description` was written by a user. */
  edited: boolean;
  /** What the analyzer wrote. */
  original: string | null;
}

export interface SimilarTracks {
  analyzed: boolean;
  items: Track[];
}

export interface SessionInfo {
  id: string;
  user_agent: string | null;
  created_at: string;
  last_seen_at: string;
  current: boolean;
}

export interface ApiToken {
  id: number;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

export interface ApiTokenCreated extends ApiToken {
  token: string;
}

export interface Invite {
  token: string;
  url: string;
  created_by?: UserRef;
  created_at: string;
  expires_at: string;
}

export interface AdminUser extends User {
  track_count: number;
}

/** Something the user heard last, grouped by where it came from. */
export type RecentItem =
  | { type: "playlist"; playlist: Playlist }
  | { type: "album"; album: Album }
  | { type: "radio"; radio: RadioRef }
  | { type: "liked" }
  | { type: "track"; track: Track };

export interface RecentArtist extends ArtistRef {
  /** The cover of the song of the artist that was heard last. */
  cover_id: string | null;
}

export interface HomeData {
  recent: RecentItem[];
  recent_artists: RecentArtist[];
  recently_added: Track[];
  playlists: Playlist[];
  rediscover: Track[];
  /** What sounds like a song the user heard; empty without an analyzer. */
  similar: { seed: Track; tracks: Track[] }[];
  /** Of the library, but not heard for a month. */
  albums: Album[];
  unheard: Track[];
  /** Good songs to begin a radio with. */
  radio_songs: Track[];
}

export interface AdminStats {
  tracks: { total: number; ready: number; failed: number; pending: number };
  users: number;
  storage: {
    audio_bytes: number;
    covers_bytes: number;
    db_bytes: number;
    backups_bytes: number;
    disk_free_bytes: number;
    disk_total_bytes: number;
  };
  ytdlp: {
    version: string;
    updates_enabled: boolean;
    last_check_at: string | null;
    last_update_at: string | null;
    restart_pending: boolean;
  };
  last_download_success_at: string | null;
  last_backup_at: string | null;
  cookies: { present: boolean; uploaded_at: string | null };
  config: { max_parallel_downloads: number; public_url: string };
  jobs_active: number;
}

export type SpotifyImportStatus = "searching" | "review" | "imported";
export type SpotifySearchStatus = "pending" | "done" | "failed";
export type SpotifyCandidateSource = "search" | "known" | "link";

export interface ScoreBreakdown {
  title: number;
  artist: number;
  duration: number;
  channel: number;
  penalty: number;
}

export interface SpotifyCandidate {
  youtube_id: string;
  title: string;
  channel: string;
  duration_s: number | null;
  thumbnail_url: string | null;
  source: SpotifyCandidateSource;
  score: number;
  breakdown: ScoreBreakdown;
  penalty_words: string[];
  existing_track_id: number | null;
}

export interface SpotifyImportTrack {
  id: number;
  position: number;
  spotify_track_id: string | null;
  title: string;
  artists: string[];
  album: string | null;
  year: number | null;
  duration_ms: number | null;
  added_at: string | null;
  search_status: SpotifySearchStatus;
  error_code: string | null;
  query: string | null;
  candidates: SpotifyCandidate[];
  selected_youtube_id: string | null;
}

export interface SpotifyImport {
  id: number;
  source: "link" | "csv";
  url: string;
  name: string;
  spotify_playlist_id: string | null;
  cover_url: string | null;
  status: SpotifyImportStatus;
  total: number;
  searched: number;
  truncated: boolean;
  job_id: number | null;
  playlist_id: number | null;
  created_at: string;
}

export interface SpotifyImportDetail extends SpotifyImport {
  tracks: SpotifyImportTrack[];
}

export interface PartyAddedBy {
  kind: "user" | "guest";
  id: number;
  /** Null for an anonymous guest. */
  name: string | null;
}

export interface PartySpeaker {
  kind: Target["kind"];
  id: string;
  /** Who switched it on. */
  user_id: number;
  name: string;
  type: Target["type"];
  volume: number | null;
}

export interface Party {
  id: string;
  host: UserRef;
  /** Last part of the address for guests; null: the party is internal. */
  link: string | null;
  members: UserRef[];
  invited: UserRef[];
  guests: { id: number; name: string | null }[];
  queue_revision: number;
  entry_id: number | null;
  track_id: number | null;
  next_entry_id: number | null;
  is_playing: boolean;
  position_ms: number;
  /** When position 0 of the track is heard, on the clock of `GET /api/time`; null while paused. */
  start_at_ms: number | null;
  /** The same clock when this was sent. */
  now_ms: number;
  /** The devices tick together from this moment on, and the music waits; null otherwise. */
  calibration_at_ms: number | null;
  duration_ms: number | null;
  /** The next entry begins this long before the end of the current one; above 0 the two fade. */
  overlap_ms: number;
  shuffle: boolean;
  repeat: RepeatMode;
  crossfade_s: number;
  speakers: PartySpeaker[];
}

export interface PartyInvitation {
  party_id: string;
  host: UserRef;
  member_count: number;
}

/** `GET /api/party`, the event `party` and the answer to every change. */
export interface PartyView {
  epoch: string;
  seq: number;
  party: Party | null;
  invitations: PartyInvitation[];
}

export interface PartyQueue {
  queue_revision: number;
  entries: { id: number; track: Track; added_by: PartyAddedBy | null }[];
}

export type PartyCommand =
  | { type: "add"; track_ids: number[]; at_front?: boolean }
  | { type: "next" | "previous" | "jump" | "remove"; entry_id: number }
  | { type: "move"; entry_id: number; to_entry_id: number }
  | { type: "seek"; entry_id: number; position_ms: number }
  | { type: "clear"; part: "all" | "queued" | "context" }
  | { type: "calibrate" | "shuffle"; on: boolean }
  | { type: "repeat"; mode: RepeatMode }
  | { type: "crossfade"; seconds: number }
  | { type: "play" | "pause" };

export interface GuestTrack {
  id: number;
  youtube_id: string;
  title: string;
  artist: string;
  cover_id: string | null;
  duration_s: number | null;
}

export interface GuestEntry {
  id: number;
  track: GuestTrack;
  added_by: PartyAddedBy | null;
  mine: boolean;
}

/** `GET /api/party-guest`: what people without an account see. */
export interface GuestView {
  party_id: string;
  host_name: string;
  name: string | null;
  is_playing: boolean;
  position_ms: number;
  duration_ms: number;
  songs_left: number;
  current: GuestEntry | null;
  upcoming: GuestEntry[];
}

export type Topic =
  | "library"
  | "playlists"
  | "likes"
  | "history"
  | "me"
  | "devices"
  | "jobs"
  | "spotify_imports"
  | "uploads"
  | "radio";

/** How often each topic changed since the server started. */
export type Versions = Partial<Record<Topic, number>>;

/** First event of every stream: the complete current state. */
export interface SyncEvent {
  epoch: string;
  stream_id: string;
  player: PlayerSession;
  devices: Device[];
  party: PartyView;
  versions: Versions;
}

/** Answer to `POST /api/events/alive`. */
export interface AliveAnswer {
  epoch: string;
  seq: number;
  party_seq: number;
  versions: Versions;
}

export type ChangedEvent = { by: string | null } & (
  | { topic: "playlists"; playlist_id: number }
  | { topic: "likes"; track_id: number; liked: boolean }
  | { topic: Exclude<Topic, "playlists" | "likes"> }
);

/** `cover_id` and `cover_color` are missing when the track is deleted. */
export interface TrackEvent extends Partial<Pick<Track, "cover_id" | "cover_color" | "source_audio">> {
  id: number;
  youtube_id: string;
  status: TrackStatus | "deleted";
}

export type ServerEvent =
  | { type: "job"; data: Job }
  | { type: "job_item"; data: { job_id: number; item: JobItem } }
  | { type: "track"; data: TrackEvent }
  | { type: "player"; data: PlayerSession }
  | { type: "party"; data: PartyView }
  | { type: "player_volume"; data: { volume: number | null; seq: number } }
  | { type: "changed"; data: ChangedEvent }
  | { type: "spotify_import"; data: SpotifyImport }
  | { type: "spotify_import_track"; data: { import_id: number; track: SpotifyImportTrack } };

/** The newest Android app that the server has. */
export interface AndroidApp {
  version_code: number;
  version_name: string;
  size_bytes: number;
}
