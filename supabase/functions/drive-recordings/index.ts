// Supabase Edge Function: drive-recordings
//
// Lists course recordings straight from a Google Drive folder, so anything
// uploaded to Drive shows up in the learner portal automatically.
//
// Expected Drive layout (folder names become titles; files sort by name):
//
//   <Root folder>                    ← GOOGLE_DRIVE_ROOT_FOLDER_ID
//     ├── AI Fundamentals/           ← course
//     │     ├── Session 01.mp4       ← recording (course without topics)
//     │     └── ...
//     └── Java Full Stack/           ← course
//           ├── Module 1 - Core/     ← topic (subfolder)
//           │     └── Session 01.mp4
//           └── Module 2 - Spring/
//
// Required secrets (supabase secrets set ...):
//   GOOGLE_DRIVE_API_KEY         – Google Cloud API key with the Drive API enabled
//   GOOGLE_DRIVE_ROOT_FOLDER_ID  – id from the root folder's URL
// The root folder must be shared as "Anyone with the link – Viewer" so the
// API key can list it and the embedded player can play the files.

import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const API_KEY = Deno.env.get('GOOGLE_DRIVE_API_KEY') ?? '';
const ROOT_FOLDER_ID = Deno.env.get('GOOGLE_DRIVE_ROOT_FOLDER_ID') ?? '';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  createdTime?: string;
  description?: string;
  videoMediaMetadata?: { durationMillis?: string };
};

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

async function listChildren(folderId: string): Promise<DriveFile[]> {
  const files: DriveFile[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({
      q: `'${folderId}' in parents and trashed = false`,
      fields: 'nextPageToken, files(id, name, mimeType, createdTime, description, videoMediaMetadata(durationMillis))',
      pageSize: '1000',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      key: API_KEY,
    });
    if (pageToken) params.set('pageToken', pageToken);
    const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params}`);
    if (!res.ok) throw new Error(`Google Drive API error ${res.status}: ${await res.text()}`);
    const body = await res.json();
    files.push(...(body.files ?? []));
    pageToken = body.nextPageToken;
  } while (pageToken);
  return files.sort(byName);
}

const isVideo = (f: DriveFile) => f.mimeType.startsWith('video/');

const toRecording = (f: DriveFile, i: number) => ({
  id: f.id,
  title: f.name.replace(/\.[^.]+$/, ''),
  order_index: i + 1,
  google_drive_url: `https://drive.google.com/file/d/${f.id}/preview`,
  recorded_at: f.createdTime ?? null,
  duration_minutes: f.videoMediaMetadata?.durationMillis
    ? Math.round(Number(f.videoMediaMetadata.durationMillis) / 60000)
    : 0,
});

async function buildCourse(folder: DriveFile, order: number) {
  const children = await listChildren(folder.id);
  const subfolderEntries = children.filter((c) => c.mimeType === FOLDER_MIME);
  const subfolders = await Promise.all(
    subfolderEntries.map(async (sf, i) => ({
      id: sf.id,
      title: sf.name,
      order: i + 1,
      recordings: (await listChildren(sf.id)).filter(isVideo).map(toRecording),
    })),
  );
  return {
    id: folder.id,
    title: folder.name,
    description: folder.description ?? '',
    order,
    recordings: children.filter(isVideo).map(toRecording),
    subfolders,
  };
}

// Single active session (see supabase_schema_v3.sql): the login's session id
// must match the one recorded in active_sessions. No row yet = allowed.
function sessionIdFromToken(token: string): string {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(payload)).session_id ?? '';
  } catch {
    return '';
  }
}

async function isActiveSession(
  supabase: ReturnType<typeof createClient>,
  userId: string,
  token: string,
): Promise<boolean> {
  const sessionId = sessionIdFromToken(token);
  if (!sessionId) return true;
  const { data, error } = await supabase
    .from('active_sessions')
    .select('session_id')
    .eq('user_id', userId)
    .maybeSingle();
  if (error || !data) return true; // table not set up yet / first login: don't block
  return data.session_id === sessionId;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    // Only signed-in learners may list recordings.
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: `Bearer ${token}` } } },
    );
    const { data: { user } } = await supabase.auth.getUser(token);
    if (!user) return json({ error: 'Please log in to view recordings.' }, 401);

    // One device at a time: refuse logins that another device has replaced.
    if (!(await isActiveSession(supabase, user.id, token))) {
      return json({ error: 'Your account was signed in on another device. Please log in again.' }, 401);
    }

    if (!API_KEY || !ROOT_FOLDER_ID) {
      return json({ error: 'Google Drive is not configured on the server.' }, 500);
    }

    const courseFolders = (await listChildren(ROOT_FOLDER_ID)).filter((f) => f.mimeType === FOLDER_MIME);
    const courses = await Promise.all(courseFolders.map((f, i) => buildCourse(f, i + 1)));
    return json({ courses });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
