// Supabase Edge Function: drive-notes
//
// Lists course notes (PDFs, Docs, Slides, Sheets, ...) from a Google Drive
// folder, including nested subfolders, so anything uploaded to Drive shows
// up in the learner portal's Notes tab automatically.
//
// Required secrets (supabase secrets set ...):
//   GOOGLE_DRIVE_API_KEY          – same API key used by drive-recordings
//   GOOGLE_DRIVE_NOTES_FOLDER_ID  – id from the notes root folder's URL
// The notes folder must be shared as "Anyone with the link – Viewer".

import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const API_KEY = Deno.env.get('GOOGLE_DRIVE_API_KEY') ?? '';
const NOTES_FOLDER_ID = Deno.env.get('GOOGLE_DRIVE_NOTES_FOLDER_ID') ?? '';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const MAX_DEPTH = 6;

type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  webViewLink?: string;
};

type NoteFile = {
  type: 'file'; id: string; name: string; title: string;
  fileType: string; view_url: string; size: number;
};
type NoteFolder = { type: 'folder'; id: string; name: string; children: NoteItem[] };
type NoteItem = NoteFile | NoteFolder;

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

async function listChildren(folderId: string): Promise<DriveFile[]> {
  const files: DriveFile[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({
      q: `'${folderId}' in parents and trashed = false`,
      fields: 'nextPageToken, files(id, name, mimeType, size, webViewLink)',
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

function fileTypeOf(f: DriveFile): string {
  const m = f.mimeType;
  const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
  if (m === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (m === 'application/vnd.google-apps.document' || m.includes('wordprocessingml') || m === 'application/msword' || ['doc', 'docx'].includes(ext)) return 'word';
  if (m === 'application/vnd.google-apps.spreadsheet' || m.includes('spreadsheetml') || m === 'application/vnd.ms-excel' || ['xls', 'xlsx', 'csv'].includes(ext)) return 'excel';
  if (m === 'application/vnd.google-apps.presentation' || m.includes('presentationml') || m === 'application/vnd.ms-powerpoint' || ['ppt', 'pptx'].includes(ext)) return 'powerpoint';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('text/')) return 'text';
  return 'file';
}

async function buildTree(folderId: string, depth: number): Promise<NoteItem[]> {
  const children = await listChildren(folderId);
  const folders = children.filter((c) => c.mimeType === FOLDER_MIME);
  const files = children.filter((c) => c.mimeType !== FOLDER_MIME);

  const folderItems: NoteFolder[] = await Promise.all(
    folders.map(async (f) => ({
      type: 'folder' as const,
      id: f.id,
      name: f.name,
      children: depth < MAX_DEPTH ? await buildTree(f.id, depth + 1) : [],
    })),
  );

  const fileItems: NoteFile[] = files.map((f) => ({
    type: 'file',
    id: f.id,
    name: f.name,
    title: f.name.replace(/\.[^.]+$/, ''),
    fileType: fileTypeOf(f),
    view_url: f.webViewLink ?? `https://drive.google.com/file/d/${f.id}/view`,
    size: f.size ? Number(f.size) : 0,
  }));

  // Folders first, then files
  return [...folderItems, ...fileItems];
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
    // Only signed-in learners may list notes.
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: `Bearer ${token}` } } },
    );
    const { data: { user } } = await supabase.auth.getUser(token);
    if (!user) return json({ error: 'Please log in to view notes.' }, 401);

    // One device at a time: refuse logins that another device has replaced.
    if (!(await isActiveSession(supabase, user.id, token))) {
      return json({ error: 'Your account was signed in on another device. Please log in again.' }, 401);
    }

    if (!API_KEY || !NOTES_FOLDER_ID) {
      return json({ error: 'Google Drive is not configured on the server.' }, 500);
    }

    const notes = await buildTree(NOTES_FOLDER_ID, 1);
    return json({ notes });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
