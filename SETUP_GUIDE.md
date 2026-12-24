# NexAIra Learner Portal — Setup Guide

## What was added to your site
- ✅ Learner Login page (email/password + Google)
- ✅ "Learner Login" button in navbar
- ✅ Learner Dashboard with two tabs:
  - **Live Meetings** — shows upcoming Zoho Meeting join links
  - **Courses & Recordings** — lists recordings automatically from a Google Drive folder
- ✅ Authentication state (login persists across refresh)

---

## Step 1: Create a Supabase Project (free)

1. Go to https://app.supabase.com and sign up
2. Click **New Project** → fill in name, password, region (choose Asia South for India)
3. Wait ~2 minutes for it to set up
4. Go to **Settings → API** and copy:
   - **Project URL** → looks like `https://abcxyz.supabase.co`
   - **anon public key** → long JWT string

---

## Step 2: Add your Supabase keys

Open `.env.local` in your project root and fill in:

```
VITE_SUPABASE_URL=https://your-project-id.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key-here
```

---

## Step 3: Run the database schema

1. In Supabase Dashboard → **SQL Editor** → **New Query**
2. Paste the contents of `supabase_schema.sql`
3. Click **Run**

This creates the `courses`, `recordings`, and `meetings` tables.

---

## Step 4: Enable Google Login in Supabase

1. Supabase Dashboard → **Authentication → Providers → Google**
2. Enable it and follow the Google OAuth setup:
   - Go to https://console.cloud.google.com
   - Create a project → **APIs & Services → Credentials**
   - Create **OAuth 2.0 Client ID** (Web application)
   - Add Authorized redirect URI: `https://your-project-id.supabase.co/auth/v1/callback`
   - Copy Client ID & Secret back into Supabase
3. Also add your site URL in Supabase → **Authentication → URL Configuration**:
   - Site URL: `https://thenexaira.com`
   - Redirect URLs: `https://thenexaira.com/learn` (and `http://localhost:5173/learn` for local testing)

---

## Step 5: Add meetings and recordings as a trainer

### Add a meeting:
In Supabase → **Table Editor → meetings** → Insert row:
- `title`: e.g. "AI Batch — Session 15"
- `description`: topic description
- `join_url`: paste your Zoho Meeting join link
- `scheduled_at`: pick date & time
- `is_active`: true

### Recordings (automatic from Google Drive)
Recordings are **not** added in Supabase. Upload the video to the right folder in Google Drive and it appears in the portal (learners can click **Refresh**).

Folder layout:
```
NexAIra Recordings/            ← root folder (shared: Anyone with the link → Viewer)
  ├── AI Fundamentals/         ← one folder per course
  │     ├── Session 01 - Intro.mp4
  │     └── Session 02 - ML Basics.mp4
  └── Java Full Stack/
        ├── Module 1 - Core Java/   ← optional topic subfolders
        └── Module 2 - Spring/
```
- Videos are sorted by file name, so prefix them with numbers or dates (`Session 01`, `2026-12-12 …`).
- The course folder's Drive **description** is shown as the course description.

One-time setup:
1. Google Cloud Console → **APIs & Services → Library** → enable **Google Drive API**.
2. **Credentials → Create credentials → API key**. Restrict it to the Google Drive API.
3. In Drive, share the root folder as **Anyone with the link → Viewer**, and copy its id from the URL (`drive.google.com/drive/folders/<FOLDER_ID>`).
4. Set the secrets and deploy the function:
   ```bash
   supabase secrets set GOOGLE_DRIVE_API_KEY=your-api-key GOOGLE_DRIVE_ROOT_FOLDER_ID=your-folder-id
   supabase functions deploy drive-recordings
   ```

---

### Notes (automatic from Google Drive)
Upload PDFs, Docs, Slides, Sheets etc. into a **notes folder** in Google Drive (any number of subfolders) and they appear in the Notes tab.

One-time setup (uses the same API key as recordings):
1. Share the notes folder as **Anyone with the link → Viewer** and copy its id from the URL.
2. Add the secret and deploy:
   ```bash
   supabase secrets set GOOGLE_DRIVE_NOTES_FOLDER_ID=your-notes-folder-id
   supabase functions deploy drive-notes
   ```

---

## Step 6: Deploy

```bash
npm run build
```

Then deploy the `dist/` folder to your existing hosting (GitHub Pages, Netlify, Vercel, etc.)

---

## How it works end-to-end

```
Learner visits thenexaira.com/learn
(or clicks "Learner Login" on thenexaira.com)
       ↓
Logs in via Email or Google (Supabase Auth)
       ↓
Lands on Dashboard
       ↓
Live Meetings tab → Reads from Supabase meetings table → Shows Zoho join links
Courses tab       → drive-recordings Edge Function lists the Google Drive folder → plays videos via Drive preview
```

You (the trainer) manage meetings in the **Supabase Table Editor** and recordings by uploading to **Google Drive** — no code needed.
