import { PodcastEpisode, TalkItOutSession } from '@/types/writing';
import {
  getPodcastAudioBlob,
  getPodcastEpisodes,
  getSettings,
  getSyncTombstones,
  getTalkItOutSessions,
  getWisdomState,
  getWritingEntries,
  getWritingProfile,
  mergeTalkItOutSessions,
  savePodcastAudioBlob,
  savePodcastEpisode,
  savePodcastEpisodes,
  saveSyncTombstones,
  saveTalkItOutSession,
  saveTalkItOutSessions,
  buildRssSyncState,
} from '@/lib/storage/idb';
import { mergePodcastLists } from '@/lib/audio/podcastScriptService';

export interface TursoUploadProgress {
  phase: 'connecting' | 'audio' | 'metadata' | 'done';
  percent: number;
  message: string;
}

async function resolveByokTursoCredentials(): Promise<{
  url: string;
  token: string;
  passphrase: string;
}> {
  const settings = await getSettings();
  const url = settings.tursoUrl?.trim() || '';
  const token = settings.tursoAuthToken?.trim() || '';
  const passphrase = settings.encryptionPassphrase?.trim() || '';
  if (!url || !token || !passphrase) {
    throw new Error(
      'Turso Cloud Sync is not configured yet. Add your Turso Database URL, Auth Token, and Encryption Passphrase in Settings.'
    );
  }
  return { url, token, passphrase };
}

/**
 * Safe LWW-merged push of a Podcast Episode (+ optional local rendered .wav audio blob in
 * 512KB AES-256-GCM chunks) to the user's BYOK Turso database from EITHER Lunaris or Solis.
 */
export async function uploadPodcastEpisodeToTurso(
  episode: PodcastEpisode,
  onProgress?: (progress: TursoUploadProgress) => void
): Promise<{ episode: PodcastEpisode; uploadedAudio: boolean }> {
  onProgress?.({ phase: 'connecting', percent: 5, message: 'Connecting to your Turso vault…' });
  const { url, token, passphrase } = await resolveByokTursoCredentials();
  const {
    getTursoClient,
    initTursoSchema,
    fetchWritingStateFromTurso,
    syncWritingStateToTurso,
    uploadEncryptedPodcastAudioToTurso,
  } = await import('@/lib/turso/tursoClient');

  const client = getTursoClient(url, token);
  await initTursoSchema(client);

  // 1. Upload rendered local WAV blob if available on this device
  let uploadedAudio = false;
  let updatedEpisode: PodcastEpisode = { ...episode, updatedAt: Date.now() };
  const localBlob = await getPodcastAudioBlob(episode.id);
  if (localBlob && localBlob.size > 0) {
    onProgress?.({ phase: 'audio', percent: 15, message: 'Encrypting & uploading .wav audio to Turso…' });
    const res = await uploadEncryptedPodcastAudioToTurso(
      client,
      episode.id,
      localBlob,
      passphrase,
      {
        onProgress: (pct) => {
          const scaled = Math.min(82, 15 + Math.round(pct * 0.67));
          onProgress?.({
            phase: 'audio',
            percent: scaled,
            message: `Uploading encrypted .wav audio (${pct}%)…`,
          });
        },
      }
    );
    if (!res.aborted) {
      uploadedAudio = true;
      updatedEpisode = {
        ...updatedEpisode,
        hasLocalAudio: true,
        cloudAudioSynced: true,
        cloudAudioSyncedAt: Date.now(),
      };
    }
  }

  // Persist updated cloud metadata locally first (IDB + localStorage backup)
  const localEpisodes = await savePodcastEpisode(updatedEpisode);

  // 2. Pull remote bundle, LWW-merge cleanly (never clobbering other devices' drafts/episodes), then push
  onProgress?.({ phase: 'metadata', percent: 88, message: 'Syncing encrypted episode & show notes to Turso…' });
  const [remoteBundle, localEntries, localProfile, localWisdom, localTombstones, localTalkSessions, localRss, settings] =
    await Promise.all([
      fetchWritingStateFromTurso(client, passphrase).catch(() => null),
      getWritingEntries(),
      getWritingProfile(),
      getWisdomState(),
      getSyncTombstones(),
      getTalkItOutSessions(),
      buildRssSyncState(),
      getSettings(),
    ]);

  const mergedDeletedPods = {
    ...(localTombstones.deletedPodcastIds || {}),
    ...(remoteBundle?.tombstones?.deletedPodcastIds || {}),
  };
  const mergedDeletedTalks = {
    ...(localTombstones.deletedTalkSessionIds || {}),
    ...(remoteBundle?.tombstones?.deletedTalkSessionIds || {}),
  };
  const mergedTombstones = {
    deletedBookIds: { ...localTombstones.deletedBookIds, ...(remoteBundle?.tombstones?.deletedBookIds || {}) },
    deletedHighlightIds: {
      ...localTombstones.deletedHighlightIds,
      ...(remoteBundle?.tombstones?.deletedHighlightIds || {}),
    },
    deletedPodcastIds: mergedDeletedPods,
    deletedTalkSessionIds: mergedDeletedTalks,
    deletedFeedIds: {
      ...(localTombstones.deletedFeedIds || {}),
      ...(remoteBundle?.tombstones?.deletedFeedIds || {}),
    },
  };
  await saveSyncTombstones(mergedTombstones);

  const mergedEpisodes = mergePodcastLists(localEpisodes, remoteBundle?.podcasts, mergedDeletedPods);
  await savePodcastEpisodes(mergedEpisodes);

  const mergedTalkSessions = mergeTalkItOutSessions(
    localTalkSessions,
    remoteBundle?.talkItOutSessions,
    mergedDeletedTalks
  );
  await saveTalkItOutSessions(mergedTalkSessions);

  // LWW merge entries by updatedAt so we never overwrite another device's Solis drafts
  const entryMap = new Map(localEntries.map((e) => [e.id, e]));
  for (const rEntry of remoteBundle?.entries || []) {
    const existing = entryMap.get(rEntry.id);
    if (!existing || (rEntry.updatedAt || 0) > (existing.updatedAt || 0)) {
      entryMap.set(rEntry.id, rEntry);
    }
  }

  await syncWritingStateToTurso(
    client,
    {
      entries: Array.from(entryMap.values()),
      profile: (remoteBundle?.profile?.totalXp || 0) > (localProfile.totalXp || 0) ? remoteBundle!.profile : localProfile,
      wisdom: localWisdom,
      notifications: settings.notifications,
      podcasts: mergedEpisodes.map((ep) => {
        const copy: PodcastEpisode = { ...ep };
        delete copy.hasLocalAudio;
        return copy;
      }),
      talkItOutSessions: mergedTalkSessions,
      rss: localRss,
      tombstones: mergedTombstones,
    },
    passphrase
  );

  onProgress?.({
    phase: 'done',
    percent: 100,
    message: uploadedAudio
      ? 'Uploaded episode script + encrypted .wav audio to Turso!'
      : 'Uploaded episode script & show notes to Turso!',
  });

  return { episode: updatedEpisode, uploadedAudio };
}

/**
 * Downloads and decrypts a cloud-synced podcast WAV audio file from Turso into local IndexedDB.
 */
export async function pullPodcastAudioFromTurso(
  episodeId: string,
  onProgress?: (percent: number) => void
): Promise<Blob | null> {
  const { url, token, passphrase } = await resolveByokTursoCredentials();
  const { getTursoClient, downloadEncryptedPodcastAudioFromTurso } = await import('@/lib/turso/tursoClient');
  const client = getTursoClient(url, token);
  const blob = await downloadEncryptedPodcastAudioFromTurso(client, episodeId, passphrase, (pct) => {
    onProgress?.(pct);
  });
  if (!blob || blob.size === 0) return null;
  await savePodcastAudioBlob(episodeId, blob);
  return blob;
}

/**
 * Safe LWW-merged upload of a Talk It Out session (transcript + Golden Lines + Off-Ramp)
 * and current Solis drafts to the user's BYOK Turso database.
 */
export async function uploadTalkItOutSessionToTurso(
  session: TalkItOutSession
): Promise<TalkItOutSession> {
  const { url, token, passphrase } = await resolveByokTursoCredentials();
  const {
    getTursoClient,
    initTursoSchema,
    fetchWritingStateFromTurso,
    syncWritingStateToTurso,
  } = await import('@/lib/turso/tursoClient');

  const syncedSession: TalkItOutSession = {
    ...session,
    cloudSynced: true,
    cloudSyncedAt: Date.now(),
    updatedAt: Date.now(),
  };

  // Save locally first (IDB + localStorage backup)
  const localSessions = await saveTalkItOutSession(syncedSession);

  const client = getTursoClient(url, token);
  await initTursoSchema(client);

  const [remoteBundle, localEntries, localProfile, localWisdom, localTombstones, localEpisodes, localRss, settings] =
    await Promise.all([
      fetchWritingStateFromTurso(client, passphrase).catch(() => null),
      getWritingEntries(),
      getWritingProfile(),
      getWisdomState(),
      getSyncTombstones(),
      getPodcastEpisodes(),
      buildRssSyncState(),
      getSettings(),
    ]);

  const mergedDeletedTalks = {
    ...(localTombstones.deletedTalkSessionIds || {}),
    ...(remoteBundle?.tombstones?.deletedTalkSessionIds || {}),
  };
  const mergedDeletedPods = {
    ...(localTombstones.deletedPodcastIds || {}),
    ...(remoteBundle?.tombstones?.deletedPodcastIds || {}),
  };
  const mergedTombstones = {
    deletedBookIds: { ...localTombstones.deletedBookIds, ...(remoteBundle?.tombstones?.deletedBookIds || {}) },
    deletedHighlightIds: {
      ...localTombstones.deletedHighlightIds,
      ...(remoteBundle?.tombstones?.deletedHighlightIds || {}),
    },
    deletedPodcastIds: mergedDeletedPods,
    deletedTalkSessionIds: mergedDeletedTalks,
    deletedFeedIds: {
      ...(localTombstones.deletedFeedIds || {}),
      ...(remoteBundle?.tombstones?.deletedFeedIds || {}),
    },
  };
  await saveSyncTombstones(mergedTombstones);

  const mergedTalkSessions = mergeTalkItOutSessions(
    localSessions,
    remoteBundle?.talkItOutSessions,
    mergedDeletedTalks
  );
  await saveTalkItOutSessions(mergedTalkSessions);

  const mergedEpisodes = mergePodcastLists(localEpisodes, remoteBundle?.podcasts, mergedDeletedPods);
  await savePodcastEpisodes(mergedEpisodes);

  const entryMap = new Map(localEntries.map((e) => [e.id, e]));
  for (const rEntry of remoteBundle?.entries || []) {
    const existing = entryMap.get(rEntry.id);
    if (!existing || (rEntry.updatedAt || 0) > (existing.updatedAt || 0)) {
      entryMap.set(rEntry.id, rEntry);
    }
  }

  await syncWritingStateToTurso(
    client,
    {
      entries: Array.from(entryMap.values()),
      profile: (remoteBundle?.profile?.totalXp || 0) > (localProfile.totalXp || 0) ? remoteBundle!.profile : localProfile,
      wisdom: localWisdom,
      notifications: settings.notifications,
      podcasts: mergedEpisodes.map((ep) => {
        const copy: PodcastEpisode = { ...ep };
        delete copy.hasLocalAudio;
        return copy;
      }),
      talkItOutSessions: mergedTalkSessions,
      rss: localRss,
      tombstones: mergedTombstones,
    },
    passphrase
  );

  return syncedSession;
}
